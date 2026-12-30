# Run with pwsh -NoProfile -File api/tests/devvit-ingestion.tests.ps1.
# No Pode, database, production configuration or external dependencies required.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../devvit-ingestion.ps1')

function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

$token = 'test-token-not-a-real-secret-1234567890'
Assert-True (Test-DevvitAuthorization -Header "Bearer $token" -Token $token) 'Correct token rejected'
Assert-True (-not (Test-DevvitAuthorization -Header 'Bearer wrong' -Token $token)) 'Wrong token accepted'
Assert-True (-not (Test-DevvitAuthorization -Header '' -Token '')) 'Missing token accepted'

$event = @{
    commentId='t1_abcdefghijklm'; postId='t3_1456rzb'; parentId='t1_older'
    subredditName='Currencytradingcards'; subredditId='t5_sample'
    eventType='CommentCreate'; version=('a' * 64)
    observedAt='2026-12-30T17:15:00.000Z'; createdAt='2026-12-29T10:00:00.000Z'
    authorName='example'; authorId='t2_example'; body='confirmed'; permalink='/example'
}
$normalized = ConvertTo-DevvitInboxRecord $event
Assert-True ($normalized.CommentId -ceq 'abcdefghijklm') 'ID was not normalized'
Assert-True ($normalized.PostId -ceq '1456rzb') 'Post ID was not normalized'
$payload = $normalized.Payload | ConvertFrom-Json
Assert-True ($payload.parentId -ceq 't1_older') 'Parent not preserved'
Assert-True ($payload.body -ceq 'confirmed') 'Body not preserved'
Assert-True ($null -eq $payload.authorId -and $null -eq $payload.permalink) 'Unnecessary fields retained'

$edited = $event.Clone()
$edited.eventType = 'CommentUpdate'
$edited.body = 'edited confirmation'
$updatePayload = (ConvertTo-DevvitInboxRecord $edited).Payload | ConvertFrom-Json
Assert-True ($updatePayload.eventType -ceq 'CommentUpdate' -and $updatePayload.body -ceq 'edited confirmation') 'Update was not preserved'

$deleted = $event.Clone()
$deleted.eventType = 'CommentDelete'
$tombstone = (ConvertTo-DevvitInboxRecord $deleted).Payload | ConvertFrom-Json
Assert-True ($null -eq $tombstone.body -and $null -eq $tombstone.authorName) 'Tombstone leaked content'
$bad = $event.Clone()
$bad.commentId = 't1_abcdefghijklmn'
$threw = $false
try { $null = ConvertTo-DevvitInboxRecord $bad } catch { $threw = $true }
Assert-True $threw 'Invalid comment ID accepted'

# Mock only SQL commands: a successful write must precede receipt; an error must
# throw (the route withholds its receipt). This is not a live MySQL test.
$script:written = $false
function Invoke-SqlScalar {
    param($ConnectionName,$Query,$Parameters,$ErrorAction)
    if ($Query -match 'SELECT id FROM tradethreads') { return 2 }
    if ($Query -match 'SELECT trade_thread_id') {
        Assert-True $script:written 'Read before write'
        return 2
    }
    throw 'Unexpected query'
}
function Invoke-SqlUpdate {
    param($ConnectionName,$Query,$Parameters,$ErrorAction)
    if ($Query -notmatch 'devvit_comment_inbox') { throw 'Unexpected write' }
    Assert-True ($Parameters.commentId -ceq 'abcdefghijklm') 'Wrong key'
    $script:written = $true
}
$receipt = Save-DevvitInboxRecord $normalized 'test'
Assert-True ($receipt.commentId -ceq $event.commentId -and $receipt.version -ceq $event.version) 'Wrong receipt'
function Invoke-SqlUpdate { param($ConnectionName,$Query,$Parameters,$ErrorAction); throw 'Simulated DB outage' }
$threw = $false
try { $null = Save-DevvitInboxRecord $normalized 'test' } catch { $threw = $true }
Assert-True $threw 'Persistence failure did not throw'
Write-Output 'Devvit ingestion contract tests passed'
