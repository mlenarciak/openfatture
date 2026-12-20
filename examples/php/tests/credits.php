<?php
declare(strict_types=1);

use OpenFatture\Billing\Client;

// Synthetic controls only. Operational approvals are supplied independently of the remote response.
$client = new Client($scope, $readPipe);
$credit = $make($creditPipe = new Pipe('credit'));
foreach ([[0, '13', job('01')], [1, '14', job('02', 'MC00000')], [6, '15', $travel], [3, '16', job('04', 'NS00423')]] as [$index, $series, $source]) {
    $sale = $client->fetch($sent[$index]);
    $reference = 'credits:' . $series;
    $note = [
        'reference' => $reference, 'expected_number' => '1/' . $series,
        'expect' => $source['expect'],
        'original' => [
            'id' => $sale['id'], 'version' => $sale['version'], 'review_hash' => $sale['review_hash'],
            'number' => $sale['number'], 'date' => $sale['date'], 'sdi_id' => $sale['sdi']['sdi_id'],
            'vat_number' => $sale['customer_details']['vat_number'], 'tax_code' => $sale['customer_details']['tax_code'] ?? null,
        ],
        'invoice' => [
            'origin_invoice' => $sale['id'], 'type' => 'credit_note', 'document_type' => 'TD04',
            'lines' => $source['invoice']['lines'], 'date' => $sale['date'], 'series' => $series,
            'expected_total' => $source['invoice']['expected_total'], 'client_reference_id' => $reference,
        ],
    ];
    if ($sale['status'] === 'rejected') {
        holds('original_changed', fn() => $credit->draft($note));
        continue;
    }
    holds('invalid_grants', fn() => $draft->draft($note));
    foreach (['customer', 'operation_regime', 'related_document', 'fatturapa_overrides'] as $field) {
        $invalid = $note;
        $invalid['invoice'][$field] = [];
        holds('invalid_credit', fn() => $credit->draft($invalid));
    }
    foreach (['number' => '888', 'version' => 999, 'review_hash' => str_repeat('0', 64), 'sdi_id' => '999999'] as $field => $value) {
        $invalid = $note;
        $invalid['original'][$field] = $value;
        holds('original_changed', fn() => $credit->draft($invalid));
    }
    $invalid = $note;
    $invalid['original']['vat_number'] = '12345678901';
    holds('original_buyer', fn() => $credit->draft($invalid));
    $invalid = $note;
    $invalid['invoice']['expected_total'] = '1.00';
    holds('whole_credit_only', fn() => $credit->draft($invalid));
    $invalid = $note;
    $invalid['invoice']['lines'][0]['description'] .= ' changed';
    holds('credit_breakdown', fn() => $credit->draft($invalid));

    $creditPipe->lose = '/credit_note';
    holds('reply_lost', fn() => $credit->draft($note));
    $info = $poll->poll($note);
    check($credit->draft($note)['invoice_id'] === $info['invoice_id']);
    $approval = approved($info);
    $issuePipe->alter = static function (string $path, array $response) use ($sale): array {
        if ($path === '/invoices/' . $sale['id']) {
            $response['data']['sdi']['operator_alarm'] = true;
        }
        return $response;
    };
    holds('original_changed', fn() => $issue->finalize($note, $approval));
    $issuePipe->alter = null;
    check($issue->finalize($note, $approval)['phase'] === 'finalized');
    $sendPipe->alter = static function (string $path, array $response) use ($info): array {
        if ($path === '/invoices/' . $info['invoice_id']) {
            $response['data']['related_document']['number'] = 'tampered';
        }
        return $response;
    };
    holds('credit_link', fn() => $send->send($note, $approval));
    $sendPipe->alter = null;
    check($send->send($note, $approval)['phase'] === 'pending');
    check($poll->poll($note)['phase'] === ($index === 1 ? 'missed_delivery' : 'delivered'));
    $result = $client->fetch($info['invoice_id']);
    check($result['origin_invoice'] === $sale['id'] && $result['number'] === $note['expected_number']
        && $result['totals']['revenue_effect'] === '-' . $note['invoice']['expected_total']);
    $sent[] = $result['id'];
}
