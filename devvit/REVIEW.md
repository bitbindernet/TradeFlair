# Devvit review candidate – operator checklist

## Reviewer-facing description

TradeFlair is a moderator-installed helper for trade-confirmation threads. It receives events only for explicitly configured threads and provides a narrow Reddit adapter: scoped comment reads, user flair reads/updates, and the fixed Added! acknowledgement. Existing trade-validation and counting logic is external. The sandbox menu allows reviewers to exercise the Reddit-facing behavior without contacting the external service.

## Permissions and data

- Reddit: read comments on tracked trade posts, read/list installed-community user flair, set flair and send fixed acknowledgement as app.
- Redis: installation-local pending snapshots, deletion markers, acknowledgement claims.
- HTTP: only api.tradeflair.bitbinder.net, authenticated, HTTPS, disabled until opted in. External action polling is planned; its server endpoints are not yet implemented. Private test mode never calls external endpoints.
- Data sent by enabled event delivery: comment IDs, parent/post/community identifiers, author name, comment body, event timestamps and delivery version. Deleted payloads contain no author/body. Action result payloads may contain scoped comment text/author or flair data as required by the job. No credentials or content in application logs.
- Pending event bodies are removed on matching receipt or replaced on deletion; tombstones and reply claims persist. No retention schedule has been approved. Existing database deletion propagation, retention, user deletion requests and uninstall cleanup must be verified before production external use.

## Before submitting to Reddit

- [x] Live private subreddit playtest of the core Reddit-facing review path, with evidence summarized below.
- [ ] Confirm app slug/account ownership, current production thread IDs and the permitted external domain.
- [ ] Provide actual, publicly accessible app-specific privacy policy and terms of service; verify data processing, retention, removal and contact details against the actual service.
- [ ] Complete GitHub checks, including the PowerShell inbox contract test that cannot be exercised from the local Node-only test environment.
- [ ] Confirm with Reddit review that the disclosed external service and planned action exchange are acceptable; do not represent the backend action endpoints as implemented.
- [ ] Upload the tested build (`npx devvit upload`), then follow the Devvit portal/CLI review flow (`npx devvit publish`); choose an appropriate distribution mode, preferably unlisted for initial community-specific rollout. Do not enable production writes on submission.

## Live validation record — December 30, 2026

App slug: `tradeflair-devvit` (temporary migration identity); playtest version v0.0.1.7. Operator observed successful build/deployment and moderator-only actions in a private test subreddit.

| Test | Result observed |
| --- | --- |
| Comment read and user flair read | Successful inspector notification |
| List recent tracked-thread comments | Successful sandbox operation |
| Set user flair | Test flair visibly changed to requested absolute value |
| Reply as app | One visible Added! acknowledgement |
| Re-run sandbox operation | Success with no second acknowledgement; flair unchanged |
| Create trigger | Received and queued; pending count increased |
| Update trigger | Received and queued; pending count unchanged for same comment |
| Delete trigger | Queued deletion; pending count reported |
| Collection disabled | Create event explicitly ignored |
| Unrelated thread | Create event explicitly ignored as untracked |

Representative operator-observed logs, without user data:

```text
[TradeFlair] sandbox test passed
[TradeFlair] collected CommentDelete pending 1
[TradeFlair] ignored CommentCreate collection-disabled
[TradeFlair] received CommentCreate
[TradeFlair] collected CommentCreate pending 2
[TradeFlair] received CommentUpdate
[TradeFlair] collected CommentUpdate pending 2
[TradeFlair] ignored CommentCreate untracked-thread
```

Local Node 24 type-check, 23 automated tests, and build passed after the event scope correction. Apple Silicon and Linux clean installation/type checking/build were previously verified. Live bulk flair pagination, external HTTP exchange, actual database integration, retention/uninstall procedures, and production cutover are not validated by this playtest. No production writes or external delivery were enabled.

## Production cutover (separate)

Implement authenticated backend job leasing/results, migrate staged comment events into the trade engine, reconcile deletions and missing history, support rolling thread changes, validate consent and data retention, compare PRAW/Devvit output, and disable the legacy writer before enabling Devvit writes. No production database migration or production Reddit writes have been performed; sandbox test writes were intentionally exercised.
