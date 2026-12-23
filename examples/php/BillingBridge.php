<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

use Closure;
use PDO;

require_once __DIR__ . '/Client.php';
require_once __DIR__ . '/DispatchLedger.php';
require_once __DIR__ . '/DraftRenewal.php';

/**
 * One public entry point per business operation. An interrupted write is recovered by reads only.
 * Retain the immutable job and independent approval in the calling application, outside this ledger.
 */
final class BillingBridge
{
    use DraftRenewal;

    private readonly Client $api;
    private readonly DispatchLedger $ledger;

    public function __construct(
        private readonly Scope $scope,
        Transport $transport,
        PDO $database,
        /** Consult the authoritative local routing decision before every write. */
        private readonly Closure $owns,
        /** Authorize only an explicit renewal of an unnumbered draft. Absent on ordinary workers. */
        private readonly ?Closure $canRenew = null,
    ) {
        $this->api = new Client($scope, $transport);
        $this->ledger = new DispatchLedger($database);
    }

    private function ownership(InvoicePlan $job): void
    {
        ensure(($this->owns)($this->scope, $job->reference, $job->number, $job->date, $job->digest) === true, 'not_single_writer');
    }

    /** Validate a proposed source before approving its route. No stored invoice, number or local claim. */
    public function preflight(array $input): array
    {
        $job = new InvoicePlan($this->scope, $input);
        ensure($this->ledger->find($job->sourceKey, $job->digest, $job->numberKey) === null, 'already_claimed');
        $hash = $this->checkNew($job);
        return ['source_key' => $job->sourceKey, 'job_digest' => $job->digest, ...$job->checks($hash)];
    }

    private function checkNew(InvoicePlan $job): string
    {
        $this->api->confirm('invoices:write', $job->credit !== null);
        ensure($this->api->lookup($job->reference) === null, 'unowned_remote_reference');
        $this->api->checkRegister($job);
        return $this->api->preview($job);
    }

    /** Preview, validate and create only. An existing row never triggers a second create. */
    public function draft(array $input): array
    {
        $job = new InvoicePlan($this->scope, $input);
        $this->ownership($job);
        $row = $this->ledger->find($job->sourceKey, $job->digest, $job->numberKey);
        if ($row !== null && $row['phase'] !== 'new') {
            return $this->poll($input);
        }
        $hash = $this->checkNew($job);
        $this->ownership($job);
        // A failed preflight must not consume the local reference or the expected number.
        $row = $this->ledger->claim($job->sourceKey, $job->numberKey, $job->digest);
        if ($row['phase'] !== 'new') {
            return $this->poll($input);
        }
        $row = $this->ledger->transition($row, 'creating', ['review_hash' => $hash]);
        $doc = $this->api->create($job);
        return $this->recordDraft($row, $job, $doc);
    }

    /** Allocate exactly the approved legal number. This method never queues transmission. */
    public function finalize(array $input, array $approval): array
    {
        $job = new InvoicePlan($this->scope, $input);
        $row = $this->ledger->load($job->sourceKey, $job->digest);
        ensure($row['phase'] === 'draft', 'poll_before_finalize');
        $digest = $job->approval($row, $approval);
        $this->ownership($job);
        $this->api->confirm('invoices:issue');
        $this->api->original($job);
        $doc = $this->api->fetch($row['invoice_id']);
        $this->checkDraft($row, $job, $doc);
        $this->api->checkRegister($job);
        $this->ownership($job);
        $row = $this->ledger->transition($row, 'finalizing', ['approval_digest' => $digest]);
        $doc = $this->api->finalize($row, $job);
        return $this->recordSealed($row, $job, $doc);
    }

    /** A separate explicit release. The durable 'sending' state prevents automatic resubmission. */
    public function send(array $input, array $approval): array
    {
        $job = new InvoicePlan($this->scope, $input);
        $row = $this->ledger->load($job->sourceKey, $job->digest);
        ensure($row['phase'] === 'finalized', 'poll_before_send');
        $job->approval($row, $approval);
        $this->ownership($job);
        $this->api->confirm('invoices:send');
        $this->api->original($job);
        $doc = $this->api->fetch($row['invoice_id']);
        $this->checkSealed($row, $job, $doc);
        $this->ownership($job);
        $row = $this->ledger->transition($row, 'sending');
        $this->api->send($row, $job);
        return $this->result($this->ledger->transition($row, 'pending', ['last_status' => 'submitting']), $job);
    }

    /**
     * Recover lost responses without modifying remote records. A missing reference, an unchanged draft
     * after uncertain finalization or a sealed invoice after uncertain sending needs operator review.
     */
    public function poll(array $input): array
    {
        $job = new InvoicePlan($this->scope, $input);
        $row = $this->ledger->load($job->sourceKey, $job->digest);
        ensure($row['phase'] !== 'renewing', 'renewal_pending');
        $this->api->confirm('invoices:read');
        $id = $this->api->lookup($job->reference);
        ensure($id !== null && ($row['invoice_id'] === null || $row['invoice_id'] === $id), 'unresolved_reference');
        $doc = $this->api->fetch($id);
        if ($row['phase'] === 'creating') {
            return $this->recordDraft($row, $job, $doc);
        }
        if ($row['phase'] === 'draft') {
            $this->checkDraft($row, $job, $doc);
            return $this->result($row, $job);
        }
        if ($row['phase'] === 'finalizing') {
            return $this->recordSealed($row, $job, $doc);
        }
        if ($row['phase'] === 'finalized') {
            $this->checkSealed($row, $job, $doc);
            return $this->result($row, $job);
        }
        ensure(in_array($row['phase'], ['sending', 'pending', 'reconciling', 'delivered', 'missed_delivery', 'review'], true), 'unknown_local_state');
        $sdi = $this->api->checkTransmission($job, $row, $doc);
        $sdiId = $sdi['sdi_id'] ?? null;
        $status = $doc['status'] ?? '';
        $single = ($sdi['attempts'] ?? null) === 1 && ($sdi['best_attempt'] ?? null) === 1
            && ($sdi['adapter'] ?? null) === ($this->scope->live ? 'sdi-direct' : 'sandbox');
        // The direct worker durably fences the dispatch BEFORE the SOAP call. This state can
        // also indicate a lost reply. Only further reads or operator investigation are safe.
        $reconciling = $single && $this->scope->live && $status === 'submitting'
            && ($sdi['phase'] ?? null) === 'reconciling' && ($sdi['operator_alarm'] ?? null) === true
            && $sdiId === null && ($doc['fiscal_issuance'] ?? null) === 'pending';
        $safe = $single && ($sdi['operator_alarm'] ?? null) === false && ($sdi['phase'] ?? null) !== 'reconciling';
        $issued = $safe && $sdiId !== null && ($doc['fiscal_issuance'] ?? null) === 'issued'
            && array_key_exists('phase', $sdi) && $sdi['phase'] === null;
        ensure(!isset($doc['exported_at']) || ($issued && in_array($status, ['delivered', 'not_delivered'], true)), 'unresolved_send');
        $next = match (true) {
            $row['phase'] === 'review' => 'review',
            $reconciling => 'reconciling',
            !$safe => 'review',
            $issued && $status === 'delivered' => 'delivered',
            $issued && $status === 'not_delivered' => 'missed_delivery',
            in_array($status, ['submitting', 'submitted'], true) => 'pending',
            default => 'review',
        };
        if (in_array($row['phase'], ['delivered', 'missed_delivery'], true) && $next !== $row['phase']) {
            $next = 'review';
        }
        $known = ['submitting', 'submitted', 'delivered', 'not_delivered', 'rejected', 'transmission_failed'];
        $status = in_array($status, $known, true) ? $status : 'unknown';
        if ($row['phase'] !== $next || $row['last_status'] !== $status || $row['sdi_id'] !== $sdiId) {
            $row = $this->ledger->transition($row, $next, ['last_status' => $status, 'sdi_id' => $sdiId]);
        }
        return $this->result($row, $job);
    }

    private function checkDraft(array $row, InvoicePlan $job, array $doc, bool $stale = false): void
    {
        $job->review($doc, $row['review_hash']);
        $version = (int)($row['draft_version'] ?? 1);
        ensure(($doc['status'] ?? null) === 'draft' && ($doc['version'] ?? null) === $version
            && ($version === 1 || isset($row['renewal_digest']))
            && ($doc['revision'] ?? null) === 1 && ($doc['derivation_stale'] ?? null) === $stale
            && ($doc['fiscal_issuance'] ?? null) === 'not_issued' && ($doc['date_source'] ?? null) === 'input'
            && array_key_exists('finalized_at', $doc) && $doc['finalized_at'] === null
            && is_array($doc['artifacts'] ?? null) && array_key_exists('canonical', $doc['artifacts']) && $doc['artifacts']['canonical'] === null
            && array_key_exists('number', $doc) && $doc['number'] === null
            && array_key_exists('sdi', $doc) && $doc['sdi'] === null
            && array_key_exists('exported_at', $doc) && $doc['exported_at'] === null, 'draft_changed');
    }

    private function recordDraft(array $row, InvoicePlan $job, array $doc): array
    {
        $this->checkDraft($row, $job, $doc);
        return $this->result($this->ledger->transition($row, 'draft', [
            'invoice_id' => $doc['id'], 'draft_version' => $doc['version'], 'last_status' => 'draft',
        ]), $job);
    }

    private function checkSealed(array $row, InvoicePlan $job, array $doc): void
    {
        $job->review($doc, $row['review_hash']);
        ensure(($doc['status'] ?? null) === 'finalized' && ($doc['number'] ?? null) === $job->number
            && ($doc['revision'] ?? null) === 1 && ($doc['version'] ?? null) === (int)$row['draft_version'] + 1
            && ($doc['fiscal_issuance'] ?? null) === 'not_issued' && array_key_exists('sdi', $doc) && $doc['sdi'] === null
            && array_key_exists('exported_at', $doc) && $doc['exported_at'] === null
            && is_string($doc['artifacts']['canonical']['sha256'] ?? null)
            && preg_match('/^[a-f0-9]{64}$/D', $doc['artifacts']['canonical']['sha256'])
            && ($row['phase'] === 'finalizing' || $row['sealed_sha256'] === $doc['artifacts']['canonical']['sha256'])
            && array_key_exists('downloaded_at', $doc['artifacts']['canonical']) && $doc['artifacts']['canonical']['downloaded_at'] === null,
            'unexpected_finalization');
    }

    private function recordSealed(array $row, InvoicePlan $job, array $doc): array
    {
        $this->checkSealed($row, $job, $doc);
        return $this->result($this->ledger->transition($row, 'finalized', [
            'sealed_version' => $doc['version'], 'sealed_sha256' => $doc['artifacts']['canonical']['sha256'], 'last_status' => 'finalized',
        ]), $job);
    }

    private function result(array $row, InvoicePlan $job): array
    {
        return [
            'source_key' => $row['source_key'], 'invoice_id' => $row['invoice_id'],
            'phase' => $row['phase'], 'status' => $row['last_status'], 'sdi_id' => $row['sdi_id'],
            'checks' => $job->approvalChecks($row),
        ];
    }
}
