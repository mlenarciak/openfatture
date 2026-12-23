<?php
declare(strict_types=1);

namespace OpenFatture\Billing;

use PDO;
use PDOException;

require_once __DIR__ . '/Transport.php';

/**
 * One durable row per immutable source. Never erase a row to retry. The ledger contains no
 * buyer payloads or credentials. It must commit each change before the following HTTP write.
 */
final class DispatchLedger
{
    public function __construct(private readonly PDO $pdo)
    {
        $this->checkCommit();
    }

    public static function checkConnection(PDO $pdo): void
    {
        ensure($pdo->getAttribute(PDO::ATTR_ERRMODE) === PDO::ERRMODE_EXCEPTION, 'pdo_exceptions_required');
        ensure(in_array($pdo->getAttribute(PDO::ATTR_DRIVER_NAME), ['mysql', 'sqlite'], true), 'unsupported_database');
        ensure(!$pdo->inTransaction(), 'dedicated_connection_required');
        if ($pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql') {
            ensure((int)$pdo->query('SELECT @@autocommit')->fetchColumn() === 1, 'autocommit_required');
        }
    }

    private function checkCommit(): void
    {
        self::checkConnection($this->pdo);
    }

    /** Read before any expensive preflight. The unique indexes also protect the later insertion. */
    public function find(string $key, string $digest, string $numberKey): ?array
    {
        $this->checkCommit();
        $s = $this->pdo->prepare('SELECT * FROM openfatture_dispatch WHERE source_key = ? OR number_key = ?');
        $s->execute([$key, $numberKey]);
        $row = $s->fetch(PDO::FETCH_ASSOC);
        if ($row === false) {
            return null;
        }
        ensure(hash_equals($row['source_key'], $key), 'duplicate_number');
        ensure(hash_equals($row['job_digest'], $digest), 'source_changed');
        ensure(hash_equals($row['number_key'], $numberKey), 'number_changed');
        return $row;
    }

    public function load(string $key, string $digest): array
    {
        $this->checkCommit();
        $s = $this->pdo->prepare('SELECT * FROM openfatture_dispatch WHERE source_key = ?');
        $s->execute([$key]);
        $row = $s->fetch(PDO::FETCH_ASSOC);
        ensure(is_array($row), 'unclaimed_source');
        ensure(hash_equals($row['job_digest'], $digest), 'source_changed');
        return $row;
    }

    public function claim(string $key, string $numberKey, string $digest): array
    {
        $this->checkCommit();
        $s = $this->pdo->prepare('INSERT INTO openfatture_dispatch
            (source_key, number_key, job_digest, phase, version, changed_at) VALUES (?, ?, ?, ?, 1, ?)');
        try {
            $s->execute([$key, $numberKey, $digest, 'new', gmdate('c')]);
        } catch (PDOException $e) {
            if ((string)$e->getCode() !== '23000') {
                throw $e;
            }
        }
        $row = $this->find($key, $digest, $numberKey);
        ensure($row !== null, 'unclaimed_source');
        return $row;
    }

    /** Compare and swap. A competing worker must read again before taking any action. */
    public function transition(array $before, string $phase, array $fields = []): array
    {
        $this->checkCommit();
        $set = ['phase = ?', 'version = version + 1', 'changed_at = ?'];
        $values = [$phase, gmdate('c')];
        foreach ($fields as $key => $value) {
            ensure(in_array($key, ['review_hash', 'invoice_id', 'approval_digest', 'renewal_digest', 'draft_version', 'sealed_version', 'sealed_sha256', 'last_status', 'sdi_id'], true), 'invalid_ledger_field');
            $set[] = $key . ' = ?';
            $values[] = $value;
        }
        $sql = 'UPDATE openfatture_dispatch SET ' . implode(', ', $set) . ' WHERE source_key = ? AND version = ? AND phase = ?';
        $s = $this->pdo->prepare($sql);
        $s->execute([...$values, $before['source_key'], $before['version'], $before['phase']]);
        ensure($s->rowCount() === 1, 'concurrent_worker');
        $row = $this->load($before['source_key'], $before['job_digest']);
        ensure((int)$row['version'] === (int)$before['version'] + 1, 'concurrent_worker');
        return $row;
    }
}
