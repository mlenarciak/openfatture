<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

use RuntimeException;
use Throwable;

/** Safe to report to operations. Never add keys, customer data or response bodies to the message. */
final class Hold extends RuntimeException {}

function ensure(bool $condition, string $reason): void
{
    if (!$condition) {
        throw new Hold($reason);
    }
}

final class Scope
{
    public readonly bool $live;

    public function __construct(
        public readonly string $account,
        public readonly string $company,
        public readonly string $mode,
        public readonly string $vat,
        public readonly string $taxCode,
        bool $allowLive = false,
    ) {
        ensure((bool)preg_match('/^acct_[0-9A-HJKMNP-TV-Z]{26}$/D', $account), 'invalid_account');
        ensure((bool)preg_match('/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/D', $company), 'invalid_company');
        ensure(in_array($mode, ['test', 'live'], true), 'invalid_mode');
        ensure((bool)preg_match('/^\d{11}$/D', $vat) && (bool)preg_match('/^\d{11}$/D', $taxCode), 'invalid_identity');
        $this->live = $mode === 'live';
        ensure(!$this->live || $allowLive, 'live_disabled');
    }
}

final class Response
{
    public function __construct(public readonly int $status, public readonly array $data, public readonly ?string $etag = null) {}
    public function __debugInfo(): array { return ['status' => $this->status]; }
}

interface Transport
{
    /** No transport-level retries. All successful responses have already passed the API version check. */
    public function request(Scope $scope, string $method, string $path, ?array $payload, ?string $ifMatch): Response;
}

/** Server-side only. No custom API origin and no access to the previous provider. */
final class HostedTransport implements Transport
{
    private const API = 'https://api.openfatture.com/v1';
    public const VERSION = '2026-12-01';

    public function __construct(#[\SensitiveParameter] private readonly string $secret) {}
    public function __debugInfo(): array { return []; }
    public function __serialize(): array { throw new Hold('no_credential_storage'); }

    public function request(Scope $scope, string $method, string $path, ?array $payload, ?string $ifMatch): Response
    {
        ensure((bool)preg_match('/^of_' . $scope->mode . '_[0-9A-Za-z]{38}$/D', $this->secret), 'wrong_credential_mode');
        $renew = $method === 'PATCH' && $ifMatch !== null && preg_match('~^/invoices/inv_[0-9A-HJKMNP-TV-Z]{26}$~D', $path)
            && $payload !== null && array_keys($payload) === ['client_reference_id', 'expected_total'];
        ensure(($renew || in_array($method, ['GET', 'POST'], true)) && str_starts_with($path, '/')
            && !preg_match('/[\x00-\x20#\\\\]/', $path), 'invalid_request');
        ensure($ifMatch === null || (bool)preg_match('/^"[1-9][0-9]*"$/D', $ifMatch), 'invalid_version');
        $headers = [
            'Authorization: Bearer ' . $this->secret,
            'Accept: application/json',
            'OpenFatture-Version: ' . self::VERSION,
            'OpenFatture-Company: ' . $scope->company,
            'OpenFatture-Mode: ' . $scope->mode,
        ];
        if ($ifMatch !== null) {
            $headers[] = 'If-Match: ' . $ifMatch;
        }
        $curl = curl_init(self::API . $path);
        ensure($curl !== false, 'transport_unavailable');
        $body = '';
        $received = [];
        try {
            if ($payload !== null) {
                $headers[] = 'Content-Type: application/json';
                $json = json_encode($payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
                ensure(curl_setopt($curl, CURLOPT_POSTFIELDS, $json), 'request_setup');
            }
            ensure(curl_setopt_array($curl, [
                CURLOPT_HTTPHEADER => $headers,
                CURLOPT_CUSTOMREQUEST => $method,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_MAXREDIRS => 0,
                CURLOPT_CONNECTTIMEOUT => 5,
                CURLOPT_TIMEOUT => 35,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
                (defined('CURLOPT_PROTOCOLS_STR') ? CURLOPT_PROTOCOLS_STR : CURLOPT_PROTOCOLS) =>
                    defined('CURLOPT_PROTOCOLS_STR') ? 'HTTPS' : CURLPROTO_HTTPS,
                CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$received): int {
                    if (str_starts_with($line, 'HTTP/')) {
                        $received = [];
                    } elseif (str_contains($line, ':')) {
                        [$name, $value] = explode(':', $line, 2);
                        $received[strtolower(trim($name))] = trim($value);
                    }
                    return strlen($line);
                },
                CURLOPT_WRITEFUNCTION => static function ($handle, string $part) use (&$body): int {
                    if (strlen($body) + strlen($part) > 2 * 1024 * 1024) {
                        return 0;
                    }
                    $body .= $part;
                    return strlen($part);
                },
            ]), 'request_setup');
            ensure(curl_exec($curl) === true, 'unknown_transport_result');
            $status = (int)curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
            ensure($status < 300 || $status >= 400, 'unexpected_redirect');
            ensure(($received['openfatture-version'] ?? null) === self::VERSION, 'wrong_api_version');
            $data = json_decode($body, true, 64, JSON_THROW_ON_ERROR);
            ensure(is_array($data), 'invalid_response');
            return new Response($status, $data, $received['etag'] ?? null);
        } catch (Hold $e) {
            throw $e;
        } catch (Throwable) {
            throw new Hold('unreadable_transport_result');
        }
    }
}
