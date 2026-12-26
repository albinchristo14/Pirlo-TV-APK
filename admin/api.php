<?php
declare(strict_types=1);

require __DIR__ . '/lib.php';
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
if (!in_array($_SERVER['REQUEST_METHOD'], ['GET', 'HEAD'], true)) {
    header('Allow: GET, HEAD');
    http_response_code(405);
    exit;
}
try {
    $config = settings();
    $matches = activeFeaturedMatches($config);
    $config['featured_matches'] = array_map(
        static fn(array $match): array => ['id' => $match['id'], 'until' => $match['until']], $matches);
    $config['featured_match_id'] = $matches[0]['id'] ?? '';
    $config['featured_until'] = $matches[0]['until'] ?? '';
    unset($config['featured_title']);
    echo json_encode($config, JSON_THROW_ON_ERROR);
} catch (Throwable $error) {
    http_response_code(503);
    echo '{"error":"Configuration unavailable"}';
}
