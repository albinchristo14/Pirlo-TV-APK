<?php
declare(strict_types=1);

const PROJECT = 'pirlotv-98e94';
const TOPIC = 'pirlo_match_alerts';
const PRIVATE_DIR = '/opt/pirlotv-admin';
const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.pirlotv.app';

function privateDir(): string {
    return getenv('PIRLO_ADMIN_PRIVATE_DIR') ?: PRIVATE_DIR;
}

function db(): PDO {
    static $db;
    if ($db) return $db;
    $db = new PDO('sqlite:' . privateDir() . '/state.sqlite');
    $db->exec('PRAGMA busy_timeout = 4000');
    $db->exec('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, created INTEGER NOT NULL,
        action TEXT NOT NULL, detail TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sends (nonce TEXT PRIMARY KEY, created INTEGER NOT NULL,
        match_title TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, result TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS releases (version_code INTEGER PRIMARY KEY, version_name TEXT NOT NULL,
        bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, min_sdk INTEGER NOT NULL, target_sdk INTEGER NOT NULL,
        notes TEXT NOT NULL, registered INTEGER NOT NULL)');
    return $db;
}

function recordedRelease(int $version): ?array {
    $query = db()->prepare('SELECT * FROM releases WHERE version_code=?');
    $query->execute([$version]);
    return $query->fetch(PDO::FETCH_ASSOC) ?: null;
}

function defaultSettings(): array {
    return ['latest_version_code' => 0, 'minimum_version_code' => 0, 'force_update' => false,
        'update_mode' => 'store', 'release_notes' => '', 'ad_provider' => 'mixed',
        'interstitial_enabled' => true, 'interstitial_interval_sec' => 120,
        'banner_enabled' => true, 'native_enabled' => true, 'native_interval' => 6,
        'hero_portrait_url' => '', 'hero_landscape_url' => '',
        'featured_match_id' => '', 'featured_until' => '', 'featured_title' => '', 'featured_matches' => null];
}

function settings(): array {
    $stored = db()->query('SELECT name, value FROM settings')->fetchAll(PDO::FETCH_KEY_PAIR);
    $result = defaultSettings();
    foreach ($stored as $key => $value) {
        if (array_key_exists($key, $result)) $result[$key] = json_decode($value, true, 512, JSON_THROW_ON_ERROR);
    }
    return $result;
}

function activeFeaturedMatches(array $config): array {
    $matches = $config['featured_matches'] ?? [[
        'id' => $config['featured_match_id'],
        'title' => $config['featured_title'],
        'until' => $config['featured_until'],
    ]];
    return array_values(array_filter($matches, static fn(array $match): bool =>
        $match['id'] !== '' && (strtotime($match['until']) ?: 0) > time()));
}

function saveSettings(array $values, string $action, string $detail): void {
    $db = db();
    $db->beginTransaction();
    try {
        $save = $db->prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value');
        foreach ($values as $key => $value) $save->execute([$key, json_encode($value, JSON_THROW_ON_ERROR)]);
        $db->prepare('INSERT INTO audit (created, action, detail) VALUES (?, ?, ?)')->execute([time(), $action, $detail]);
        $db->commit();
    } catch (Throwable $error) {
        $db->rollBack();
        throw $error;
    }
}

function requestJson(string $url, ?string $body = null, array $headers = []): array {
    $request = curl_init($url);
    curl_setopt_array($request, [CURLOPT_RETURNTRANSFER => true, CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_CONNECTTIMEOUT => 4, CURLOPT_TIMEOUT => 9, CURLOPT_HTTPHEADER => $headers,
        CURLOPT_FOLLOWLOCATION => false]);
    if ($body !== null) curl_setopt($request, CURLOPT_POSTFIELDS, $body);
    $raw = curl_exec($request);
    $status = (int) curl_getinfo($request, CURLINFO_RESPONSE_CODE);
    if ($raw === false || $status < 200 || $status >= 300) {
        throw new RuntimeException('Request to ' . parse_url($url, PHP_URL_HOST) . ' failed (HTTP ' . $status . ').');
    }
    $result = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
    if (!is_array($result)) throw new RuntimeException('Service returned invalid JSON.');
    return $result;
}

function googleToken(string $scope): string {
    $keyFile = privateDir() . '/firebase.json';
    $key = is_readable($keyFile) ? json_decode(file_get_contents($keyFile), true) : [];
    if (($key['project_id'] ?? '') !== PROJECT || empty($key['client_email']) || empty($key['private_key'])) {
        throw new RuntimeException('Pirlo TV Firebase credentials are unavailable.');
    }
    $base64 = static fn(string $input): string => rtrim(strtr(base64_encode($input), '+/', '-_'), '=');
    $endpoint = 'https://oauth2.googleapis.com/token';
    $claims = ['iss' => $key['client_email'], 'scope' => $scope, 'aud' => $endpoint, 'iat' => time(), 'exp' => time() + 3600];
    $assertion = $base64('{"alg":"RS256","typ":"JWT"}') . '.' . $base64(json_encode($claims, JSON_THROW_ON_ERROR));
    if (!openssl_sign($assertion, $signature, $key['private_key'], OPENSSL_ALGO_SHA256)) {
        throw new RuntimeException('Could not sign the Google authentication request.');
    }
    $data = requestJson($endpoint, http_build_query(['grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        'assertion' => $assertion . '.' . $base64($signature)]), ['Content-Type: application/x-www-form-urlencoded']);
    if (empty($data['access_token'])) throw new RuntimeException('Google authentication returned no access token.');
    return $data['access_token'];
}

function catalog(): array {
    $sources = [
        ['https://deportesx.sbs/pirlo-feed/events', 'items', 'tvf90:', 'TVF'],
        ['https://strong8ksports.top/api/matches.json', 'matches', '', 'Main feed'],
    ];
    $matches = [];
    $unavailable = [];
    foreach ($sources as [$url, $field, $prefix, $label]) {
        try {
            $rows = requestJson($url)[$field] ?? null;
            if (!is_array($rows)) throw new RuntimeException('Unexpected match feed format.');
        } catch (RuntimeException | JsonException $error) {
            $unavailable[] = $label;
            continue;
        }
        foreach ($rows as $row) {
            if (!is_array($row)) continue;
            $id = (string) ($row['id'] ?? '');
            $title = trim((string) ($row['title'] ?? ''));
            $start = strtotime((string) ($row['starts_at'] ?? ''));
            $end = strtotime((string) ($row['ends_at'] ?? '')) ?: ($start ? $start + 4 * 3600 : 0);
            if ($id === '' || strlen($id) > 160 || $title === '' || $end <= time()) continue;
            $matchId = $prefix . $id;
            $matches[$matchId] = ['id' => $matchId, 'title' => $title, 'league' => (string) ($row['league'] ?? ''),
                'start' => $start, 'end' => $end, 'source' => $label];
        }
    }
    uasort($matches, static fn(array $a, array $b): int => $a['start'] <=> $b['start']);
    return [$matches, $unavailable];
}

function sendMatch(array $match, string $title, string $body, string $testToken, string $nonce): string {
    if (!preg_match('/^[a-f0-9]{32}$/D', $nonce)) throw new InvalidArgumentException('Refresh the form and try again.');
    if ($title === '' || $body === '' || mb_strlen($title) > 100 || mb_strlen($body) > 240) {
        throw new InvalidArgumentException('Enter a title and message within the character limits.');
    }
    if ($testToken !== '' && !preg_match('/^[A-Za-z0-9_:\-]{20,4096}$/D', $testToken)) {
        throw new InvalidArgumentException('Enter a valid Firebase device token.');
    }
    $ttl = min(14400, $match['end'] - time());
    if ($ttl <= 0) throw new InvalidArgumentException('This match has ended.');
    $target = $testToken === '' ? 'Broadcast' : 'Test device';
    $db = db();
    $reserve = $db->prepare('INSERT OR IGNORE INTO sends VALUES (?, ?, ?, ?, ?, ?)');
    $reserve->execute([$nonce, time(), $match['title'], $target, 'Pending', '']);
    if ($reserve->rowCount() === 0) return 'This notification request has already been recorded.';
    try {
        $token = googleToken('https://www.googleapis.com/auth/firebase.messaging');
        $message = $testToken === '' ? ['topic' => TOPIC] : ['token' => $testToken];
        $message['data'] = ['title' => $title, 'body' => $body, 'match_id' => $match['id'], 'alert_id' => $nonce];
        $message['android'] = ['priority' => 'high', 'ttl' => $ttl . 's'];
        $response = requestJson('https://fcm.googleapis.com/v1/projects/' . PROJECT . '/messages:send',
            json_encode(['message' => $message], JSON_THROW_ON_ERROR),
            ['Authorization: Bearer ' . $token, 'Content-Type: application/json']);
        $status = 'Accepted';
        $result = (string) ($response['name'] ?? '');
    } catch (Throwable $error) {
        $status = 'Needs review';
        $result = $error->getMessage();
    }
    $db->prepare('UPDATE sends SET status=?, result=? WHERE nonce=?')->execute([$status, $result, $nonce]);
    return $status === 'Accepted' ? 'Firebase accepted the ' . strtolower($target) . '.' : $result . ' Check send history before retrying.';
}

const OVERRIDES_FILE = '/www/wwwroot/admin.rojadirectaenvivo.biz/app-test/overrides.json';

function overrides(): array {
    $data = is_readable(OVERRIDES_FILE) ? json_decode((string) file_get_contents(OVERRIDES_FILE), true) : [];
    if (!is_array($data)) $data = [];
    foreach (['matches', 'channels'] as $section) {
        if (!is_array($data[$section] ?? null)) $data[$section] = [];
    }
    return $data;
}

function writeOverrides(array $data): void {
    $lock = fopen(OVERRIDES_FILE . '.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('Could not lock the content configuration.');
    try {
        $fresh = overrides();
        foreach (['matches', 'channels'] as $section) {
            $fresh[$section] = $data[$section] ?? $fresh[$section];
        }
        $json = json_encode($fresh, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        if (strlen($json) > 1000000) throw new RuntimeException('Content configuration too large.');
        $tmp = tempnam(dirname(OVERRIDES_FILE), '.overrides-');
        if ($tmp === false || file_put_contents($tmp, $json, LOCK_EX) === false || !chmod($tmp, 0644) || !rename($tmp, OVERRIDES_FILE)) {
            if ($tmp !== false && is_file($tmp)) @unlink($tmp);
            throw new RuntimeException('Could not save the content configuration.');
        }
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function channelCatalog(): array {
    try {
        $rows = requestJson('https://envivo.evaulthub.com/api/catalog')['channels'] ?? [];
    } catch (Throwable) {
        return [];
    }
    $channels = [];
    foreach ($rows as $c) {
        if (!is_array($c) || ($c['is_premium'] ?? false)) continue;
        $id = (string) ($c['id'] ?? '');
        if (preg_match('/^[1-9][0-9]{0,6}$/D', $id)) $channels[$id] = $c;
    }
    return $channels;
}

/** Raw schedule rows (with sources and reported player status) from both feeds. */
function rawMatches(): array {
    $sources = [
        ['https://deportesx.sbs/pirlo-feed/events', 'items', 'tvf90:'],
        ['https://strong8ksports.top/api/matches.json', 'matches', ''],
    ];
    $matches = [];
    foreach ($sources as [$url, $field, $prefix]) {
        try {
            $rows = requestJson($url)[$field] ?? [];
        } catch (Throwable) {
            continue;
        }
        foreach ($rows as $row) {
            if (!is_array($row)) continue;
            $id = (string) ($row['id'] ?? '');
            if ($id === '' || strlen($id) > 160) continue;
            $matches[$prefix . $id] = $row;
        }
    }
    return $matches;
}

function validMediaLink(string $url): bool {
    if (strlen($url) > 4096 || preg_match('/[\x00-\x20\x7f]/', $url)) return false;
    $u = parse_url($url);
    if (!is_array($u) || ($u['scheme'] ?? '') !== 'https' || !isset($u['host']) || isset($u['user']) || isset($u['pass']) || isset($u['fragment']) || isset($u['port'])) return false;
    $host = strtolower($u['host']);
    return filter_var($host, FILTER_VALIDATE_IP) === false && $host !== 'localhost' && !str_ends_with($host, '.local')
        && preg_match('/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/D', $host) === 1;
}

/** Current stream links for a match source or channel, checked server-side. */
function inspectSources(string $kind, string $id): array {
    $out = [];
    try {
        if ($kind === 'match') {
            $resolved = requestJson('https://admin.rojadirectaenvivo.biz/app-test/resolve.php?id=' . urlencode($id));
            if (!empty($resolved['url'])) $out[] = ['label' => 'HLS', 'url' => (string) $resolved['url']];
        } elseif (str_starts_with($id, 'tvf90:')) {
            $bare = substr($id, 6);
            $feed = requestJson('https://deportesx.sbs/pirlo-feed/' . (ctype_digit($bare) ? 'channels' : 'events') . '?id=' . urlencode($bare));
            foreach ($feed['sources'] ?? [] as $s) {
                if (!is_array($s) || empty($s['path'])) continue;
                $out[] = ['label' => (string) ($s['label'] ?? 'Source'), 'url' => 'https://deportesx.sbs' . $s['path']];
            }
        } else {
            $override = overrides()['channels'][$id] ?? [];
            if (!empty($override['url'])) {
                $out[] = ['label' => 'Custom link', 'url' => (string) $override['url']];
            } else {
                $play = requestJson('https://envivo.evaulthub.com/api/channels/' . urlencode($id) . '/play');
                foreach ($play['sources'] ?? [] as $s) {
                    if (!is_array($s) || ($s['kind'] ?? '') !== 'hls' || empty($s['url'])) continue;
                    $out[] = ['label' => (string) ($s['label'] ?? 'Server'), 'url' => (string) $s['url']];
                }
            }
        }
    } catch (Throwable $error) {
        return [['label' => 'Unavailable', 'url' => $error->getMessage()]];
    }
    return $out;
}

function analytics(int $days): array {
    $propertyFile = privateDir() . '/analytics-property';
    $property = is_readable($propertyFile) ? trim(file_get_contents($propertyFile)) : '';
    if (!preg_match('/^[1-9][0-9]{2,15}$/D', $property)) {
        throw new RuntimeException('Set the GA4 property ID in the server configuration to connect reporting.');
    }
    $token = googleToken('https://www.googleapis.com/auth/analytics.readonly');
    $endpoint = 'https://analyticsdata.googleapis.com/v1beta/properties/' . $property . ':batchRunReports';
    $date = [['startDate' => ($days - 1) . 'daysAgo', 'endDate' => 'today']];
    $metrics = static fn(string ...$names): array => array_map(static fn($name) => ['name' => $name], $names);
    $exact = static fn(string $field, string $value): array =>
        ['filter' => ['fieldName' => $field, 'stringFilter' => ['matchType' => 'EXACT', 'value' => $value]]];
    $reports = [
        ['dateRanges' => $date, 'metrics' => $metrics('activeUsers', 'sessions')],
        ['dateRanges' => $date, 'dimensions' => [['name' => 'unifiedScreenName']], 'metrics' => $metrics('screenPageViews'),
            'dimensionFilter' => ['filter' => ['fieldName' => 'unifiedScreenName',
                'inListFilter' => ['values' => ['Home', 'Matches', 'Channels', 'Search', 'Player']]]]],
        ['dateRanges' => $date, 'metrics' => $metrics('eventCount'), 'dimensionFilter' => $exact('eventName', 'match_alert_open')],
    ];
    return requestJson($endpoint, json_encode(['requests' => $reports], JSON_THROW_ON_ERROR),
        ['Authorization: Bearer ' . $token, 'Content-Type: application/json'])['reports'] ?? [];
}
