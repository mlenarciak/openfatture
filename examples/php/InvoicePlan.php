<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

require_once __DIR__ . '/Transport.php';
require_once __DIR__ . '/CreditSource.php';

/** One sale or verified linked credit from an approved register. Values are decimal strings. */
final class InvoicePlan
{
    public readonly ?CreditSource $credit;
    public readonly array $invoice;
    public readonly array $expected;
    public readonly string $reference;
    public readonly string $number;
    public readonly string $date;
    public readonly string $sourceKey;
    public readonly string $numberKey;
    public readonly string $digest;

    private static function sorted(mixed $value): mixed
    {
        if (is_array($value)) {
            if (!array_is_list($value)) {
                ksort($value, SORT_STRING);
            }
            return array_map(self::sorted(...), $value);
        }
        ensure(is_string($value) || is_int($value) || is_bool($value) || $value === null, 'unsupported_value');
        return $value;
    }

    private static function digestOf(array $value): string
    {
        return hash('sha256', json_encode(self::sorted($value), JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
    }

    public function __construct(public readonly Scope $scope, array $job)
    {
        $credit = array_key_exists('original', $job);
        ensure(count($job) === ($credit ? 5 : 4) && (!$credit || is_array($job['original'])) && is_array($job['invoice'] ?? null) && is_array($job['expect'] ?? null)
            && is_string($job['reference'] ?? null) && is_string($job['expected_number'] ?? null), 'invalid_job');
        $this->reference = $job['reference'];
        $this->number = $job['expected_number'];
        $doc = $this->invoice = $job['invoice'];
        $expect = $this->expected = $job['expect'];
        ensure(strlen($this->reference) <= 128 && (bool)preg_match('/^[a-z][a-z0-9_]{0,62}:[a-zA-Z0-9][a-zA-Z0-9_-]*$/D', $this->reference)
            && ($doc['client_reference_id'] ?? null) === $this->reference, 'invalid_reference');
        ensure(is_string($doc['date'] ?? null) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $doc['date'], $parts)
            && checkdate((int)$parts[2], (int)$parts[3], (int)$parts[1]), 'invalid_date');
        $this->date = $doc['date'];
        $series = $doc['series'] ?? null;
        ensure(is_string($series) && (bool)preg_match('/^[A-Z0-9][A-Z0-9_-]{0,9}$/D', $series), 'invalid_series');
        $suffix = $series === 'FV' ? '' : '/' . $series;
        ensure((bool)preg_match('~^([0-9]{1,9})' . preg_quote($suffix, '~') . '$~D', $this->number, $seq)
            && (int)$seq[1] > 0, 'number_series_mismatch');
        $this->credit = $credit ? new CreditSource($job['original'], $doc) : null;
        if ($credit) {
            ensure(in_array($expect['tax_regime'] ?? null, ['RF01', 'RF11'], true)
                && ($expect['stamp_charged'] ?? null) === false
                && $job['original']['vat_number'] !== $scope->vat && $job['original']['tax_code'] !== $scope->taxCode, 'credit_scope');
        } else {
            $customer = $doc['customer'] ?? null;
            ensure(is_array($customer) && in_array($customer['type'] ?? null, ['it_individual', 'it_business', 'it_entity'], true)
                && ($customer['address']['country'] ?? 'IT') === 'IT'
                && ($customer['vat_number'] ?? null) !== $scope->vat && ($customer['tax_code'] ?? null) !== $scope->taxCode, 'buyer_review');
            ensure(($doc['type'] ?? 'invoice') === 'invoice' && in_array($doc['document_type'] ?? 'TD01', ['TD01', 'TD02'], true)
                && ($doc['date_source'] ?? 'input') === 'input'
                && !array_intersect(['related_document', 'origin_invoice', 'fatturapa_overrides', 'tax_regime', 'review_hash'], array_keys($doc)),
                'unsupported_document');
        }
        ensure(is_array($doc['lines'] ?? null) && array_is_list($doc['lines']) && count($doc['lines']) > 0, 'missing_lines');
        foreach ($doc['lines'] as $line) {
            ensure(is_array($line) && is_string($line['vat']['rate'] ?? null) && is_string($line['unit_price'] ?? null)
                && !isset($line['derived']) && !isset($line['vat_source']) && is_string($line['item_code'] ?? '')
                && strtoupper(trim($line['item_code'] ?? '')) !== 'BOLLO', 'line_review');
        }
        ensure(count($expect) === 5 && in_array($expect['tax_regime'] ?? null, ['RF01', 'RF11', 'RF18'], true)
            && ($credit || ($doc['operation_regime'] ?? 'RF01') === $expect['tax_regime'])
            && is_bool($expect['stamp_applies'] ?? null) && is_bool($expect['stamp_charged'] ?? null), 'tax_review');
        foreach ([$doc['expected_total'] ?? null, $expect['vat'] ?? null, $expect['payable'] ?? null] as $amount) {
            ensure(is_string($amount) && (bool)preg_match('/^(0|[1-9]\d{0,10})\.\d{2}$/D', $amount), 'invalid_amount');
        }
        ensure($doc['expected_total'] !== '0.00', 'nonpositive_sale');
        $partition = [$scope->account, $scope->company, $scope->mode];
        $this->sourceKey = self::digestOf([...$partition, $this->reference]);
        $this->numberKey = self::digestOf([...$partition, $parts[1], $this->number]);
        $this->digest = self::digestOf([$partition, $scope->vat, $scope->taxCode, $job]);
    }

    public function __debugInfo(): array { return ['source_key' => $this->sourceKey]; }

    /** Reject a change of legal entity, mode, calculation or invoice, including a same-total change of duty. */
    public function review(array $doc, ?string $expectedHash = null, bool $preview = false): string
    {
        $hash = $doc['review_hash'] ?? null;
        $matches = ($doc['object'] ?? null) === ($preview ? 'invoice_preview' : 'invoice')
            && ($doc['livemode'] ?? null) === $this->scope->live
            && ($this->credit !== null || (($doc['type'] ?? null) === 'invoice' && !isset($doc['origin_invoice'])))
            && ($doc['document_type'] ?? null) === ($this->invoice['document_type'] ?? 'TD01')
            && ($doc['series'] ?? null) === $this->invoice['series']
            && ($doc['client_reference_id'] ?? null) === $this->reference
            && ($doc['date'] ?? null) === $this->date
            && ($doc['tax_regime'] ?? null) === $this->expected['tax_regime']
            && ($doc['stamp_duty']['applies'] ?? null) === $this->expected['stamp_applies']
            && ($doc['stamp_duty']['charged_to_customer'] ?? null) === $this->expected['stamp_charged']
            && ($doc['totals']['vat'] ?? null) === $this->expected['vat']
            && ($doc['totals']['amount_payable'] ?? null) === $this->expected['payable']
            && ($doc['totals']['document_total'] ?? null) === $this->invoice['expected_total'];
        ensure($matches, 'calculation_mismatch');
        if ($this->credit !== null) {
            $this->credit->checkNote($doc, $preview);
        } else {
            foreach (['type', 'vat_number', 'tax_code'] as $field) {
                ensure(($doc['customer_details'][$field] ?? null) === ($this->invoice['customer'][$field] ?? null), 'buyer_mismatch');
            }
        }
        ensure(is_string($hash) && (bool)preg_match('/^[a-f0-9]{64}$/D', $hash)
            && ($expectedHash === null || hash_equals($expectedHash, $hash)), 'review_changed');
        return $hash;
    }

    public function checks(string $reviewHash): array
    {
        return ['expected_number' => $this->number, 'expected_date' => $this->date,
            'expected_total' => $this->invoice['expected_total'], 'expected_review_hash' => $reviewHash];
    }

    /** A renewed draft invalidates all prior approvals even if the derived document hashes are identical. */
    public function approvalChecks(array $row): array
    {
        $checks = $this->checks($row['review_hash']);
        if (isset($row['renewal_digest'])) {
            $checks['renewal_digest'] = $row['renewal_digest'];
        }
        return $checks;
    }

    /** A trusted business approval must supply its own reference and the exact reviewed facts. */
    public function approval(array $row, array $approval): string
    {
        $ref = $approval['approval_ref'] ?? null;
        ensure(is_string($ref) && (bool)preg_match('/^[a-zA-Z0-9_-]{1,100}$/D', $ref), 'missing_approval');
        $expected = ['approval_ref' => $ref, 'source_key' => $this->sourceKey, 'invoice_id' => $row['invoice_id'], ...$this->approvalChecks($row)];
        $digest = self::digestOf($expected);
        ensure(hash_equals($digest, self::digestOf($approval)), 'approval_mismatch');
        ensure($row['approval_digest'] === null || hash_equals($row['approval_digest'], $digest), 'approval_changed');
        return $digest;
    }
}
