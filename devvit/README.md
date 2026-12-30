# TradeFlair Devvit

Initial Devvit port of the TradeFlair Reddit-facing ingestion layer.

## v0.0.1 scope

This version intentionally does **not** contain trade-confirmation logic or update user flair. It only:

1. receives Reddit `CommentCreate` events,
2. filters them to configured trade threads,
3. normalizes and stores the comment in Redis,
4. places the Reddit comment fullname in a FIFO-style Redis outbox,
5. records `CommentDelete` events as tombstones and removes stored body content.

The next phase will drain this outbox to the existing TradeFlair API/MySQL backend.

## Subreddit and trade-thread configuration

Edit `src/server/config.ts`.

Current seed configuration:

| Subreddit | User-flair capability required | Trade thread |
| --- | --- | --- |
| `Currencytradingcards` | yes | `t3_1456rzb` |
| `CCAutoFlare` | yes | `t3_1j4k61w` |
| `Spacetradingcards` | yes | not yet configured |

Devvit apps are installed per subreddit. A single installation cannot discover every subreddit on which another installation exists, so the explicit allow-list is deliberate. The event payload supplies the current subreddit and the app rejects anything not present in this configuration.

## Redis schema

`tradeflair:comments` is a Redis hash:

- field: Reddit comment fullname (`t1_...`)
- value: normalized JSON payload

`tradeflair:outbox` is a sorted set:

- member: Reddit comment fullname (`t1_...`)
- score: first queued timestamp in milliseconds

Because both structures use the Reddit comment fullname as the identity, repeated trigger delivery is idempotent. The stored payload is updated while the outbox contains only one work item.

## Local development

Requires Node 24+.

```bash
cd devvit
npm ci
npx devvit login
npm run test:types
npm run test:unit
npm run build
npm run dev
```

`npm run dev` starts a Devvit playtest.

## Upload and publish

```bash
npm run deploy
npx devvit publish
```

The GitHub deploy workflow performs `devvit upload` only. Publishing remains a deliberate/manual release step. This scaffold requests HTTP Fetch access for the existing TradeFlair API hostname, but does not send Reddit content off-platform. Confirm domain approval and review the data-handling policy before enabling delivery.

## GitHub Actions authentication

Add a repository Actions secret named `DEVVIT_TOKEN` containing the full JSON contents of your local Devvit token file after `npx devvit login`:

PowerShell:

```powershell
Get-Content "$env:USERPROFILE\.devvit\token" -Raw
```

The workflow exposes it to the CLI as `DEVVIT_AUTH_TOKEN`.

## v0.0.2 transport (issue #8)

- A scheduled task attempts up to 20 oldest queue records every five minutes.
- HTTP Fetch uses the exact approved HTTPS hostname and a secret bearer token.
- The API returns durable per-record receipts (comment fullname plus snapshot version).
- Redis removes only the matching snapshot after receipt; a newer event remains queued.
- Redirects, timeouts, invalid responses and rejected records are retained for retry.
- Delete tombstones replace pending payloads and prevent late create delivery from resurrecting content.
- Logs contain counts, queue age and HTTP status, not message bodies or tokens.

Delivery is **disabled by default per subreddit**, and the API token defaults to unset.
Do not enable it on production installations until a test database/playtest validates the
flow, Reddit approves data transfer, and the privacy/deletion path is ready.
Configure the global secret `deliveryToken` to match the service-side
`TRADEFLAIR_DEVVIT_TOKEN` (random, at least 32 characters). Set the subreddit
`deliveryEnabled` flag only on the selected pilot installation after verifying
the correct database and thread allow-list.

The backend writes to an isolated MySQL inbox, not the live `users`, `messages`
or `flair` tables. Issue #10 consumes these events and handles legacy deduplication,
deletions, and trade processing. See [API setup](../api/README.md).
