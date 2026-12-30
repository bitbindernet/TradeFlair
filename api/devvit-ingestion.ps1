# Pure validation and parameterized persistence for the private Devvit route.
# Never dot-source the legacy worker from this path.

function Test-DevvitAuthorization {
    param([string]$Header, [string]$Token)
    if ([string]::IsNullOrWhiteSpace($Token) -or $Token.Length -lt 32) { return $false }
    if (-not $Header.StartsWith('Bearer ', [StringComparison]::Ordinal)) { return $false }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $expected = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Token))
        $actual = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Header.Substring(7)))
        $diff = 0
        for ($i = 0; $i -lt $expected.Length; $i++) {
            $diff = $diff -bor ($expected[$i] -bxor $actual[$i])
        }
        return ($diff -eq 0)
    }
    finally { $sha.Dispose() }
}

function ConvertTo-DevvitInboxRecord {
    param($Record)
    if ($null -eq $Record) { throw 'Invalid record' }
    if ($Record.commentId -isnot [string] -or $Record.postId -isnot [string] -or
        $Record.version -isnot [string] -or $Record.subredditName -isnot [string] -or
        $Record.eventType -isnot [string] -or
        $Record.commentId -cnotmatch '^t1_[a-z0-9]{1,13}$' -or
        $Record.postId -cnotmatch '^t3_[a-z0-9]{1,13}$' -or
        $Record.version -cnotmatch '^[a-f0-9]{64}$' -or
        $Record.subredditName -cnotmatch '^[A-Za-z0-9_]{2,21}$' -or
        $Record.eventType -cnotin @('CommentCreate','CommentUpdate','CommentDelete')) {
        throw 'Invalid record identity'
    }
    if ($Record.subredditId -and $Record.subredditId -cnotmatch '^t5_[a-z0-9]{1,13}$') { throw 'Invalid subreddit ID' }
    if ($Record.observedAt -is [DateTimeOffset]) { $observed = $Record.observedAt }
    elseif ($Record.observedAt -is [DateTime]) { $observed = [DateTimeOffset]::new($Record.observedAt) }
    elseif ($Record.observedAt -is [string]) { $observed = [DateTimeOffset]::Parse($Record.observedAt, [Globalization.CultureInfo]::InvariantCulture) }
    else { throw 'Invalid timestamp' }
    $payload = [ordered]@{
        commentId = [string]$Record.commentId
        postId = [string]$Record.postId
        subredditName = [string]$Record.subredditName
        subredditId = [string]$Record.subredditId
        version = [string]$Record.version
        eventType = [string]$Record.eventType
        observedAt = $observed.ToString('o')
    }

    if ($Record.eventType -cne 'CommentDelete') {
        if ($Record.parentId -isnot [string] -or $Record.parentId -cnotmatch '^t[13]_[a-z0-9]{1,13}$') { throw 'Invalid parent' }
        if ($Record.parentId.StartsWith('t3_') -and $Record.parentId -cne $Record.postId) { throw 'Invalid post parent' }
        if ($Record.body -isnot [string] -or $Record.body.Length -gt 40000) { throw 'Invalid body' }
        if ($Record.authorName -and ($Record.authorName -isnot [string] -or $Record.authorName.Length -gt 45)) { throw 'Invalid author' }
        $payload.parentId = [string]$Record.parentId
        $payload.authorName = [string]$Record.authorName
        $payload.body = [string]$Record.body
        if ($Record.createdAt) { $payload.createdAt = ([DateTimeOffset]::Parse([string]$Record.createdAt, [Globalization.CultureInfo]::InvariantCulture)).ToString('o') }
    } elseif ($Record.deletedAt) {
        $payload.deletedAt = ([DateTimeOffset]::Parse([string]$Record.deletedAt, [Globalization.CultureInfo]::InvariantCulture)).ToString('o')
    }
    # Match the existing bare Reddit ID convention. Keep the original fullnames
    # in the payload for the Devvit-facing contract. No author/body on deletion.
    return @{
        CommentId = $Record.commentId.Substring(3)
        Fullname = $Record.commentId
        PostId = $Record.postId.Substring(3)
        PostFullname = $Record.postId
        Subreddit = $Record.subredditName
        Version = $Record.version
        EventType = $Record.eventType
        ObservedAt = $observed.UtcDateTime.ToString('yyyy-MM-dd HH:mm:ss.fff')
        Payload = (ConvertTo-Json -InputObject $payload -Compress -Depth 5)
    }
}

function Save-DevvitInboxRecord {
    param([hashtable]$Record, [string]$ConnectionName)
    $thread = Invoke-SqlScalar -ConnectionName $ConnectionName -Query @'
SELECT id FROM tradethreads
WHERE (redditId = @postId OR redditId = @postFullname)
  AND LOWER(subreddit) = LOWER(@subreddit)
  AND (active = 1 OR @eventType = 'CommentDelete')
LIMIT 1
'@ -Parameters @{postId=$Record.PostId; postFullname=$Record.PostFullname; subreddit=$Record.Subreddit; eventType=$Record.EventType} -ErrorAction Stop
    if ($null -eq $thread -or $thread -is [DBNull] -or [int]$thread -le 0) {
        throw 'Unknown or inactive trade thread'
    }
    # Atomic upsert; commit happens before acknowledging. A tombstone is terminal,
    # even if the old create arrives later. Reject cross-thread collisions.
    $null = Invoke-SqlUpdate -ConnectionName $ConnectionName -Query @'
INSERT INTO devvit_comment_inbox (comment_id, trade_thread_id, event_type, observed_at, payload)
VALUES (@commentId, @threadId, @eventType, @observedAt, @payload)
ON DUPLICATE KEY UPDATE
  payload = IF(trade_thread_id = VALUES(trade_thread_id) AND event_type <> 'CommentDelete'
               AND NOT (event_type = 'CommentUpdate' AND VALUES(event_type) = 'CommentCreate')
               AND (VALUES(event_type) = 'CommentDelete' OR VALUES(observed_at) >= observed_at),
               VALUES(payload), payload),
  observed_at = IF(trade_thread_id = VALUES(trade_thread_id) AND event_type <> 'CommentDelete'
                   AND NOT (event_type = 'CommentUpdate' AND VALUES(event_type) = 'CommentCreate')
               AND (VALUES(event_type) = 'CommentDelete' OR VALUES(observed_at) >= observed_at),
                   VALUES(observed_at), observed_at),
  event_type = IF(trade_thread_id = VALUES(trade_thread_id) AND event_type <> 'CommentDelete'
                  AND (VALUES(event_type) = 'CommentDelete' OR (VALUES(event_type) = 'CommentUpdate' AND VALUES(observed_at) >= observed_at)),
                  VALUES(event_type), event_type)
'@ -Parameters @{commentId=$Record.CommentId; threadId=[int]$thread; eventType=$Record.EventType; observedAt=$Record.ObservedAt; payload=$Record.Payload} -ErrorAction Stop
    $owner = Invoke-SqlScalar -ConnectionName $ConnectionName -Query 'SELECT trade_thread_id FROM devvit_comment_inbox WHERE comment_id = @commentId' -Parameters @{commentId=$Record.CommentId} -ErrorAction Stop
    if ([int]$owner -ne [int]$thread) { throw 'Comment belongs to another trade thread' }
    return @{commentId=$Record.Fullname; version=$Record.Version}
}
