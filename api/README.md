# TradeFlair API — Devvit ingestion (issue #8)

The existing public read API remains unchanged. The new private route is
`POST /api/devvit/comments/batch`. It accepts up to 20 events at a time,
requires a bearer token, and acknowledges individual durable snapshots.

## Test setup

1. Back up and inspect the actual MySQL schema. Apply
   `Database/devvit_comment_inbox.sql` to a **test database** first. It depends on
   the existing `tradethreads` table; the inbox does not mutate production trade tables.
2. Run Pode against that test database with active trade-thread fixtures.
   If the private sandbox thread is not in `devvit/src/server/config.ts`, add a test-only allow-list entry and matching test database row; do not point an unrestricted installation at production.
3. Configure the API service environment variable `TRADEFLAIR_DEVVIT_TOKEN`
   with a random secret of at least 32 characters. Store it in a protected service
   environment/secret store, not source control or a command-line argument.
   The route fails closed when the token is absent.
4. Verify TLS at the API's reverse proxy and keep the internal HTTP port private.
5. In Devvit Developer Settings, verify HTTP Fetch approval for
   `api.tradeflair.bitbinder.net`. Set the global secret `deliveryToken` and enable the
   per-subreddit `deliveryEnabled` flag only for the intended test installation.
   The application must not send real Reddit data to an unapproved backend.
6. Verify create persistence, duplicate delivery, API downtime/recovery,
   and deletion-before-create ordering using a private subreddit and synthetic events.

## Contract

Request:
```json
{
  "records": [
    {
      "eventType": "CommentCreate",
      "commentId": "t1_example",
      "postId": "t3_1456rzb",
      "parentId": "t3_1456rzb",
      "subredditName": "Currencytradingcards",
      "authorName": "example",
      "body": "test",
      "observedAt": "2026-12-30T17:00:00.000Z",
      "version": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  ]
}
```

Response:
```json
{
  "accepted": [
    {
      "commentId": "t1_example",
      "version": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  ],
  "rejected": 0
}
```

A receipt means the snapshot was committed to the inbox or a terminal/later
snapshot for the same comment and trade thread already exists. It does **not**
mean a trade was awarded. Unknown or inactive threads are rejected (deletes
can target known inactive threads); missing receipts remain in the Devvit queue.
A deletion overwrites the payload with a minimal tombstone and is terminal.
Comment IDs are normalized to the existing bare ID convention in the primary
key; fullnames are preserved in the event payload. Author IDs and permalinks
are not stored in the staging inbox.

The legacy hourly worker is not changed. Do not enable delivery for live communities
until issue #10 handles inbox consumption and privacy-safe deletion of existing
legacy data, and a retention/repair procedure is agreed. The Redis tombstone index
and MySQL inbox need that lifecycle management before broad deployment.
Currently rejected records remain pending; monitor queue age and investigate
persistent record rejection rather than dropping data without a receipt.

Run the pure validation and mocked SQL contract checks on a PowerShell 7 host:

```powershell
pwsh -NoProfile -File api/tests/devvit-ingestion.tests.ps1
```

These are not substitutes for real MySQL/Pode and hosted Devvit playtests.
