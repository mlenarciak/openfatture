<?php
declare(strict_types=1);

use OpenFatture\Billing\Hold;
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
