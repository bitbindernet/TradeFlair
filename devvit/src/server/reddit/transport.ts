import type { ActionResult } from './actions.ts';
import type { Scope } from './scope.ts';
const BASE = 'https://api.tradeflair.bitbinder.net/api/devvit/actions';
export async function pollOneAction({scope, token, writesEnabled, execute, fetcher = fetch}: {
  scope: Scope; token: string; writesEnabled: boolean;
  execute: (job: unknown, writesEnabled: boolean) => Promise<ActionResult>;
  fetcher?: typeof fetch;
}) {
  if (token.length < 32) throw new Error('Missing action token');
  const installation = {subredditId: scope.subredditId, subredditName: scope.subredditName};
  async function post(path: string, body: unknown) {
    return fetcher(BASE + path, {method:'POST', headers:{'Content-Type':'application/json', Authorization:`Bearer ${token}`}, redirect:'error', signal:AbortSignal.timeout(10_000), body:JSON.stringify(body)});
  }
  try {
    const response = await post('/next', {...installation, limit:1});
    if (!response.ok) return {status:'poll-failed'};
    const data = await response.json();
    if (!data || typeof data !== 'object' || !('job' in data)) return {status:'invalid-response'};
    if (data.job === null) return {status:'empty'};
    const result = await execute(data.job, writesEnabled);
    const ack = await post('/results', {...installation, ...result});
    return {status: ack.ok ? 'reported' : 'result-delivery-failed', outcome:result.status};
  } catch { return {status:'action-exchange-failed'}; }
}
