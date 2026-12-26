<?php
declare(strict_types=1);

require is_file('/first-sale.php.txt') ? '/first-sale.php.txt' : __DIR__ . '/../../../apps/docs/public/examples/first-sale.php.txt';
function readReply(): array {
    $line = fgets(STDIN);
    if ($line === false) throw new RuntimeException('Unexpected end of fixture');
    return json_decode($line, true, 64, JSON_THROW_ON_ERROR);
}
$fixture = readReply();
$call = static function(string $url, array $context) use ($fixture): array {
    $http = $context['http'];
    checkResult(str_starts_with($url, 'https://api.openfatture.com/v1/'), 'API origin');
    checkResult($context['ssl']['verify_peer'] && $context['ssl']['verify_peer_name'] && !$context['ssl']['allow_self_signed'], 'TLS');
    checkResult(!$http['follow_location'] && !$http['max_redirects'] && $http['timeout'] <= 20, 'HTTP policy');
    $headers = [];
    foreach ($http['header'] as $line) {
        [$name, $value] = explode(': ', $line, 2);
        $headers[strtolower($name)] = $value;
    }
    checkResult($headers['authorization'] === 'Bearer ' . $fixture['key'], 'Authorization');
    unset($headers['authorization']);
    echo json_encode(['path' => substr($url, strlen('https://api.openfatture.com')), 'headers' => $headers,
        'method' => $http['method'], 'data' => $http['content'] ?? null], JSON_THROW_ON_ERROR), PHP_EOL;
    $reply = readReply();
    if (isset($reply['error'])) throw new CheckFailed($reply['error']);
    return $reply['data'];
};
$fail = static function (callable $run, string $contains): void {
    try { $run(); }
    catch (CheckFailed $e) {
        if (str_contains($e->getMessage(), $contains)) return;
        throw $e;
    }
    throw new RuntimeException('An unsafe fixture unexpectedly succeeded');
};
$run = static fn(string $reference, string $outcome = 'RC') => firstSale($fixture['key'], $fixture['company'], $reference, $call, $outcome);
$fail(fn() => firstSale('of_live_' . str_repeat('a', 38), $fixture['company'], 'demo-test-one', $call), 'OPENFATTURE_API_KEY');
$fail(fn() => $run('demo-bad;ref'), 'OF_REFERENCE');
$fail(fn() => $run('demo-test-one', 'other'), 'OF_OUTCOME');
$fail(fn() => $run('demo-test-one'), 'lost response');
$first = $run('demo-test-one');
checkResult($first['status'] === 'delivered' && $first['number'] === '1' && $first === $run('demo-test-one'), 'Replay');
$fail(fn() => $run('demo-test-one', 'NS'), 'HTTP 422');
checkResult($run('demo-test-two', 'MC')['status'] === 'not_delivered', 'MC');
checkResult($run('demo-test-three', 'NS')['status'] === 'rejected', 'NS');
echo json_encode(['complete' => true, 'version' => PHP_VERSION]), PHP_EOL;
