import type { RedditClient, Subreddit } from '@devvit/web/server';
import { ActionError, boundedLimit, username, type Scope } from './scope.ts';

export function createFlair(reddit: Pick<RedditClient, 'setUserFlair'>, subreddit: Pick<Subreddit, 'id' | 'name' | 'getUserFlair'>, scope: Scope) {
  if (subreddit.id !== scope.subredditId || subreddit.name.toLowerCase() !== scope.subredditName.toLowerCase()) throw new ActionError('wrong-subreddit');
  async function read(value: unknown) {
    const user = username(value);
    const data = await subreddit.getUserFlair({ usernames: [user] });
    const flair = data.users.find(entry => entry.user?.toLowerCase() === user.toLowerCase());
    return { username: user, text: flair?.flairText ?? null, cssClass: flair?.flairCssClass ?? null };
  }
  async function list(input: {limit?: unknown; after?: unknown}) {
    const limit = boundedLimit(input.limit);
    const after = input.after;
    if (after !== undefined && (typeof after !== 'string' || !/^t2_[a-z0-9]{1,13}$/.test(after))) throw new ActionError('invalid-cursor');
    const page = await subreddit.getUserFlair({ limit, after });
    return { users: page.users.map(user => ({ username: user.user, text: user.flairText, cssClass: user.flairCssClass })), next: page.next };
  }
  async function update(input: {username: unknown; text: unknown; expectedText: unknown}, writesEnabled: boolean) {
    if (!writesEnabled) throw new ActionError('writes-disabled');
    const user = username(input.username);
    const text = input.text;
    if (typeof text !== 'string' || !text.trim() || [...text].length > 64 || /[\r\n\x00-\x1f]/.test(text)) throw new ActionError('invalid-flair-text');
    if (input.expectedText !== null && typeof input.expectedText !== 'string') throw new ActionError('expected-flair-required');
    const current = await read(user);
    if (current.text === text) return { ...current, changed: false };
    if (current.text !== input.expectedText) throw new ActionError('flair-conflict');
    // Absolute state, never increment in Devvit. Preserve current CSS class.
    await reddit.setUserFlair({ subredditName: scope.subredditName, username: user, text, cssClass: current.cssClass ?? undefined });
    const observed = await read(user);
    if (observed.text !== text) throw new ActionError('flair-verification-failed');
    return { ...observed, changed: true };
  }
  return { read, list, update };
}
