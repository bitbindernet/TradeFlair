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

- [ ] Live private subreddit playtest of the complete review path, with evidence.
- [ ] Confirm app slug/account ownership, current production thread IDs and the permitted external domain.
- [ ] Provide actual, publicly accessible app-specific privacy policy and terms of service; verify data processing, retention, removal and contact details against the actual service.
- [ ] Complete GitHub checks, including the PowerShell inbox contract test that cannot be exercised from the local Node-only test environment.
- [ ] Confirm with Reddit review that the disclosed external service and planned action exchange are acceptable; do not represent the backend action endpoints as implemented.
- [ ] Upload the tested build (`npx devvit upload`), then follow the Devvit portal/CLI review flow (`npx devvit publish`); choose an appropriate distribution mode, preferably unlisted for initial community-specific rollout. Do not enable production writes on submission.

## Production cutover (separate)

Implement authenticated backend job leasing/results, migrate staged comment events into the trade engine, reconcile deletions and missing history, support rolling thread changes, validate consent and data retention, compare PRAW/Devvit output, and disable the legacy writer before enabling Devvit writes. No database migration or live Reddit modification has been performed by this PR.
