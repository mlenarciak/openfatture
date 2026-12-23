<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

require_once __DIR__ . '/InvoicePlan.php';

/** Narrow, company-scoped operations used by this integration. No export or credential-management calls. */
final class Client
{
    public function __construct(public readonly Scope $scope, private readonly Transport $transport) {}

    private function request(string $method, string $path, ?array $payload = null, ?string $etag = null, int $status = 200): Response
    {
        $response = $this->transport->request($this->scope, $method, $path, $payload, $etag);
        if ($response->status !== $status) {
            // A conflict or timeout never authorizes switching provider or submitting another invoice.
            throw new Hold(match ($response->status) {
                400 => 'invalid_request',
                401, 403 => 'unauthorized',
                404 => 'not_found',
                409, 412 => 'refresh_required',
                422 => 'validation_failed',
                429 => 'rate_limited',
                default => 'unexpected_api_result',
            });
        }
        return $response;
    }

    /** Verify key ownership and issuer separately. Recheck on every worker entry. */
    public function confirm(string $grant, bool $creditDraft = false, bool $readOnly = false): void
    {
        $scope = $this->scope;
        $me = $this->request('GET', '/me')->data;
        $credential = $me['credential'] ?? [];
        $grants = $credential['scopes'] ?? null;
        ensure(($me['object'] ?? null) === 'me' && ($credential['type'] ?? null) === 'api_key'
            && ($credential['kind'] ?? null) === 'operational' && ($credential['agent'] ?? null) === false
            && ($credential['livemode'] ?? null) === $scope->live && ($credential['company'] ?? null) === $scope->company
            && ($credential['account'] ?? null) === $scope->account && is_array($grants), 'wrong_credential');
        ensure(array_key_exists('expires_at', $credential)
            && ($credential['expires_at'] === null || strtotime($credential['expires_at']) > time()), 'expired_credential');
        $canRead = array_intersect(['invoices:read', 'invoices:write', 'invoices:issue'], $grants);
        ensure($canRead && in_array('company:read', $grants, true)
            && ($grant === 'invoices:read' || in_array($grant, $grants, true))
            && (!$creditDraft || in_array('invoices:send', $grants, true))
            && !array_diff($grants, ['company:read', 'invoices:read', 'invoices:write', 'invoices:issue', 'invoices:send']), 'invalid_grants');

        if ($readOnly) {
            ensure($grant === 'invoices:read' && !array_diff($grants, ['company:read', 'invoices:read']), 'reader_required');
        }
        $company = $this->request('GET', '/company')->data;
        ensure(($company['object'] ?? null) === 'company' && ($company['id'] ?? null) === $scope->company
            && ($company['account'] ?? null) === $scope->account, 'wrong_company');
        if ($scope->live) {
            ensure(($company['sandbox_only'] ?? null) === false && in_array($company['live_status'] ?? null,
                $grant === 'invoices:read' ? ['active', 'suspended'] : ['active'], true)
                && ($company['live_adapter'] ?? null) === 'sdi-direct'
                && ($company['vat_verification']['state'] ?? null) === 'verified', 'direct_channel_inactive');
        }
        $result = $this->request('GET', '/company/profile?mode=' . $scope->mode)->data;
        $profile = $result['profile'] ?? [];
        $supplier = $profile['identity'] ?? [];
        ensure(($result['object'] ?? null) === 'fiscal_profile' && ($result['company'] ?? null) === $scope->company
            && ($result['livemode'] ?? null) === $scope->live
            && ($profile['segment'] ?? null) === 'societa' && in_array($profile['legal_form'] ?? null, ['srl', 'srls'], true)
            && ($profile['tax_regime'] ?? null) === 'RF01' && ($profile['activity_kind'] ?? null) === 'business'
            && ($supplier['country'] ?? null) === 'IT' && ($supplier['vat_number'] ?? null) === $scope->vat
            && ($supplier['tax_code'] ?? null) === $scope->taxCode, 'wrong_issuer');
    }

    /** Look at every page and stop on stale numbering. A preview is never a reservation. */
    public function checkRegister(InvoicePlan $job): void
    {
        $year = (int)substr($job->date, 0, 4);
        $seen = [];
        $query = ['year' => $year, 'limit' => 100];
        $found = null;
        do {
            $page = $this->request('GET', '/numbering_series?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986))->data;
            ensure(($page['object'] ?? null) === 'list' && is_array($page['data'] ?? null)
                && array_key_exists('next_cursor', $page) && ($page['has_more'] ?? null) === ($page['next_cursor'] !== null), 'bad_register_page');
            foreach ($page['data'] as $entry) {
                if (($entry['code'] ?? null) === $job->invoice['series']) {
                    ensure($found === null, 'duplicate_register');
                    $found = $entry;
                }
            }
            $cursor = $page['next_cursor'];
            if ($cursor !== null) {
                ensure(is_string($cursor) && strlen($cursor) > 0 && strlen($cursor) <= 8192
                    && count($seen) < 100 && !isset($seen[$cursor]), 'register_pagination');
                $query['cursor'] = $cursor;
                $seen[$cursor] = true;
            }
        } while ($cursor !== null);
        ensure(($found['object'] ?? null) === 'numbering_series' && ($found['livemode'] ?? null) === $this->scope->live
            && ($found['year'] ?? null) === $year && ($found['next_number'] ?? null) === $job->number
            && ($found['not_before'] ?? '') <= $job->date && ($found['last_date'] ?? '') <= $job->date, 'register_changed');
    }

    public function lookup(string $source): ?string
    {
        $page = $this->request('GET', '/invoices?client_reference_id=' . rawurlencode($source))->data;
        ensure(($page['object'] ?? null) === 'list' && ($page['has_more'] ?? null) === false
            && array_key_exists('next_cursor', $page) && $page['next_cursor'] === null
            && is_array($page['data'] ?? null) && array_is_list($page['data']) && count($page['data']) <= 1, 'ambiguous_reference');
        if (!$page['data']) {
            return null;
        }
        $row = $page['data'][0];
        ensure(($row['livemode'] ?? null) === $this->scope->live && ($row['client_reference_id'] ?? null) === $source, 'wrong_reference');
        return self::id($row['id'] ?? null);
    }

    public static function id(mixed $id): string
    {
        ensure(is_string($id) && (bool)preg_match('/^inv_[0-9A-HJKMNP-TV-Z]{26}$/D', $id), 'invalid_invoice_id');
        return $id;
    }

    public function original(InvoicePlan $job): ?array
    {
        if (!$job->credit) {
            return null;
        }
        $sale = $this->fetch($job->credit->id);
        $job->credit->inspect($job, $sale);
        return $sale;
    }

    public function preview(InvoicePlan $job): string
    {
        $sale = $this->original($job);
        $input = $sale === null ? $job->invoice : $job->credit->previewBody($job->invoice, $sale);
        $report = $this->request('POST', '/invoices/validate', $input)->data;
        ensure(($report['object'] ?? null) === 'invoice_validation' && ($report['livemode'] ?? null) === $this->scope->live
            && ($report['valid'] ?? null) === true && ($report['errors'] ?? null) === [], 'validation_failed');
        $preview = $this->request('POST', '/invoices/preview', $input)->data;
        if ($sale !== null) {
            $job->credit->checkBreakdown($sale, $preview);
        }
        return $job->review($preview, null, true);
    }

    private static function versioned(Response $response, ?string $expectedId = null): array
    {
        $document = $response->data;
        $id = self::id($document['id'] ?? null);
        ensure($expectedId === null || $id === $expectedId, 'wrong_invoice');
        ensure(is_int($document['version'] ?? null) && $document['version'] > 0
            && $response->etag === '"' . $document['version'] . '"', 'invalid_version');
        return $document;
    }

    public function fetch(string $id): array
    {
        return self::versioned($this->request('GET', '/invoices/' . self::id($id)), $id);
    }

    /** Read the same numbered revision that the dispatcher approved, even after a later export. */
    public function checkTransmission(InvoicePlan $job, array $row, array $doc): array
    {
        $job->review($doc, $row['review_hash']);
        ensure(($doc['id'] ?? null) === $row['invoice_id'] && ($doc['number'] ?? null) === $job->number
            && ($doc['revision'] ?? null) === 1 && $doc['version'] > (int)$row['sealed_version']
            && is_string($row['sealed_sha256'] ?? null)
            && ($doc['artifacts']['canonical']['sha256'] ?? null) === $row['sealed_sha256']
            && is_array($doc['sdi'] ?? null), 'unresolved_send');
        $sdi = $doc['sdi'];
        $sdiId = $sdi['sdi_id'] ?? null;
        ensure($row['sdi_id'] === null || $row['sdi_id'] === $sdiId, 'sdi_id_changed');
        ensure($sdiId === null || (is_string($sdiId) && preg_match('/^[1-9][0-9]{0,17}$/D', $sdiId)), 'invalid_sdi_id');
        return $sdi;
    }

    /** Evidence reads go through transmission history. They never perform a manual XML export. */
    public function history(string $id): array
    {
        $page = $this->request('GET', '/invoices/' . self::id($id) . '/transmissions')->data;
        ensure(($page['object'] ?? null) === 'list' && ($page['has_more'] ?? null) === false
            && array_key_exists('next_cursor', $page) && $page['next_cursor'] === null
            && is_array($page['data'] ?? null) && array_is_list($page['data']) && count($page['data']) === 1,
            'ambiguous_attempt');
        return $page['data'][0];
    }

    public function link(string $id, string $kind): array
    {
        ensure(in_array($kind, ['invoice', 'receipt'], true), 'wrong_artifact');
        return $this->request('GET', '/invoices/' . self::id($id) . '/transmissions/1/files/' . $kind)->data;
    }

    public function create(InvoicePlan $job): array
    {
        if ($job->credit) {
            return self::versioned($this->request('POST', '/invoices/' . $job->credit->id . '/credit_note',
                $job->credit->actionBody($job->invoice), '"' . $job->credit->version . '"', 201));
        }
        return self::versioned($this->request('POST', '/invoices', $job->invoice, null, 201));
    }

    /** Preserve every input. An unchanged reference triggers server-side rederivation under If-Match. */
    public function rederive(array $row, InvoicePlan $job): array
    {
        $response = $this->request('PATCH', '/invoices/' . self::id($row['invoice_id']),
            ['client_reference_id' => $job->reference, 'expected_total' => $job->invoice['expected_total']],
            '"' . $row['draft_version'] . '"');
        return self::versioned($response, $row['invoice_id']);
    }

    public function finalize(array $row, InvoicePlan $job): array
    {
        $response = $this->request('POST', '/invoices/' . self::id($row['invoice_id']) . '/finalize',
            $job->checks($row['review_hash']), '"' . $row['draft_version'] . '"');
        return self::versioned($response, $row['invoice_id']);
    }

    public function send(array $row, InvoicePlan $job): void
    {
        $result = $this->request('POST', '/invoices/' . self::id($row['invoice_id']) . '/send',
            $job->checks($row['review_hash']), '"' . $row['sealed_version'] . '"')->data;
        ensure(($result['object'] ?? null) === 'invoice_send' && ($result['invoice'] ?? null) === $row['invoice_id']
            && ($result['livemode'] ?? null) === $this->scope->live && ($result['status'] ?? null) === 'submitting'
            && ($result['transmission']['number'] ?? null) === 1 && ($result['transmission']['state'] ?? null) === 'queued', 'unknown_send_result');
    }
}
