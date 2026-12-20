<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

use Closure;
use PDO;
use PDOException;
use PDOStatement;
use Throwable;

require_once __DIR__ . '/InvoicePlan.php';
require_once __DIR__ . '/DispatchLedger.php';

/**
 * Optional one-way handover in a shared source database. Every writer must participate.
 * Administrative decisions and source releases require an independent, single-use evidence ID.
 * No method connects to a provider. Money, routing and approval records stay in the application.
 */
final class CutoverGate
{
    private readonly string $issuer;
    private readonly string $binding;

    public function __construct(
        private readonly Scope $scope,
        private readonly PDO $db,
        /** Verify already recorded decisions against the exact scope, action and facts. Omit on readers. */
        private readonly ?Closure $authorize = null,
    ) {
        // The same taxpayer cannot gain another route by changing API credentials, account or profile.
        $this->issuer = self::key(['IT', $scope->vat, $scope->mode]);
        $this->binding = self::binding($scope);
        $this->connection();
    }

    private function connection(): void
    {
        // Same driver, autocommit and dedicated-connection requirements as the dispatch outbox.
        DispatchLedger::checkConnection($this->db);
    }

    private static function key(array $fields): string
    {
        return hash('sha256', json_encode($fields, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
    }

    private static function binding(Scope $scope): string
    {
        return self::key([$scope->account, $scope->company, $scope->mode, $scope->vat, $scope->taxCode]);
    }

    private function source(string $reference): string
    {
        ensure(strlen($reference) <= 128 && preg_match('/^[a-z][a-z0-9_]{0,62}:[a-zA-Z0-9][a-zA-Z0-9_-]*$/D', $reference),
            'invalid_reference');
        return self::key([$this->issuer, $reference]);
    }

    private function query(string $sql, array $params): PDOStatement
    {
        $statement = $this->db->prepare($sql);
        $statement->execute($params);
        return $statement;
    }

    /** Serialize the admission of each intent with freeze and transfer. No callback runs under lock. */
    private function change(string $action, array $facts, string $evidence, array $from, Closure $change): void
    {
        ensure($this->authorize !== null && preg_match('/^[0-9a-f]{64}$/D', $evidence)
            && ($this->authorize)($this->scope, $action, $facts, $evidence) === true, 'route_unauthorized');
        $this->connection();
        $this->db->beginTransaction();
        try {
            if ($action === 'install') {
                $this->query('INSERT INTO openfatture_route (issuer_key, binding_key, phase, version) VALUES (?, ?, ?, 1)',
                    [$this->issuer, $this->binding, $facts['initial_phase']]);
                $version = 1;
            } else {
                // A locking write works on both InnoDB and SQLite. No pre-lock snapshot reads.
                $lock = $this->query('UPDATE openfatture_route SET version = version + 1 WHERE issuer_key = ? AND binding_key = ?',
                    [$this->issuer, $this->binding]);
                ensure($lock->rowCount() === 1, 'route_missing');
                $route = $this->query('SELECT phase, version FROM openfatture_route WHERE issuer_key = ?', [$this->issuer])->fetch(PDO::FETCH_ASSOC);
                ensure(in_array($route['phase'], $from, true), 'wrong_route_phase');
                $version = (int)$route['version'];
            }
            $change();
            $this->query('INSERT INTO openfatture_route_event (evidence, issuer_key, version, operation, facts_digest, recorded_at)
                VALUES (?, ?, ?, ?, ?, ?)', [$evidence, $this->issuer, $version, $action, self::key($facts), gmdate('c')]);
            $this->db->commit();
        } catch (Throwable $e) {
            if ($this->db->inTransaction()) {
                $this->db->rollBack();
            }
            if ($e instanceof PDOException && (string)$e->getCode() === '23000') {
                throw new Hold('duplicate_route_claim');
            }
            throw $e;
        }
    }

    /** Default to no writer. A supervised drain of an existing provider must be requested explicitly. */
    public function install(string $evidence, bool $drainLegacy = false): void
    {
        $this->change('install', ['initial_phase' => $drainLegacy ? 'legacy' : 'frozen'], $evidence, [], static function () {});
    }

    /** Permanently exclude a source already processed or reserved elsewhere, including previous years. */
    public function exclude(string $reference, string $evidence): void
    {
        $source = $this->source($reference);
        $this->change('exclude', ['reference' => $reference], $evidence, ['legacy', 'frozen'], function () use ($source) {
            $this->query("INSERT INTO openfatture_route_source (source_key, issuer_key, provider) VALUES (?, ?, 'legacy')",
                [$source, $this->issuer]);
        });
    }

    /** Each legacy step needs its own durable intent before doing anything, including manual sends. */
    public function beginLegacy(string $reference, string $operation, string $evidence): void
    {
        ensure(in_array($operation, ['allocate', 'prepare', 'send'], true), 'unknown_legacy_step');
        $source = $this->source($reference);
        $this->change('begin_legacy', compact('reference', 'operation'), $evidence, ['legacy'], function () use ($source, $operation) {
            $owner = $this->query('SELECT provider FROM openfatture_route_source WHERE source_key = ?', [$source])->fetchColumn();
            ensure($owner === false || $owner === 'draining', 'source_claimed');
            if ($owner === false) {
                $this->query("INSERT INTO openfatture_route_source (source_key, issuer_key, provider) VALUES (?, ?, 'draining')",
                    [$source, $this->issuer]);
            }
            $last = $this->query('SELECT operation, resolved FROM openfatture_legacy_intent WHERE source_key = ?', [$source])
                ->fetchAll(PDO::FETCH_KEY_PAIR);
            $order = ['allocate' => 1, 'prepare' => 2, 'send' => 3];
            foreach ($last as $step => $resolved) {
                ensure((int)$resolved === 1 && $order[$step] < $order[$operation], 'legacy_step_held');
            }
            $this->query('INSERT INTO openfatture_legacy_intent (source_key, issuer_key, operation, resolved) VALUES (?, ?, ?, 0)',
                [$source, $this->issuer, $operation]);
        });
    }

    /** Requires independently verified completion. A lost response or provider acknowledgment is insufficient. */
    public function closeLegacy(string $reference, string $operation, string $evidence): void
    {
        ensure(in_array($operation, ['allocate', 'prepare', 'send'], true), 'unknown_legacy_step');
        $source = $this->source($reference);
        $this->change('close_legacy', compact('reference', 'operation'), $evidence, ['legacy', 'frozen'], function () use ($source, $operation) {
            $closed = $this->query('UPDATE openfatture_legacy_intent SET resolved = 1 WHERE source_key = ? AND operation = ? AND resolved = 0',
                [$source, $operation]);
            ensure($closed->rowCount() === 1, 'legacy_step_missing');
        });
    }

    private function phase(string $phase): void
    {
        $this->query('UPDATE openfatture_route SET phase = ? WHERE issuer_key = ?', [$phase, $this->issuer]);
    }

    public function freeze(string $evidence): void
    {
        $this->change('freeze', [], $evidence, ['legacy'], fn() => $this->phase('frozen'));
    }

    /** One immutable floor per annual, unpadded suffix register. No silent year rollover. */
    public function opening(string $series, int $year, int $first, string $notBefore, string $evidence): void
    {
        ensure($series !== 'FV' && preg_match('/^[A-Z0-9][A-Z0-9_-]{0,9}$/D', $series)
            && $first >= 1 && $first <= 999999999 && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $notBefore, $parts)
            && $year === (int)$parts[1] && checkdate((int)$parts[2], (int)$parts[3], $year), 'invalid_opening');
        $this->change('opening', compact('series', 'year', 'first', 'notBefore'), $evidence, ['frozen', 'paused'],
            function () use ($year, $series, $first, $notBefore) {
                $this->query('INSERT INTO openfatture_opening (register_key, first_number, not_before) VALUES (?, ?, ?)',
                    [self::key([$this->issuer, $year, $series]), $first, $notBefore]);
            });
    }

    /** Compare the independently approved full exclusion set under the same lock as the handover. */
    public function transfer(array $references, string $evidence): void
    {
        ensure(array_is_list($references), 'invalid_inventory');
        $keys = array_map(fn(string $reference) => $this->source($reference), $references);
        sort($keys, SORT_STRING);
        $facts = ['count' => count($keys), 'inventory_digest' => self::key($keys)];
        $this->change('transfer', $facts, $evidence, ['frozen'], function () use ($keys) {
            $pending = $this->query('SELECT 1 FROM openfatture_legacy_intent WHERE issuer_key = ? AND resolved = 0 LIMIT 1',
                [$this->issuer])->fetchColumn();
            ensure($pending === false, 'legacy_in_flight');
            $old = $this->query('SELECT source_key FROM openfatture_route_source WHERE issuer_key = ? ORDER BY source_key',
                [$this->issuer])->fetchAll(PDO::FETCH_COLUMN);
            ensure($old === $keys, 'legacy_inventory_mismatch');
            $this->phase('direct');
        });
    }

    public function pause(string $evidence): void
    {
        $this->change('pause', [], $evidence, ['direct'], fn() => $this->phase('paused'));
    }

    public function resume(string $evidence): void
    {
        $this->change('resume', [], $evidence, ['paused'], fn() => $this->phase('direct'));
    }

    /** Reserve the approved source and forecast together. This does not assign a fiscal number. */
    public function release(InvoicePlan $job, string $evidence): void
    {
        ensure($this->binding === self::binding($job->scope), 'wrong_route_binding');
        $series = $job->invoice['series'];
        $year = (int)substr($job->date, 0, 4);
        $sequence = (int)$job->number;
        ensure($job->number === $sequence . '/' . $series, 'unsupported_register');
        $facts = ['reference' => $job->reference, 'number' => $job->number, 'date' => $job->date, 'digest' => $job->digest];
        $this->change('release', $facts, $evidence, ['direct'], function () use ($job, $series, $year, $sequence, $facts) {
            $floor = $this->query('SELECT first_number, not_before FROM openfatture_opening WHERE register_key = ?',
                [self::key([$this->issuer, $year, $series])])->fetch(PDO::FETCH_ASSOC);
            ensure($floor && $floor['not_before'] <= $job->date && (int)$floor['first_number'] <= $sequence, 'outside_opening');
            $this->query("INSERT INTO openfatture_route_source (source_key, issuer_key, provider, job_digest, number_key, permission)
                VALUES (?, ?, 'direct', ?, ?, ?)", [$this->source($job->reference), $this->issuer, $job->digest,
                    self::key([$this->issuer, $year, $job->number]), self::key($facts)]);
        });
    }

    /** Reader callback for BillingBridge. Use the authoritative database, without a cache or replica. */
    public function owns(Scope $scope, string $reference, string $number, string $date, string $digest): bool
    {
        $this->connection();
        if ($this->binding !== self::binding($scope)) {
            return false;
        }
        $permission = $this->query("SELECT s.permission FROM openfatture_route_source s
            JOIN openfatture_route r ON r.issuer_key = s.issuer_key
            WHERE s.source_key = ? AND s.issuer_key = ? AND s.provider = 'direct'
            AND r.phase = 'direct' AND r.binding_key = ? AND s.job_digest = ?",
            [$this->source($reference), $this->issuer, $this->binding, $digest])->fetchColumn();
        return is_string($permission) && hash_equals($permission, self::key(compact('reference', 'number', 'date', 'digest')));
    }
}
