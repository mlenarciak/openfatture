<?php
declare(strict_types=1);

use OpenFatture\Billing\BillingBridge;
use OpenFatture\Billing\DispatchLedger;
use OpenFatture\Billing\Hold;
use OpenFatture\Billing\InvoicePlan;
use OpenFatture\Billing\Response;
use OpenFatture\Billing\Scope;
use OpenFatture\Billing\Transport;

/** Simulate a process losing either the request or the response. No retry in either case. */
final class RenewalFault implements Transport
{
    public function __construct(private Transport $next, private bool $before) {}
    public function request(Scope $scope, string $method, string $path, ?array $payload, ?string $ifMatch): Response
    {
        if ($method === 'PATCH') {
            if (!$this->before) {
                $this->next->request($scope, $method, $path, $payload, $ifMatch);
            }
            throw new Hold('interrupted_renewal');
        }
        return $this->next->request($scope, $method, $path, $payload, $ifMatch);
    }
}

return static function (string $day) use (
    $scope, $pdo, $owner, $draft, $draftPipe, $issue, $send, $poll, $credit, $creditPipe, $client, &$sent
): void {
    static $saved = [];
    if ($day === '2027-01-10') {
        foreach (['03', '04', '05', '06'] as $series) {
            $input = job($series);
            $input['reference'] = $input['invoice']['client_reference_id'] = 'renew:' . $series;
            $input['invoice']['date'] = $day;
            if ($series === '06') {
                // A separately verified 2026 original with its own first 2027 credit.
                $source = $client->fetch($sent[2]);
                $input['original'] = [
                    'id' => $source['id'], 'version' => $source['version'], 'review_hash' => $source['review_hash'],
                    'number' => $source['number'], 'date' => $source['date'], 'sdi_id' => $source['sdi']['sdi_id'],
                    'vat_number' => $source['customer_details']['vat_number'], 'tax_code' => null,
                ];
                unset($input['invoice']['customer']);
                $input['invoice'] += ['type' => 'credit_note', 'document_type' => 'TD04', 'origin_invoice' => $source['id']];
            }
            $info = ($series === '06' ? $credit : $draft)->draft($input);
            $saved[$series] = [$input, $info, approved($info)];
        }
        $test = new BillingBridge($scope, $draftPipe, $pdo, $owner, static fn() => true);
        holds('draft_changed', fn() => $test->renewDraft($saved['03'][0], 'still-current'));
        // A renewal never tries to resolve an uncertain creation, financial write or operator hold.
        $ledger = new DispatchLedger($pdo);
        foreach (['creating', 'finalizing', 'sending', 'review'] as $i => $phase) {
            $held = job('16');
            $held['reference'] = $held['invoice']['client_reference_id'] = 'closed:' . $phase;
            $held['expected_number'] = (90 + $i) . '/16';
            $plan = new InvoicePlan($scope, $held);
            $row = $ledger->claim($plan->sourceKey, $plan->numberKey, $plan->digest);
            $ledger->transition($row, $phase);
            holds('not_renewable', fn() => $test->renewDraft($held, 'closed'));
        }
        return;
    }

    foreach ($saved as $series => [$input, $info, $stale]) {
        $decision = 'operator-' . $series;
        $permission = static fn(Scope $subject, array $facts): bool =>
            $subject === $scope && $facts['action'] === 'renew_draft' && $facts['operator_ref'] === $decision
            && $facts['source_key'] === $info['source_key'] && $facts['invoice_id'] === $info['invoice_id']
            && $facts['prior_version'] === 1 && $facts['prior_review_hash'] === $stale['expected_review_hash']
            && $facts['expected_number'] === $stale['expected_number'] && $facts['expected_date'] === $stale['expected_date']
            && $facts['expected_total'] === '122.00' && $facts['expected_review_hash'] !== $facts['prior_review_hash'];
        $pipe = $series === '06' ? $creditPipe : $draftPipe;
        $operator = new BillingBridge($scope, $pipe, $pdo, $owner, $permission);
        $path = '/invoices/' . $info['invoice_id'];
        holds('draft_changed', fn() => $poll->poll($input));
        holds('draft_changed', fn() => $issue->finalize($input, $stale));
        holds('renewal_unauthorized', fn() => $draft->renewDraft($input, $decision));

        if ($series === '03') {
            $edited = $input;
            $edited['invoice']['lines'][0]['description'] .= ' changed';
            holds('source_changed', fn() => $operator->renewDraft($edited, $decision));
            holds('renewal_unauthorized', fn() => $operator->renewDraft($input, 'wrong-decision'));
            $denied = new BillingBridge($scope, $pipe, $pdo, static fn() => false, $permission);
            holds('not_single_writer', fn() => $denied->renewDraft($input, $decision));
            foreach ([['revision' => 2], ['number' => '1/03'], ['exported_at' => $day],
                ['artifacts' => ['canonical' => ['sha256' => str_repeat('f', 64)]]], ['sdi' => ['attempts' => 1]]] as $edit) {
                $pipe->alter = static function (string $url, array $response) use ($path, $edit): array {
                    if ($url === $path) {
                        $response['data'] = array_replace($response['data'], $edit);
                    }
                    return $response;
                };
                holds('draft_changed', fn() => $operator->renewDraft($input, $decision));
            }
            $pipe->alter = null;
        }
        if ($series === '03' || $series === '04') {
            $fault = new BillingBridge($scope, new RenewalFault($pipe, $series === '04'), $pdo, $owner, $permission);
            holds('interrupted_renewal', fn() => $fault->renewDraft($input, $decision));
            holds('renewal_pending', fn() => $poll->poll($input));
            holds('renewal_pending', fn() => $draft->draft($input));
            holds('poll_before_finalize', fn() => $issue->finalize($input, $stale));
            holds('poll_before_send', fn() => $send->send($input, $stale));
            if ($series === '04') {
                holds('renewal_unresolved', fn() => $operator->renewDraft($input, $decision));
                continue;
            }
            holds('renewal_changed', fn() => $operator->renewDraft($input, 'changed'));
        }
        if ($series === '05') {
            // A different operator refreshed this exact draft. Only an identical v2 can be adopted.
            $response = $pipe->request($scope, 'PATCH', $path, [
                'client_reference_id' => $input['reference'], 'expected_total' => '122.00',
            ], '"1"');
            check($response->status === 200 && $response->data['version'] === 2);
            $pipe->alter = static function (string $url, array $response) use ($path): array {
                if ($url === $path) {
                    $response['data']['review_hash'] = str_repeat('0', 64);
                }
                return $response;
            };
            holds('review_changed', fn() => $operator->renewDraft($input, $decision));
            $pipe->alter = null;
        }

        if ($series === '06') {
            // Both workers read the stale version, then the second finishes during the first authorization.
            $fresh = null;
            $other = new BillingBridge($scope, $pipe, $pdo, $owner,
                static function (Scope $s, array $facts) use ($permission, $operator, $input, $decision, &$fresh): bool {
                    $fresh = $operator->renewDraft($input, $decision);
                    return $permission($s, $facts);
                });
            holds('concurrent_worker', fn() => $other->renewDraft($input, $decision));
            check(is_array($fresh));
        } else {
            $fresh = $operator->renewDraft($input, $decision);
        }
        check($fresh['invoice_id'] === $info['invoice_id'] && $fresh['phase'] === 'draft');
        check($fresh['checks']['expected_review_hash'] !== $stale['expected_review_hash']);
        check(strlen($fresh['checks']['renewal_digest']) === 64);
        check($poll->poll($input) === $fresh);
        holds('approval_mismatch', fn() => $issue->finalize($input, $stale));
        // Even a prior approval with the same document hash lacks the new local renewal decision.
        $stale['expected_review_hash'] = $fresh['checks']['expected_review_hash'];
        holds('approval_mismatch', fn() => $issue->finalize($input, $stale));
        holds('draft_changed', fn() => $operator->renewDraft($input, $decision));
        if ($series === '05') {
            continue;
        }
        $approval = array_replace(approved($fresh), ['approval_ref' => 'independent-' . $series]);
        check($issue->finalize($input, $approval)['phase'] === 'finalized');
        holds('not_renewable', fn() => $operator->renewDraft($input, $decision));
        check($send->send($input, $approval)['phase'] === 'pending');
        check($poll->poll($input)['phase'] === 'delivered');
        holds('not_renewable', fn() => $operator->renewDraft($input, $decision));
        $sent[] = $fresh['invoice_id'];
    }
};
