<?php
declare(strict_types=1);

use OpenFatture\Billing\BillingBridge;
use OpenFatture\Billing\FiscalFiles;
use OpenFatture\Billing\Scope;

require_once __DIR__ . '/support.php';
require_once __DIR__ . '/../FiscalFiles.php';

function step(string $command, array $extras = []): array
{
    echo json_encode(['command' => $command] + $extras, JSON_THROW_ON_ERROR), "\n";
    $response = receive();
    if ($command !== 'read') {
        check($response['ok'] === true);
    }
    return $response;
}

$config = receive();
// "live" here is a partition of the local MemoryKV. All requests go through the pipe.
$scope = new Scope($config['account'], $config['company'], 'live', $config['seller'], $config['seller'], true);
$pdo = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$pdo->exec(file_get_contents(__DIR__ . '/../outbox.sql'));
require __DIR__ . '/cutover.php';
$draft = new BillingBridge($scope, new Pipe('draft'), $pdo, $owners->owns(...));
$issue = new BillingBridge($scope, new Pipe('issue'), $pdo, $owners->owns(...));
$send = new BillingBridge($scope, $dispatch = new Pipe('send'), $pdo, $owners->owns(...));
$poll = new BillingBridge($scope, $reader = new Pipe('read'), $pdo, static fn() => false);
$clock = static fn() => $config['now'];
$download = static fn(string $url, int $limit) => base64_decode(step('read', ['url' => $url])['body'], true);
$filing = new FiscalFiles($scope, $reader, $pdo, $config['host'], $download, $clock);
$never = static fn() => throw new RuntimeException('unexpected_custody_transfer');
$seen = [];
foreach ([['01', 'RC', 'delivered'], ['02', 'MC', 'missed_delivery'], ['03', 'NS', 'review']] as [$code, $type, $phase]) {
    $job = job($code, 'ABC1234');
    $info = $draft->draft($job);
    if ($type === 'RC') {
        holds('already_claimed', fn() => $draft->preflight($job));
        check($checks['expected_review_hash'] === $info['checks']['expected_review_hash']);
    }
    $approval = approved($info);
    if ($type === 'RC') {
        $gate->pause($proof());
        holds('not_single_writer', fn() => $issue->finalize($job, $approval));
        $gate->resume($proof());
    }
    check($issue->finalize($job, $approval)['phase'] === 'finalized');
    if ($type === 'MC') {
        $gate->pause($proof());
        holds('not_single_writer', fn() => $send->send($job, $approval));
        $gate->resume($proof());
    }
    holds('not_reconciled', fn() => $filing->retain($job, $never));
    check($send->send($job, $approval)['phase'] === 'pending');
    step('dispatch');
    check($poll->poll($job)['phase'] === 'reconciling');
    holds('poll_before_send', fn() => $send->send($job, $approval));
    holds('not_reconciled', fn() => $filing->retain($job, $never));
    if ($type === 'MC') {
        // The receipt arrives before the synchronous acceptance response.
        step($type);
        check($poll->poll($job)['phase'] === $phase);
        step('accept');
    } else {
        step('accept');
        $pending = $poll->poll($job);
        check($pending['phase'] === 'pending' && $pending['status'] === 'submitted');
        holds('not_reconciled', fn() => $filing->retain($job, $never));
        step($type);
    }
    $final = $poll->poll($job);
    check($final['phase'] === $phase && $final['sdi_id'] !== null);
    if ($type === 'RC') {
        step('subsequent_export', ['id' => $info['invoice_id']]);
        check($poll->poll($job) === $final);
        step('suspend');
        holds('direct_channel_inactive', fn() => $draft->draft(job('04', 'ABC1234')));
        check($poll->poll($job) === $final);
    }
    $store = static function (array $metadata, string $invoice, string $receipt) use (&$seen, $type, $info): bool {
        check($metadata['receipt'] === $type && $metadata['issued'] === ($type !== 'NS'));
        check($metadata['invoice_id'] === $info['invoice_id'] && $metadata['source_key'] === $info['source_key']);
        check(hash('sha256', $invoice) === $metadata['invoice_sha256'] && strlen($invoice) === $metadata['invoice_bytes']);
        check(hash('sha256', $receipt) === $metadata['receipt_sha256'] && strlen($receipt) === $metadata['receipt_bytes']);
        check(str_contains($invoice, '<Numero>' . $metadata['number'] . '</Numero>'));
        check(str_contains($receipt, $metadata['sdi_id']) && str_contains($receipt, $metadata['invoice_file']));
        check(!str_contains(json_encode($metadata, JSON_THROW_ON_ERROR), 'https://'));
        $key = $metadata['invoice_id'];
        check(!isset($seen[$key]) || $seen[$key] === $metadata);
        $seen[$key] = $metadata;
        return true;
    };
    $record = $filing->retain($job, $store);
    check($filing->retain($job, $store) === $record);
    holds('poll_before_send', fn() => $send->send($job, $approval));
    if ($type === 'RC') {
        step('resume');
    }
}
check(count($seen) === 3);
$job = job('01', 'ABC1234');
$tooBroad = new FiscalFiles($scope, $dispatch, $pdo, $config['host'], $download, $clock);
holds('reader_required', fn() => $tooBroad->retain($job, $never));
holds('custody_unconfirmed', fn() => $filing->retain($job, static fn() => false));
foreach ([
    ['unresolved_send', '/^\/invoices\/inv_[A-Z0-9]+$/', ['revision' => 2]],
    ['unresolved_send', '/^\/invoices\/inv_[A-Z0-9]+$/', ['artifacts' => ['canonical' => ['sha256' => str_repeat('0', 64)]]]],
    ['sdi_id_changed', '/^\/invoices\/inv_[A-Z0-9]+$/', ['sdi' => ['sdi_id' => '999999999']]],
    ['not_reconciled', '/^\/invoices\/inv_[A-Z0-9]+$/', ['sdi' => ['operator_alarm' => true]]],
    ['ambiguous_attempt', '/\/transmissions$/', ['has_more' => true]],
    ['attempt_mismatch', '/\/transmissions$/', ['data' => [['hash_mismatch' => true]]]],
    ['attempt_mismatch', '/\/transmissions$/', ['data' => [['notifications' => [['type' => 'MC']]]]]],
    ['attempt_mismatch', '/\/transmissions$/', ['data' => [['invoice' => 'other']]]],
    ['wrong_artifact', '/\/files\/invoice$/', ['artifact' => 'rejected']],
    ['wrong_artifact', '/\/files\/invoice$/', ['sha256' => str_repeat('0', 64)]],
    ['wrong_artifact', '/\/files\/receipt$/', ['file_name' => 'other.xml']],
    ['expired_link', '/\/files\/receipt$/', ['expires_at' => '2025-01-01T10:00:00.000Z']],
    ['untrusted_storage', '/\/files\/receipt$/', ['url' => 'https://files.example.invalid@other.invalid/']],
    ['untrusted_storage', '/\/files\/invoice$/', ['url' => 'https://files.example.invalid/sdi/issued/other/other.xml?fixture=1']],
] as [$reason, $pattern, $change]) {
    $reader->alter = static function (string $path, array $r) use ($pattern, $change): array {
        if (preg_match($pattern, $path)) {
            $r['data'] = array_replace_recursive($r['data'], $change);
        }
        return $r;
    };
    holds($reason, fn() => $filing->retain($job, $never));
}
$reader->alter = null;
$corrupt = new FiscalFiles($scope, $reader, $pdo, $config['host'],
    static fn($url, $limit) => str_contains($url, '/receipts/') ? 'not the receipt' : $download($url, $limit), $clock);
holds('artifact_integrity', fn() => $corrupt->retain($job, $never));
$unavailable = new FiscalFiles($scope, $reader, $pdo, $config['host'], static fn() => throw new RuntimeException(), $clock);
holds('retrieval_failed', fn() => $unavailable->retain($job, $never));
$reads = 0;
$reader->alter = static function (string $path, array $r) use (&$reads): array {
    if (str_ends_with($path, '/transmissions') && ++$reads === 2) {
        $r['data']['data'][0]['operator_alarm'] = true;
    }
    return $r;
};
holds('attempt_mismatch', fn() => $filing->retain($job, $never));
echo json_encode(['finished' => true, 'runtime' => PHP_VERSION, 'cases' => $cases], JSON_THROW_ON_ERROR), "\n";
