<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

require_once __DIR__ . '/Transport.php';

/** An independently reconciled, single original. This bridge supports whole domestic credits only. */
final class CreditSource
{
    private const FIELDS = ['id', 'number', 'date', 'sdi_id', 'review_hash', 'version', 'vat_number', 'tax_code'];
    private const NOTE_FIELDS = ['date', 'series', 'lines', 'notes', 'overrides', 'expected_total', 'client_reference_id'];
    public readonly string $id;
    public readonly int $version;

    public function __construct(private readonly array $approved, array $note)
    {
        ensure(count($approved) === count(self::FIELDS) && !array_diff(self::FIELDS, array_keys($approved)), 'original_evidence');
        ensure(is_string($approved['id']) && preg_match('/^inv_[0-9A-HJKMNP-TV-Z]{26}$/D', $approved['id'])
            && is_int($approved['version']) && $approved['version'] > 0
            && is_string($approved['review_hash']) && preg_match('/^[a-f0-9]{64}$/D', $approved['review_hash'])
            && is_string($approved['number']) && trim($approved['number']) !== ''
            && is_string($approved['sdi_id']) && preg_match('/^[1-9][0-9]{0,17}$/D', $approved['sdi_id'])
            && is_string($approved['date']) && preg_match('/^\d{4}-\d{2}-\d{2}$/D', $approved['date'])
            && $approved['date'] <= $note['date'], 'original_evidence');
        ensure(($approved['vat_number'] !== null || $approved['tax_code'] !== null)
            && ($approved['vat_number'] === null || (is_string($approved['vat_number']) && preg_match('/^\d{11}$/D', $approved['vat_number'])))
            && ($approved['tax_code'] === null || (is_string($approved['tax_code']) && preg_match('/^(?:\d{11}|[A-Z0-9]{16})$/D', $approved['tax_code']))),
            'original_buyer');
        $this->id = $approved['id'];
        $this->version = $approved['version'];
        ensure(($note['type'] ?? null) === 'credit_note' && ($note['document_type'] ?? null) === 'TD04'
            && ($note['origin_invoice'] ?? null) === $this->id
            && !array_diff(array_keys($note), self::NOTE_FIELDS, ['origin_invoice', 'type', 'document_type']), 'invalid_credit');
    }

    public function __debugInfo(): array { return []; }

    private function link(): array
    {
        return array_intersect_key($this->approved, array_flip(['number', 'date', 'sdi_id']));
    }

    public function checkNote(array $doc, bool $preview): void
    {
        ensure(($doc['type'] ?? null) === 'credit_note' && ($doc['document_type'] ?? null) === 'TD04'
            && ($preview || ($doc['origin_invoice'] ?? null) === $this->id), 'credit_link');
        foreach ($this->link() as $key => $value) {
            ensure(($doc['related_document'][$key] ?? null) === $value, 'credit_link');
        }
        $this->buyer($doc);
    }

    private function buyer(array $doc): void
    {
        $buyer = $doc['customer_details'] ?? [];
        ensure(in_array($buyer['type'] ?? null, ['it_individual', 'it_business', 'it_entity'], true)
            && ($buyer['address']['country'] ?? 'IT') === 'IT'
            && ($buyer['vat_number'] ?? null) === $this->approved['vat_number']
            && ($buyer['tax_code'] ?? null) === $this->approved['tax_code'], 'original_buyer');
    }

    /** Fetch by ID inside the authenticated company. A different receipt, buyer or approval requires review. */
    public function inspect(InvoicePlan $job, array $sale): void
    {
        $sdi = $sale['sdi'] ?? [];
        ensure(($sale['object'] ?? null) === 'invoice' && ($sale['livemode'] ?? null) === $job->scope->live
            && ($sale['type'] ?? null) === 'invoice' && !isset($sale['origin_invoice'])
            && ($sale['document_type'] ?? null) === 'TD01' && ($sale['id'] ?? null) === $this->id
            && ($sale['version'] ?? null) === $this->version && ($sale['review_hash'] ?? null) === $this->approved['review_hash']
            && ($sale['date'] ?? null) === $this->approved['date'] && ($sale['number'] ?? null) === $this->approved['number']
            && in_array($sale['status'] ?? null, ['delivered', 'not_delivered'], true)
            && ($sale['fiscal_issuance'] ?? null) === 'issued' && ($sdi['sdi_id'] ?? null) === $this->approved['sdi_id']
            && ($sdi['adapter'] ?? null) === ($job->scope->live ? 'sdi-direct' : 'sandbox')
            && ($sdi['attempts'] ?? null) === 1 && ($sdi['operator_alarm'] ?? null) === false
            && array_key_exists('phase', $sdi) && $sdi['phase'] === null, 'original_changed');
        $this->buyer($sale);
        ensure(($sale['tax_regime'] ?? null) === $job->expected['tax_regime']
            && ($sale['stamp_duty']['applies'] ?? null) === $job->expected['stamp_applies']
            && ($sale['stamp_duty']['charged_to_customer'] ?? null) === false
            && ($sale['totals']['document_total'] ?? null) === $job->invoice['expected_total']
            && ($sale['totals']['vat'] ?? null) === $job->expected['vat']
            && ($sale['totals']['amount_payable'] ?? null) === $job->expected['payable'], 'whole_credit_only');
    }

    /** Simulate the linked route using only the verified original's frozen buyer and references. */
    public function previewBody(array $note, array $sale): array
    {
        unset($note['origin_invoice']);
        $note['customer'] = $sale['customer_details'];
        $note['related_document'] = $this->link();
        if (isset($sale['operation_regime'])) {
            $note['operation_regime'] = $sale['operation_regime'];
        }
        return $note;
    }

    public function actionBody(array $note): array
    {
        return array_intersect_key($note, array_flip(self::NOTE_FIELDS));
    }

    /** Both documents are normalized by the API before comparing the actual tax bases and line economics. */
    public function checkBreakdown(array $sale, array $preview): void
    {
        foreach (['customer_tax_ids', 'vat_summary', 'lines'] as $key) {
            ensure(is_array($sale[$key] ?? null) && $sale[$key] === ($preview[$key] ?? null), 'credit_breakdown');
        }
    }
}
