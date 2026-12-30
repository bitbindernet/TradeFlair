import assert from 'node:assert/strict';
import test from 'node:test';
import type { RedditClient, Subreddit } from '@devvit/web/server';
import {createActions} from './actions.ts';
import {pollOneAction} from './transport.ts';
const scope = {subredditId:'t5_test',subredditName:'test',threadIds:['t3_trade']};
function fixture() {
  const comment = {id:'t1_confirm',postId:'t3_trade',parentId:'t1_parent',subredditId:'t5_test',subredditName:'test',authorId:'t2_user',authorName:'example',body:'confirmed',createdAt:new Date(),edited:false};
  let current = 'Trades: 2', writes = 0, replies = 0, fail = false;
  const claims = new Map<string,string>();
  const reddit = {
    getCommentById:async (id:string) => ({...comment,id,subredditId:id==='t1_other'?'t5_other':scope.subredditId}),
    getPostById:async () => ({subredditId:scope.subredditId}),
    getComments:() => ({all:async()=>[],hasMore:false}),
    getAppUser:async ()=>({id:'t2_app',username:'tradeflair'}),
    setUserFlair:async (input:{text:string;cssClass:string}) => {assert.equal(input.cssClass,'trade');current=input.text;writes++;},
    submitComment:async ()=>{replies++;if(fail)throw new Error('network');return {...comment,id:'t1_reply',parentId:comment.id};},
  } as unknown as RedditClient;
  const subreddit = {id:scope.subredditId,name:scope.subredditName,getUserFlair:async()=>({users:[{user:'example',flairText:current,flairCssClass:'trade'}]})} as unknown as Subreddit;
  const actions = createActions(reddit,subreddit,scope,{get:async id=>claims.get(id),claim:async id=>{if(claims.has(id))return false;claims.set(id,'pending');return true;},complete:async(id,reply)=>{claims.set(id,reply);}});
  return {actions, stats:()=>({writes,replies,current}), fail:()=>{fail=true;}};
}
const job = (type:string, fields:Record<string,unknown>={}) => ({jobId:'job-1',subredditId:scope.subredditId,type,...fields});
test('comment reads and lists reject other installations and threads', async ()=>{
  const {actions}=fixture();
  assert.equal((await actions.execute(job('read-comment',{commentId:'t1_confirm'}),false)).status,'completed');
  assert.equal((await actions.execute(job('read-comment',{commentId:'t1_other'}),false)).reason,'wrong-subreddit');
  assert.equal((await actions.execute(job('list-comments',{postId:'t3_outside'}),false)).reason,'untracked-thread');
  assert.equal((await actions.execute(job('read-flair',{username:'example',subredditId:'t5_other'}),false)).reason,'wrong-subreddit');
  assert.equal((await actions.execute(job('list-flair'),false)).status,'completed');
});
test('flair write is gated, conflict checked, absolute and idempotent',async()=>{
  const {actions,stats}=fixture();
  const fields={username:'example',text:'Trades: 3 :custom_Emoji:',expectedText:'Trades: 2'};
  assert.equal((await actions.execute(job('set-flair',fields),false)).reason,'writes-disabled');
  assert.equal((await actions.execute(job('set-flair',{...fields,expectedText:'stale'}),true)).reason,'flair-conflict');
  assert.equal((await actions.execute(job('set-flair',fields),true)).status,'completed');
  assert.equal((await actions.execute(job('set-flair',fields),true)).status,'completed');
  assert.deepEqual(stats(),{writes:1,replies:0,current:fields.text});
});
test('only fixed acknowledgement is permitted, repeat job does not post twice',async()=>{
  const {actions,stats}=fixture();
  assert.equal((await actions.execute(job('submit-comment',{text:'arbitrary'}),true)).reason,'unsupported-action');
  const reply=job('reply-added',{commentId:'t1_confirm'});
  assert.equal((await actions.execute(reply,false)).reason,'writes-disabled');
  assert.equal((await actions.execute(reply,true)).status,'completed');
  assert.equal((await actions.execute(reply,true)).status,'completed');
  assert.equal(stats().replies,1);
});
test('uncertain reply never blindly retries',async()=>{
  const {actions,stats,fail}=fixture();fail();
  const reply=job('reply-added',{commentId:'t1_confirm'});
  assert.equal((await actions.execute(reply,true)).status,'uncertain');
  assert.equal((await actions.execute(reply,true)).status,'uncertain');
  assert.equal(stats().replies,1);
});
test('action poll authenticates and reports result, failed result remains visible',async()=>{
  const {actions}=fixture();let calls=0;
  const fetcher:typeof fetch=async (url,init)=>{
    calls++;
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer '+ 'x'.repeat(32));
    assert.equal(init?.redirect,'error');
    assert.equal(JSON.parse(init?.body as string).subredditId,scope.subredditId);
    if(calls===1){assert.match(String(url),/\/next$/);return Response.json({job:job('read-flair',{username:'example'})});}
    assert.match(String(url),/\/results$/);
    assert.equal(JSON.parse(init?.body as string).status,'completed');
    return new Response(null,{status:503});
  };
  assert.deepEqual(await pollOneAction({scope,token:'x'.repeat(32),writesEnabled:false,execute:actions.execute,fetcher}),{status:'result-delivery-failed',outcome:'completed'});
});
