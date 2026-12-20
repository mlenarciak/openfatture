<?php
declare(strict_types=1);

use OpenFatture\Billing\BillingBridge;
use OpenFatture\Billing\CutoverGate;
use OpenFatture\Billing\InvoicePlan;
use OpenFatture\Billing\Scope;

require_once __DIR__ . '/../CutoverGate.php';

$pdo->exec(file_get_contents(__DIR__ . '/../cutover.sql'));
// The approval store here is a stand-in. Only generated IDs are accepted.
$approvedEvidence = [];
$proof = static function () use (&$approvedEvidence): string {
    $id = hash('sha256', 'fixture-' . count($approvedEvidence));
    $approvedEvidence[$id] = true;
    return $id;
};
$authorize = static function (Scope $issuer, string $operation, array $facts, string $id) use (&$approvedEvidence): bool {
    if ($operation === 'transfer') {
        check($facts['count'] >= 0 && strlen($facts['inventory_digest']) === 64);
    }
    return isset($approvedEvidence[$id]);
};
$gate = new CutoverGate($scope, $pdo, $authorize);
$owners = new CutoverGate($scope, $pdo);
$old = 'orders:27';
$oldExcluded = 'fees:53';
$test = job('01', 'ABC1234');
$plan = new InvoicePlan($scope, $test);
$permitted = static fn(InvoicePlan $job) => $owners->owns($job->scope, $job->reference, $job->number, $job->date, $job->digest);
check(!$permitted($plan));
holds('route_missing', fn() => $gate->beginLegacy($old, 'allocate', $proof()));
holds('route_unauthorized', fn() => $owners->install($proof()));
holds('route_unauthorized', fn() => $gate->install(str_repeat('b', 64)));
$installProof = $proof();
$gate->install($installProof, true);
holds('duplicate_route_claim', fn() => $gate->install($proof()));
$gate->exclude($oldExcluded, $proof());
holds('source_claimed', fn() => $gate->beginLegacy($oldExcluded, 'send', $proof()));
holds('wrong_route_phase', fn() => $gate->release($plan, $proof()));
holds('unknown_legacy_step', fn() => $gate->beginLegacy($old, 'retry', $proof()));
$gate->beginLegacy($old, 'allocate', $proof());
holds('legacy_step_held', fn() => $gate->beginLegacy($old, 'send', $proof()));
$gate->closeLegacy($old, 'allocate', $proof());
holds('legacy_step_held', fn() => $gate->beginLegacy($old, 'allocate', $proof()));
$gate->beginLegacy($old, 'send', $proof());
holds('legacy_step_held', fn() => $gate->beginLegacy($old, 'send', $proof()));
holds('legacy_step_held', fn() => $gate->beginLegacy($old, 'prepare', $proof()));

// Compete for admission between the application approval and the actual transactional write.
$racing = new CutoverGate($scope, $pdo, static function () use ($gate, $proof): bool {
    $gate->freeze($proof());
    return true;
});
holds('wrong_route_phase', fn() => $racing->beginLegacy('manual:2', 'send', $proof()));
holds('wrong_route_phase', fn() => $gate->beginLegacy('orders:63', 'allocate', $proof()));
holds('wrong_route_phase', fn() => $gate->resume($proof()));
$known = [$old, $oldExcluded];
holds('legacy_in_flight', fn() => $gate->transfer($known, $proof()));
$gate->closeLegacy($old, 'send', $proof());
holds('legacy_step_missing', fn() => $gate->closeLegacy($old, 'send', $proof()));
holds('legacy_inventory_mismatch', fn() => $gate->transfer([$old, $old], $proof()));
holds('legacy_inventory_mismatch', fn() => $gate->transfer([$old, 'fees:99'], $proof()));
holds('legacy_inventory_mismatch', fn() => $gate->transfer([], $proof()));

foreach (['01', '02', '03', '04'] as $register) {
    $gate->opening($register, 2026, 1, '2026-12-01', $proof());
}
$gate->opening('05', 2026, 22, '2026-12-01', $proof());
$gate->opening('06', 2026, 1, '2026-12-08', $proof());
holds('duplicate_route_claim', fn() => $gate->opening('02', 2026, 1, '2026-12-01', $proof()));
holds('invalid_opening', fn() => $gate->opening('FV', 2026, 1, '2026-12-01', $proof()));
holds('invalid_opening', fn() => $gate->opening('03', 2026, 1, '2025-12-01', $proof()));
holds('duplicate_route_claim', fn() => $gate->transfer($known, $installProof)); // rolls back phase too
holds('wrong_route_phase', fn() => $gate->release($plan, $proof()));
$gate->transfer(array_reverse($known), $proof());
holds('wrong_route_phase', fn() => $gate->beginLegacy('manual:8', 'send', $proof()));
holds('wrong_route_phase', fn() => $gate->freeze($proof()));
holds('wrong_route_phase', fn() => $gate->transfer($known, $proof()));
foreach (['05', '06', '07'] as $register) {
    holds('outside_opening', fn() => $gate->release(new InvoicePlan($scope, job($register)), $proof()));
}
$alreadySent = $test;
$alreadySent['reference'] = $alreadySent['invoice']['client_reference_id'] = $old;
holds('duplicate_route_claim', fn() => $gate->release(new InvoicePlan($scope, $alreadySent), $proof()));
$padded = array_replace($test, ['expected_number' => '01/01']);
holds('unsupported_register', fn() => $gate->release(new InvoicePlan($scope, $padded), $proof()));
$preflight = new BillingBridge($scope, new Pipe('draft'), $pdo, $owners->owns(...));
holds('register_changed', fn() => $preflight->preflight(array_replace($test, ['expected_number' => '2/01'])));
$checks = $preflight->preflight($test);
check($checks['job_digest'] === $plan->digest && $checks['expected_number'] === '1/01');
check(!$permitted($plan));
$gate->release($plan, $proof());
check($permitted($plan));
$replayed = $test;
$replayed['invoice']['lines'][0]['description'] = 'Altro';
check(!$permitted(new InvoicePlan($scope, $replayed)));
holds('duplicate_route_claim', fn() => $gate->release(new InvoicePlan($scope, $replayed), $proof()));
$replayed['reference'] = $replayed['invoice']['client_reference_id'] = 'other:01';
holds('duplicate_route_claim', fn() => $gate->release(new InvoicePlan($scope, $replayed), $proof()));
$other = new Scope($scope->account, 'cmp_' . str_repeat('1', 26), 'live', $scope->vat, $scope->taxCode, true);
$otherGate = new CutoverGate($other, $pdo, $authorize);
holds('duplicate_route_claim', fn() => $otherGate->install($proof()));
holds('route_missing', fn() => $otherGate->pause($proof()));
holds('wrong_route_binding', fn() => $gate->release(new InvoicePlan($other, $test), $proof()));
check(!$permitted(new InvoicePlan($other, $test)));
$isolated = new Scope($scope->account, $scope->company, 'test', $scope->vat, $scope->taxCode);
$isolatedGate = new CutoverGate($isolated, $pdo, $authorize);
$isolatedGate->install($proof());
holds('wrong_route_phase', fn() => $isolatedGate->beginLegacy('manual:10', 'send', $proof()));
check(!$permitted(new InvoicePlan($isolated, $test)));

$next = $test;
$next['reference'] = $next['invoice']['client_reference_id'] = 'sales:2027';
$next['invoice']['date'] = '2027-01-02';
$jan = new InvoicePlan($scope, $next);
holds('outside_opening', fn() => $gate->release($jan, $proof()));
$gate->pause($proof());
check(!$permitted($plan));
holds('wrong_route_phase', fn() => $gate->release($jan, $proof()));
holds('not_single_writer', fn() => (new BillingBridge($scope, new Pipe('draft'), $pdo, $owners->owns(...)))->draft($test));
$gate->opening('01', 2027, 1, '2027-01-01', $proof());
$gate->resume($proof());
$gate->release($jan, $proof());
check($permitted($jan) && $permitted($plan));
$pdo->beginTransaction();
holds('dedicated_connection_required', fn() => $permitted($plan));
holds('dedicated_connection_required', fn() => $gate->pause($proof()));
$pdo->rollBack();
foreach (['02', '03', '04'] as $register) {
    $gate->release(new InvoicePlan($scope, job($register, 'ABC1234')), $proof());
}
$events = $pdo->query('SELECT * FROM openfatture_route_event ORDER BY version')->fetchAll(PDO::FETCH_ASSOC);
check(!str_contains(json_encode($events, JSON_THROW_ON_ERROR), $old));
check(count($events) === (int)$pdo->query('SELECT SUM(version) FROM openfatture_route')->fetchColumn());
