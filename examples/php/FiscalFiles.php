<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

use Closure;
use PDO;
use Throwable;

require_once __DIR__ . '/Client.php';
require_once __DIR__ . '/DispatchLedger.php';

/**
 * Read a reconciled direct transmission. Give the custodian the two exact objects or neither.
 * Keep account permissions, URL retrieval and the durable destination separate.
 */
final class FiscalFiles
{
    private readonly Client $api;
    private readonly DispatchLedger $ledger;

    public function __construct(
        private readonly Scope $scope,
        Transport $transport,
        PDO $database,
        /** Exact, independently approved DNS name for the fiscal archive. No wildcards or ports. */
        private readonly string $storageHost,
        /** Local test doubles. Omit in a worker. */
        private readonly ?Closure $download = null,
        private readonly ?Closure $clock = null,
    ) {
        ensure($scope->live, 'direct_only');
        ensure(filter_var($storageHost, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) !== false
            && preg_match('/^[a-z0-9.-]+\.[a-z]{2,}$/D', $storageHost), 'untrusted_storage');
        $this->api = new Client($scope, $transport);
        $this->ledger = new DispatchLedger($database);
    }

    /** The callback must store both objects durably, idempotently and return true only on success. */
    public function retain(array $input, Closure $store): array
    {
        $job = new InvoicePlan($this->scope, $input);
        $row = $this->ledger->load($job->sourceKey, $job->digest);
        $type = match ([$row['phase'], $row['last_status']]) {
            ['delivered', 'delivered'] => 'RC',
            ['missed_delivery', 'not_delivered'] => 'MC',
            ['review', 'rejected'] => 'NS',
            default => throw new Hold('not_reconciled'),
        };
        $this->api->confirm('invoices:read', readOnly: true);
        $proof = $this->check($job, $row, $type);
        $id = $row['invoice_id'];
        $invoice = $this->object($id, 'invoice', $proof['invoice_file'], $type === 'NS' ? 'rejected' : 'fiscal_original',
            $proof['invoice_sha256'], $proof['invoice_bytes']);
        $receipt = $this->object($id, 'receipt', $proof['receipt_file'], 'receipt');
        // If a correction, extra attempt or alarm arrived during download, leave all bytes with the API.
        $this->api->confirm('invoices:read', readOnly: true);
        ensure($row === $this->ledger->load($job->sourceKey, $job->digest)
            && $proof === $this->check($job, $row, $type), 'evidence_changed');
        $manifest = $proof + ['receipt_sha256' => hash('sha256', $receipt), 'receipt_bytes' => strlen($receipt)];
        ensure($manifest['receipt_sha256'] !== $manifest['invoice_sha256'], 'wrong_artifact');
        ensure($store($manifest, $invoice, $receipt) === true, 'custody_unconfirmed');
        return $manifest;
    }

    private function check(InvoicePlan $job, array $row, string $type): array
    {
        $id = $row['invoice_id'];
        ensure($this->api->lookup($job->reference) === $id && is_string($id), 'unresolved_reference');
        $doc = $this->api->fetch($id);
        $sdi = $this->api->checkTransmission($job, $row, $doc);
        $issued = $type !== 'NS';
        $name = $sdi['file_name'] ?? null;
        ensure(($doc['status'] ?? null) === $row['last_status']
            && ($doc['fiscal_issuance'] ?? null) === ($issued ? 'issued' : 'not_issued')
            && ($sdi['adapter'] ?? null) === 'sdi-direct' && ($sdi['attempts'] ?? null) === 1
            && ($sdi['best_attempt'] ?? null) === 1 && ($sdi['operator_alarm'] ?? null) === false
            && array_key_exists('phase', $sdi) && $sdi['phase'] === null && $row['sdi_id'] !== null
            && is_string($name) && preg_match('/^IT[0-9]{11}_[A-Z0-9]{5}\.xml$/D', $name), 'not_reconciled');
        $attempt = $this->api->history($id);
        $prepared = $attempt['prepared'] ?? [];
        $notices = $attempt['notifications'] ?? [];
        ensure(($attempt['object'] ?? null) === 'transmission' && ($attempt['invoice'] ?? null) === $id
            && ($attempt['livemode'] ?? null) === true && ($attempt['number'] ?? null) === 1
            && ($attempt['adapter'] ?? null) === 'sdi-direct' && ($attempt['state'] ?? null) === $row['last_status']
            && ($attempt['operator_alarm'] ?? null) === false && ($attempt['hash_mismatch'] ?? null) === false
            && ($attempt['sdi_id'] ?? null) === $row['sdi_id'] && ($attempt['file_name'] ?? null) === $name
            && is_int($prepared['bytes'] ?? null) && $prepared['bytes'] > 0 && $prepared['bytes'] <= 5_000_000
            && is_string($prepared['sha256'] ?? null) && preg_match('/^[a-f0-9]{64}$/D', $prepared['sha256'])
            && is_array($notices) && array_is_list($notices) && count($notices) === 1
            && ($notices[0]['type'] ?? null) === $type && is_string($notices[0]['file_name'] ?? null)
            && preg_match('/^' . substr($name, 0, -4) . '_' . $type . '_[0-9]{3}\.xml$/D', $notices[0]['file_name']),
            'attempt_mismatch');
        return [
            'company' => $this->scope->company, 'account' => $this->scope->account, 'livemode' => true,
            'source_key' => $job->sourceKey, 'invoice_id' => $id, 'number' => $job->number, 'date' => $job->date,
            'sdi_id' => $row['sdi_id'], 'receipt' => $type, 'issued' => $issued, 'attempt' => 1,
            'invoice_file' => $name, 'invoice_bytes' => $prepared['bytes'], 'invoice_sha256' => $prepared['sha256'],
            'receipt_file' => $notices[0]['file_name'],
        ];
    }

    private function object(string $id, string $kind, string $name, string $artifact, ?string $hash = null, ?int $bytes = null): string
    {
        $link = $this->api->link($id, $kind);
        $sha = $link['sha256'] ?? null;
        ensure(($link['object'] ?? null) === 'artifact_link' && ($link['artifact'] ?? null) === $artifact
            && ($link['file_name'] ?? null) === $name && is_string($sha) && preg_match('/^[a-f0-9]{64}$/D', $sha)
            && ($hash === null || hash_equals($hash, $sha)), 'wrong_artifact');
        $now = $this->clock ? ($this->clock)() : time();
        $expiry = $link['expires_at'] ?? null;
        ensure(is_string($expiry) && preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/D', $expiry)
            && strtotime($expiry) > $now && strtotime($expiry) <= $now + 330, 'expired_link');
        $url = $link['url'] ?? null;
        $folder = match ($artifact) { 'fiscal_original' => 'issued', 'receipt' => 'receipts', 'rejected' => 'rejected' };
        $prefix = 'https://' . $this->storageHost . '/sdi/' . $folder . '/' . $this->scope->company . '/' . $sha . '.xml?';
        ensure(is_string($url) && str_starts_with($url, $prefix) && strlen($url) > strlen($prefix)
            && strlen($url) <= 16384 && !preg_match('/[\x00-\x20\x7f-\xff#\\\\]/', $url), 'untrusted_storage');
        $limit = $bytes ?? 4_000_000;
        try {
            $body = $this->download ? ($this->download)($url, $limit) : self::get($url, $limit);
        } catch (Throwable) {
            throw new Hold('retrieval_failed');
        }
        ensure(is_string($body) && strlen($body) > 0 && strlen($body) <= $limit
            && ($bytes === null || strlen($body) === $bytes) && hash_equals($sha, hash('sha256', $body)), 'artifact_integrity');
        return $body;
    }

    /** Clean cURL handle, no API credentials, cookies, redirect following or request logging. */
    private static function get(#[\SensitiveParameter] string $url, int $limit): string
    {
        $curl = curl_init($url);
        $body = '';
        ensure($curl !== false && curl_setopt_array($curl, [
            CURLOPT_FOLLOWLOCATION => false, CURLOPT_MAXREDIRS => 0, CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_TIMEOUT => 35,
            CURLOPT_SSL_VERIFYPEER => true, CURLOPT_SSL_VERIFYHOST => 2, CURLOPT_PROXY => '',
            (defined('CURLOPT_PROTOCOLS_STR') ? CURLOPT_PROTOCOLS_STR : CURLOPT_PROTOCOLS) =>
                defined('CURLOPT_PROTOCOLS_STR') ? 'HTTPS' : CURLPROTO_HTTPS,
            CURLOPT_WRITEFUNCTION => static function ($handle, string $part) use (&$body, $limit): int {
                if (strlen($body) + strlen($part) > $limit) {
                    return 0;
                }
                $body .= $part;
                return strlen($part);
            },
        ]) && curl_exec($curl) === true && curl_getinfo($curl, CURLINFO_RESPONSE_CODE) === 200, 'retrieval_failed');
        return $body;
    }
}
