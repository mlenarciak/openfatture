<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

/** Explicit operator intervention confined to one still-unnumbered draft of the original job. */
trait DraftRenewal
{
    /**
     * The caller supplies an opaque operator decision, independently verified by canRenew.
     * A pending intent can only be reconciled by reads. It never authorizes a second PATCH.
     */
    public function renewDraft(array $input, string $operatorRef): array
    {
        ensure($this->canRenew !== null && preg_match('/^[a-zA-Z0-9_-]{1,100}$/D', $operatorRef), 'renewal_unauthorized');
        $job = new InvoicePlan($this->scope, $input);
        $row = $this->ledger->load($job->sourceKey, $job->digest);
        ensure(in_array($row['phase'], ['draft', 'renewing'], true)
            && $row['last_status'] === 'draft' && $row['approval_digest'] === null
            && $row['sealed_version'] === null && $row['sealed_sha256'] === null && $row['sdi_id'] === null
            && $row['number_key'] === $job->numberKey && (int)$row['draft_version'] > 0, 'not_renewable');
        $id = Client::id($row['invoice_id']);
        $version = (int)$row['draft_version'];
        $pending = $row['phase'] === 'renewing';

        $this->ownership($job);
        $this->api->confirm('invoices:write', $job->credit !== null);
        ensure($this->api->lookup($job->reference) === $id, 'unresolved_reference');
        $current = $this->api->fetch($id);
        $rederived = $current['version'] === $version + 1;
        if (!$rederived) {
            ensure(!$pending, 'renewal_unresolved');
            // No reason to write to a current draft. A changed version or content also stops here.
            $this->checkDraft($row, $job, $current, true);
        }
        $this->api->checkRegister($job);
        $hash = $this->api->preview($job);
        $decision = [
            'action' => 'renew_draft', 'operator_ref' => $operatorRef, 'source_key' => $job->sourceKey,
            'job_digest' => $job->digest, 'invoice_id' => $id,
            'prior_version' => $version, 'prior_review_hash' => $row['review_hash'],
            ...$job->checks($hash),
        ];
        $digest = hash('sha256', json_encode($decision, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
        $fields = ['renewal_digest' => $digest, 'draft_version' => $version + 1, 'review_hash' => $hash];
        $target = array_replace($row, $fields);
        if ($rederived) {
            // Recover only the immediately following version, identical to a fresh preview of this immutable job.
            $this->checkDraft($target, $job, $current);
        }
        ensure(!$pending || $row['renewal_digest'] === $digest, 'renewal_changed');
        ensure(($this->canRenew)($this->scope, $decision) === true, 'renewal_unauthorized');
        $this->ownership($job);
        if (!$pending) {
            $row = $this->ledger->transition($row, 'renewing', ['renewal_digest' => $digest]);
        }
        if (!$rederived) {
            $changed = $this->api->rederive($row, $job);
            $this->checkDraft($target, $job, $changed);
        }
        // A fresh read detects a changed profile or a concurrent edit. Leave uncertain results closed.
        $this->checkDraft($target, $job, $this->api->fetch($id));
        $this->ownership($job);
        return $this->result($this->ledger->transition($row, 'draft', $fields), $job);
    }
}
