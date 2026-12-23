<?php
declare(strict_types=1);

use OpenFatture\Billing\BillingBridge;
use OpenFatture\Billing\DispatchLedger;
use OpenFatture\Billing\Hold;
use OpenFatture\Billing\HostedTransport;
use OpenFatture\Billing\InvoicePlan;
use OpenFatture\Billing\Response;
use OpenFatture\Billing\Scope;
use OpenFatture\Billing\Transport;

require_once __DIR__ . '/../BillingBridge.php';

function receive(): array
{
    $line = fgets(STDIN);
    if ($line === false) {
        throw new RuntimeException('contract_pipe_closed');
    }
    return json_decode($line, true, 64, JSON_THROW_ON_ERROR);
}

$cases = 0;
function check(bool $ok, string $reason = 'contract_assertion'): void
{
    global $cases;
    $cases++;
    if (!$ok) {
        throw new RuntimeException($reason);
    }
}

function holds(string $reason, Closure $work): void
{
    try {
        $work();
    } catch (Hold $e) {
        check($e->getMessage() === $reason, 'expected_' . $reason . '_got_' . $e->getMessage());
        return;
    }
    throw new RuntimeException('missing_hold_' . $reason);
}

final class Pipe implements Transport
{
    public ?string $lose = null;
    public ?Closure $alter = null;
    public ?Closure $during = null;
    public function __construct(private readonly string $as) {}
    public function request(Scope $scope, string $method, string $path, ?array $payload, ?string $ifMatch): Response
    {
        if ($this->during && $method === 'POST' && str_ends_with($path, '/send')) {
            ($this->during)();
        }
        echo json_encode(['as' => $this->as, 'method' => $method, 'path' => $path, 'body' => $payload, 'etag' => $ifMatch], JSON_THROW_ON_ERROR), "\n";
        $r = receive();
        if ($this->lose && $method === 'POST' && str_ends_with($path, $this->lose) && $r['status'] < 300) {
            $this->lose = null;
            throw new Hold('reply_lost');
        }
        if ($this->alter) {
            $r = ($this->alter)($path, $r);
        }
        return new Response($r['status'], $r['data'], $r['etag']);
    }
}

$config = receive();
$scope = new Scope($config['account'], $config['company'], 'test', $config['seller'], $config['tax_code']);
$pdo = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$pdo->exec(file_get_contents(__DIR__ . '/../outbox.sql'));
$owner = static fn(Scope $s, string $source, string $number, string $date, string $digest): bool =>
    $s === $scope && in_array($date, ['2026-12-07', '2027-01-10', '2027-01-11'], true) && str_contains($source, ':') && $number !== '' && strlen($digest) === 64;
$make = static fn(Transport $pipe): BillingBridge => new BillingBridge($scope, $pipe, $pdo, $owner);
$draft = $make($draftPipe = new Pipe('draft'));
$issue = $make($issuePipe = new Pipe('issue'));
$send = $make($sendPipe = new Pipe('send'));
$poll = $make($readPipe = new Pipe('read'));

function job(string $code, string $delivery = 'RC00000'): array
{
    global $config;
    $reference = 'sales:' . $code;
    return [
        'reference' => $reference, 'expected_number' => '1/' . $code,
        'expect' => ['tax_regime' => 'RF01', 'stamp_applies' => false, 'stamp_charged' => false, 'vat' => '22.00', 'payable' => '122.00'],
        'invoice' => [
            'date' => '2026-12-07', 'series' => $code, 'client_reference_id' => $reference, 'expected_total' => '122.00',
            'customer' => ['type' => 'it_business', 'name' => 'Acquirente sintetico S.r.l.', 'vat_number' => $config['buyer'],
                'delivery' => ['recipient_code' => $delivery],
                'address' => ['street' => 'Via delle Prove', 'postal_code' => '20100', 'city' => 'Milano', 'province' => 'MI']],
            'lines' => [['description' => 'Servizio', 'unit_price' => '100.00', 'vat' => ['rate' => '22.00']]],
        ],
    ];
}

function approved(array $info): array
{
    check($info['phase'] === 'draft');
    return ['approval_ref' => 'test-only', 'source_key' => $info['source_key'], 'invoice_id' => $info['invoice_id'], ...$info['checks']];
}

$sent = [];
foreach ([
    ['01', 'RC00000', 'delivered', 'creating'],
    ['02', 'MC00000', 'missed_delivery', 'finalizing'],
    ['03', 'RC00000', 'delivered', 'sending'],
    ['04', 'NS00423', 'review', null],
    ['05', 'TF00000', 'review', null],
    ['06', 'SL00000', 'pending', null],
] as [$series, $code, $final, $fault]) {
    $job = job($series, $code);
    if ($fault === 'creating') {
        $draftPipe->lose = '/invoices';
        holds('reply_lost', fn() => $draft->draft($job));
        $info = $make(new Pipe('read'))->poll($job);
    } else {
        $info = $draft->draft($job);
    }
    check($draft->draft($job)['invoice_id'] === $info['invoice_id']);
    $approval = approved($info);
    holds('poll_before_send', fn() => $send->send($job, $approval));
    holds('approval_mismatch', fn() => $issue->finalize($job, array_replace($approval, ['expected_total' => '12.00'])));
    if ($fault === 'finalizing') {
        $issuePipe->lose = '/finalize';
        holds('reply_lost', fn() => $issue->finalize($job, $approval));
        $numbered = $make(new Pipe('read'))->poll($job);
    } else {
        $numbered = $issue->finalize($job, $approval);
    }
    check($numbered['phase'] === 'finalized');
    holds('approval_changed', fn() => $send->send($job, array_replace($approval, ['approval_ref' => 'changed'])));
    $sendPipe->during = static function () use ($make, $job, $approval): void {
        holds('poll_before_send', fn() => $make(new Pipe('send'))->send($job, $approval));
    };
    if ($fault === 'sending') {
        $sendPipe->lose = '/send';
        holds('reply_lost', fn() => $send->send($job, $approval));
    } else {
        check($send->send($job, $approval)['phase'] === 'pending');
    }
    $sent[] = $info['invoice_id'];
    $verdict = $make(new Pipe('read'))->poll($job);
    check($verdict['phase'] === $final, 'expected_' . $final . '_got_' . $verdict['phase']);
    check($poll->poll($job) === $verdict);
    holds('poll_before_send', fn() => $send->send($job, $approval));
    holds('poll_before_finalize', fn() => $issue->finalize($job, $approval));
    $other = $job;
    $other['reference'] = $other['invoice']['client_reference_id'] = 'another:' . $series;
    holds('duplicate_number', fn() => $draft->draft($other));
    $changed = $job;
    $changed['invoice']['lines'][0]['description'] = 'Changed';
    holds('source_changed', fn() => $draft->draft($changed));
}

$travel = job('07');
$travel['invoice']['operation_regime'] = 'RF11';
$travel['invoice']['lines'][0]['vat'] = ['rate' => '0.00', 'nature' => 'N5', 'legal_reference' => 'Art. 74-ter'];
$travel['invoice']['expected_total'] = $travel['expect']['payable'] = '100.00';
$travel['expect']['tax_regime'] = 'RF11';
$travel['expect']['vat'] = '0.00';
$info = $draft->draft($travel);
$approval = approved($info);
check($issue->finalize($travel, $approval)['phase'] === 'finalized');
check($send->send($travel, $approval)['phase'] === 'pending');
check($poll->poll($travel)['phase'] === 'delivered');
$sent[] = $info['invoice_id'];

$insurance = job('08');
$insurance['invoice']['operation_regime'] = 'RF18';
$insurance['invoice']['lines'][0]['vat'] = ['rate' => '0.00', 'nature' => 'N4', 'legal_reference' => 'Art. 10'];
$insurance['invoice']['expected_total'] = $insurance['expect']['payable'] = '100.00';
$insurance['expect']['tax_regime'] = 'RF18';
$insurance['expect']['vat'] = '0.00';
holds('calculation_mismatch', fn() => $draft->draft($insurance));
$insurance['invoice']['altri_dati_gestionali'] = [['type' => 'NB1']];
check($draft->draft($insurance)['phase'] === 'draft');

$wrong = job('09');
$wrong['invoice']['customer']['vat_number'] = $scope->vat;
holds('buyer_review', fn() => $draft->draft($wrong));
$bad = job('09');
$bad['invoice']['document_type'] = 'TD04';
holds('unsupported_document', fn() => $draft->draft($bad));
holds('live_disabled', fn() => new Scope($scope->account, $scope->company, 'live', $scope->vat, $scope->taxCode));
holds('wrong_credential_mode', fn() => (new HostedTransport('invalid'))->request($scope, 'GET', '/me', null, null));
holds('invalid_grants', fn() => $make(new Pipe('extra'))->draft(job('09')));
holds('not_single_writer', fn() => (new BillingBridge($scope, $draftPipe, $pdo, static fn() => false))->draft(job('09')));
holds('register_changed', fn() => $draft->draft(array_replace(job('09'), ['expected_number' => '2/09'])));
// The same source can be corrected after a failed preflight, before any write intent.
check($draft->draft(job('09'))['phase'] === 'draft');
$wrongIssuer = new Scope($scope->account, $scope->company, 'test', $config['buyer'], $config['buyer']);
holds('wrong_issuer', fn() => (new OpenFatture\Billing\Client($wrongIssuer, $draftPipe))->confirm('invoices:write'));
$draftPipe->alter = static function (string $path, array $response): array {
    if (str_starts_with($path, '/numbering_series')) {
        $response['data']['has_more'] = true;
        $response['data']['next_cursor'] = 'loop';
    }
    return $response;
};
// Invalid cursors must hold, even if a register was present on a prior page.
holds('invalid_request', fn() => $draft->draft(job('10')));
$draftPipe->alter = static function (string $path, array $response): array {
    if (str_starts_with($path, '/numbering_series')) {
        $response['status'] = 200;
        $response['data'] = ['object' => 'list', 'data' => [], 'has_more' => true, 'next_cursor' => 'loop'];
    }
    return $response;
};
holds('register_pagination', fn() => $draft->draft(job('10')));
$draftPipe->alter = null;
$oldDraft = $draft->draft(job('10'));
$stale = approved($oldDraft);
$issuePipe->alter = static function (string $path, array $response): array {
    if (str_starts_with($path, '/invoices/')) {
        $response['data']['review_hash'] = str_repeat('0', 64);
    }
    return $response;
};
holds('review_changed', fn() => $issue->finalize(job('10'), $stale));
$issuePipe->alter = null;
check($poll->poll(job('10'))['phase'] === 'draft');
$pdo->beginTransaction();
holds('dedicated_connection_required', fn() => $draft->draft(job('11')));
$pdo->rollBack();
$ledger = new DispatchLedger($pdo);
$plan = new InvoicePlan($scope, job('12'));
$initial = $ledger->claim($plan->sourceKey, $plan->numberKey, $plan->digest);
$ledger->transition($initial, 'creating');
holds('concurrent_worker', fn() => $ledger->transition($initial, 'creating'));
holds('unresolved_reference', fn() => $poll->poll(job('12')));
holds('unresolved_reference', fn() => $draft->draft(job('12')));
holds('unclaimed_source', fn() => $poll->poll(job('11')));
$sendPipe->during = null;
require __DIR__ . '/credits.php';

// The first sale takes 1/01 again in the new year. On the next day the sandbox switches XSD.
foreach ([['2027-01-10', '01'], ['2027-01-11', '02']] as [$day, $series]) {
    echo json_encode(['advance' => $day], JSON_THROW_ON_ERROR), "\n";
    check(receive()['advanced'] === true);
    $january = $travel;
    $january['reference'] = $january['invoice']['client_reference_id'] = 'trips:2027-' . $series;
    $january['invoice']['series'] = $series;
    $january['invoice']['date'] = $day;
    $january['expected_number'] = '1/' . $series;
    $january['invoice']['lines'][0]['vat']['legal_reference'] = 'Riferimento sintetico di prova';
    $info = $draft->draft($january);
    $approval = approved($info);
    check($issue->finalize($january, $approval)['phase'] === 'finalized');
    check($send->send($january, $approval)['phase'] === 'pending');
    check($poll->poll($january)['phase'] === 'delivered');
    $sent[] = $info['invoice_id'];
}
check($poll->poll(job('01'))['phase'] === 'delivered');
$dump = json_encode($pdo->query('SELECT * FROM openfatture_dispatch')->fetchAll(PDO::FETCH_ASSOC), JSON_THROW_ON_ERROR);
check(!str_contains($dump, $config['buyer']) && !str_contains($dump, 'sintetico') && !str_contains($dump, 'Bearer'));
echo json_encode(['finished' => true, 'runtime' => PHP_VERSION, 'cases' => $cases, 'sent' => $sent], JSON_THROW_ON_ERROR), "\n";
