# TradeFlair Devvit adapter

TradeFlair helps participating trading communities record confirmed trades and update user flair. This application replaces the Reddit-facing PRAW calls; trade matching, counting, overrides, storage and management stay external. The app runs as its own Reddit identity, installed per subreddit by moderators.

## Capabilities

- Collect create, edit and delete events on explicitly tracked trade threads; send durable bounded batches to the TradeFlair API only when enabled.
- Read a comment or bounded list of recent comments/replies within the configured trade-thread scope.
- Read/list user flair in the installation; set absolute flair text with an expected-current-value check (never increment here).
- Reply with the fixed acknowledgement `Added!` to a confirmation reply; check for an existing app reply and persist an idempotency claim. Ambiguous outcomes require reconciliation rather than blind retries.
- Moderator-only inspection and private sandbox test, independent of the external API.

All external delivery, action polling, new comment collection and production writes default off. Private communities cannot send data to the external API or poll for external jobs. No arbitrary reply text, cross-subreddit jobs or public write-test menu. Production trade thread IDs are in `src/server/config.ts`; verify all IDs before enabling.

## Local validation

Node 24; from `devvit/`:

```sh
npm ci
npm run test:types
npm run test:unit
npm run build
```

The Vite build creates `dist/server/index.cjs`. The CLI packages the app using `devvit.json`. GitHub upload is explicitly manual; merging source is not publishing.

## Private Reddit playtest

1. Use a private subreddit you moderate (not a live trade community). Create a dummy trade post and a top-level trade comment with a nested confirmation reply from a consenting test account.
2. Run `npx devvit login` and `npx devvit playtest r/YOUR_PRIVATE_SUBREDDIT`. If the name is already registered, authenticate as its owner. Do not invoke publish yet.
3. Under app installation settings, configure the post fullname (`t3_...`) as Sandbox trade post ID, the test account username (without u/), desired test flair (e.g. Trades: 1), and enable sandbox writes. Keep external delivery, polling and production writes disabled.
4. On the nested confirmation comment, as moderator select **TradeFlair: inspect comment**. Expect successful scoped comment/flair read. Select **TradeFlair: private sandbox test**; expect a flair update and an Added! reply from the installed app. Repeat; no second reply or increment should occur.
5. Try the action on an unrelated comment, as the wrong test account, or with sandbox writes disabled; expect rejection and no writes.
6. Optionally enable collection only for dummy data. Create, edit and delete a test comment on the test thread, verify trigger logs and queue state in Devvit; verify unrelated post comments are not collected. Disable collection and sandbox writes afterward. Private sandbox data must not be sent externally.
7. Capture result evidence and complete REVIEW.md before upload/submission. The installed test must be exercised; mocked tests do not prove hosted Reddit APIs work.

## Fetch Domains

| Domain | Why TradeFlair requires it |
| --- | --- |
| `api.tradeflair.bitbinder.net` | First-party TradeFlair service used by the existing Data API bot. The migration adapter sends scoped comment snapshots and deletion markers to the existing trade-processing service and will retrieve narrowly typed Reddit actions from it. This preserves historic trade records and moderation configuration without exposing a general Reddit API proxy. |

TradeFlair requests review of this domain under the Data API app migration pathway. Only authenticated HTTPS calls to this exact hostname are permitted; no off-site account, login, advertising, or generic user-facing integration is required for the Devvit adapter. The external service integration is not ready for production: the comment staging endpoint is implemented in source, action request/result endpoints are planned, and hosted integration and deletion propagation are not yet validated. External delivery and polling are disabled by default and disallowed in private sandbox installations.

The sandbox review demonstration works entirely within Reddit and does not contact that domain. See [review status and outstanding requirements](REVIEW.md).

## Integration contract

Comment outbox: POST HTTPS `/api/devvit/comments/batch`, bearer secret, version-specific acknowledgements. CommentCreate/CommentUpdate/CommentDelete snapshots. Deletes are terminal; delayed creates cannot supersede an edit in the pending queue. The companion staging schema must be applied before enabling delivery. The staging inbox does not alter trade counts.

Action polling (backend endpoints not implemented yet): every five minutes, POST `/api/devvit/actions/next` with bearer token and JSON `{subredditId, subredditName, limit:1}`. Return `{"job":null}` or `{"job":{"jobId":"unique-id","subredditId":"t5_...","type":"read-comment","commentId":"t1_..."}}`.

| type | arguments |
| --- | --- |
| read-comment | commentId |
| list-comments | postId, optional parentCommentId, limit (1–50, default 25) |
| read-flair | username |
| list-flair | optional limit, after cursor |
| set-flair | username, text, expectedText (string or null) |
| reply-added | commentId |

POST `/api/devvit/actions/results` with `{subredditId,subredditName,jobId,status,result?,reason?}`. Backend must authenticate, lease one job per installation, persist outcomes, serialize flair mutations per user, and reconcile uncertain outcomes. Result delivery is at-least-once; repeated absolute writes and acknowledgements are guarded, but the flair compare/read/write is not atomic at Reddit. No generic remote Reddit endpoint is exposed. Comment listing is bounded and is not a full historical export.

Only the declared TradeFlair API domain receives permitted data. Do not configure credentials or enable production external access before approval and end-to-end testing. See [REVIEW.md](REVIEW.md).


## Terms and Privacy

- [Terms and Conditions](https://tradeflair.bitbinder.net/terms.html)
- [Privacy Policy](https://tradeflair.bitbinder.net/privacy.html)