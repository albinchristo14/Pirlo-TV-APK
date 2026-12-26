<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/lib.php';

try {
    if ($argc !== 3) throw new InvalidArgumentException('Expected metadata and signed APK paths.');
    $meta = json_decode(file_get_contents($argv[1]), true, 512, JSON_THROW_ON_ERROR);
    $apk = $argv[2];
    $code = $meta['version_code'];
    $name = $meta['version_name'];
    $notes = $meta['notes'];
    $bytes = filesize($apk);
    $checksum = hash_file('sha256', $apk);
    if (($meta['package'] ?? '') !== 'com.pirlotv.app' || !is_int($code) || $code < 1 || $code > 2100000000
            || !is_string($name) || !preg_match('/^[A-Za-z0-9._+-]{1,64}$/D', $name)
            || !is_int($meta['min_sdk']) || !is_int($meta['target_sdk']) || $meta['min_sdk'] > $meta['target_sdk']
            || !is_string($notes) || mb_strlen($notes) > 1000 || !$bytes || !$checksum
            || $bytes !== $meta['bytes'] || !hash_equals($checksum, $meta['sha256'])) {
        throw new InvalidArgumentException('APK metadata or checksum did not match.');
    }
    $directory = privateDir() . '/releases';
    if (!is_dir($directory) && !mkdir($directory, 0750) && !is_dir($directory)) {
        throw new RuntimeException('Could not open the release archive.');
    }
    $lock = fopen($directory . '/register.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('Could not lock release registration.');
    $existing = recordedRelease($code);
    if ($existing && !hash_equals($existing['sha256'], $checksum)) {
        throw new RuntimeException('Version code ' . $code . ' already has a different APK. Build with a new version code.');
    }
    $destination = $directory . '/' . $code . '.apk';
    if (is_file($destination) && !hash_equals(hash_file('sha256', $destination), $checksum)) {
        throw new RuntimeException('The archived APK has a different checksum.');
    }
    if (!is_file($destination)) {
        $staged = tempnam($directory, '.release-');
        try {
            if (!$staged || !copy($apk, $staged) || !chmod($staged, 0640)
                    || !chgrp($staged, 'www') || !rename($staged, $destination)) {
                throw new RuntimeException('Could not archive the APK.');
            }
        } finally {
            if ($staged && is_file($staged)) unlink($staged);
        }
    }
    if (!$existing) {
        db()->prepare('INSERT INTO releases VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$code, $name, $bytes, $checksum, $meta['min_sdk'], $meta['target_sdk'], $notes, time()]);
    }
    echo 'Registered ' . $name . ' (version code ' . $code . ') in Pirlo TV Admin.' . PHP_EOL;
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . PHP_EOL);
    exit(1);
}
