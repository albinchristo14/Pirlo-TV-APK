<?php
declare(strict_types=1);
require __DIR__ . '/lib.php';

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
header('Referrer-Policy: no-referrer');
ini_set('session.use_strict_mode', '1');
session_name('pirlo_admin');
session_set_cookie_params(['secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
session_start();

function esc(mixed $value): string {
    return htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function post(string $key): string {
    return is_string($_POST[$key] ?? null) ? trim($_POST[$key]) : '';
}

function redirectTab(string $tab, string $notice): never {
    $_SESSION['notice'] = $notice;
    header('Location: /?tab=' . $tab, true, 303);
    exit;
}

function authenticate(string $password): bool {
    $db = db();
    $db->exec('CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT PRIMARY KEY, since INTEGER NOT NULL, attempts INTEGER NOT NULL)');
    $now = time();
    $ip = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $db->prepare('DELETE FROM login_attempts WHERE since < ?')->execute([$now - 900]);
    $reserve = $db->prepare('INSERT INTO login_attempts VALUES (?, ?, 1)
        ON CONFLICT(ip) DO UPDATE SET attempts=attempts+1 WHERE attempts < 8');
    $reserve->execute([$ip, $now]);
    if ($reserve->rowCount() === 0) return false;
    $hashFile = privateDir() . '/admin-password.hash';
    if (strlen($password) > 128 || !is_readable($hashFile) || !password_verify($password, trim(file_get_contents($hashFile)))) return false;
    $db->prepare('DELETE FROM login_attempts WHERE ip=?')->execute([$ip]);
    session_regenerate_id(true);
    $_SESSION = ['csrf' => bin2hex(random_bytes(32)), 'last' => time()];
    return true;
}

$tabs = ['featured' => 'Featured match', 'matches' => 'Matches', 'channels' => 'Channels', 'notifications' => 'Notifications', 'updates' => 'App updates', 'ads' => 'Ads', 'analytics' => 'Analytics'];
$adProviders = ['mixed' => 'Current mix', 'admob' => 'AdMob', 'appodeal' => 'Appodeal'];
$tab = $_GET['tab'] ?? 'featured';
if (!is_string($tab) || !isset($tabs[$tab])) $tab = 'featured';
if (($_SESSION['last'] ?? 0) < time() - 1800) unset($_SESSION['last']);
$authenticated = isset($_SESSION['last']);
if ($authenticated) $_SESSION['last'] = time();
$csrf = $_SESSION['csrf'] ??= bin2hex(random_bytes(32));
$notice = $_SESSION['notice'] ?? '';
unset($_SESSION['notice']);
$error = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!hash_equals($csrf, post('csrf'))) {
        http_response_code(403);
        exit('The session expired. Refresh and try again.');
    }
    try {
        $action = post('action');
        if (!$authenticated) {
            if ($action === 'login' && authenticate(post('password'))) redirectTab('featured', '');
            $error = 'Sign-in failed. Check your password or wait before trying again.';
        } elseif ($action === 'logout') {
            $_SESSION = [];
            session_regenerate_id(true);
            redirectTab('featured', '');
        } elseif ($action === 'save_featured') {
            $selected = $_POST['match_ids'] ?? [];
            if (!is_array($selected) || count(array_filter($selected, 'is_string')) !== count($selected)) {
                throw new InvalidArgumentException('Invalid match selection.');
            }
            [$available] = catalog();
            $featured = [];
            foreach ($available as $match) {
                $featured[$match['id']] = ['id' => $match['id'], 'title' => $match['title'],
                    'until' => gmdate('Y-m-d\TH:i:s\Z', $match['end'])];
            }
            foreach (activeFeaturedMatches(settings()) as $match) {
                $featured[$match['id']] ??= $match;
            }
            $selected = array_fill_keys($selected, true);
            if (array_diff_key($selected, $featured)) {
                throw new InvalidArgumentException('A selected match has ended or is unavailable. Review the list and save again.');
            }
            $featured = array_values(array_intersect_key($featured, $selected));
            $count = count($featured);
            saveSettings(['featured_matches' => $featured], 'Saved featured matches', $count . ' selected');
            redirectTab('featured', $count ? $count . ' featured ' . ($count === 1 ? 'match' : 'matches') . ' saved.' : 'Featured selections cleared.');
        } elseif ($action === 'send') {
            [$matches] = catalog();
            $match = $matches[post('match_id')] ?? null;
            if (!$match) throw new InvalidArgumentException('Choose a current match.');
            if (post('audience') === 'test') {
                if (post('device_token') === '') throw new InvalidArgumentException('Paste the test device token.');
                $device = post('device_token');
            } elseif (post('audience') === 'broadcast' && post('confirm_broadcast') === 'yes') {
                $device = '';
            } else {
                throw new InvalidArgumentException('Confirm the broadcast audience before sending.');
            }
            redirectTab('notifications', sendMatch($match, post('title'), post('body'), $device, post('nonce')));
        } elseif ($action === 'save_ad_provider') {
            $mode = post('provider');
            if (!isset($adProviders[$mode])) throw new InvalidArgumentException('Choose a supported ad provider.');
            saveSettings(['ad_provider' => $mode], 'Changed ad provider', $adProviders[$mode]);
            redirectTab('ads', 'Saved ' . $adProviders[$mode] . '. The change applies when the app starts a new process.');
        } elseif ($action === 'save_interstitial') {
            $enabled = post('interstitial_enabled') === 'yes';
            $interval = filter_var(post('interstitial_interval'), FILTER_VALIDATE_INT,
                ['options' => ['min_range' => 30, 'max_range' => 600]]);
            if ($interval === false) throw new InvalidArgumentException('Set an interstitial interval between 30 and 600 seconds.');
            saveSettings(['interstitial_enabled' => $enabled, 'interstitial_interval_sec' => $interval],
                'Saved interstitial settings', ($enabled ? 'On' : 'Off') . ' · every ' . $interval . 's');
            redirectTab('ads', 'Interstitial settings saved. Applies from app version 1.0.11 on the next config refresh.');
        } elseif ($action === 'save_hero') {
            $urls = [];
            foreach (['hero_portrait_url' => post('hero_portrait'), 'hero_landscape_url' => post('hero_landscape')] as $key => $value) {
                if ($value !== '' && (!preg_match('#^https://#i', $value) || mb_strlen($value) > 500
                        || parse_url($value, PHP_URL_HOST) === false || parse_url($value, PHP_URL_USER) !== null)) {
                    throw new InvalidArgumentException('Hero artwork must be empty or an https:// image URL without credentials.');
                }
                $urls[$key] = $value;
            }
            saveSettings($urls, 'Saved hero artwork', implode(' · ', array_filter($urls)) ?: 'cleared');
            redirectTab('featured', 'Hero artwork saved. Applies on the next config refresh.');
        } elseif ($action === 'save_placement') {
            $banner = post('banner_enabled') === 'yes';
            $native = post('native_enabled') === 'yes';
            $interval = filter_var(post('native_interval'), FILTER_VALIDATE_INT,
                ['options' => ['min_range' => 3, 'max_range' => 20]]);
            if ($interval === false) throw new InvalidArgumentException('Set the native ad position between 3 and 20.');
            saveSettings(['banner_enabled' => $banner, 'native_enabled' => $native, 'native_interval' => $interval],
                'Saved ad placement', 'banner ' . ($banner ? 'on' : 'off') . ' · native ' . ($native ? 'on' : 'off') . ' · every ' . $interval);
            redirectTab('ads', 'Ad placement saved. Applies on the next config refresh.');
        } elseif ($action === 'pause') {
            saveSettings(['latest_version_code' => 0, 'minimum_version_code' => 0, 'force_update' => false], 'Paused update prompt', '');
            redirectTab('updates', 'Update prompts paused.');
        } elseif ($action === 'update') {
            $options = ['options' => ['min_range' => 0, 'max_range' => 2100000000]];
            $latest = filter_var(post('latest'), FILTER_VALIDATE_INT, $options);
            $minimum = filter_var(post('minimum'), FILTER_VALIDATE_INT, $options);
            $mode = post('mode');
            $force = post('force') === 'yes';
            $notes = post('notes');
            if ($latest === false || $minimum === false || $minimum > $latest || ($force && $minimum === 0)
                    || !in_array($mode, ['store', 'in_app'], true) || mb_strlen($notes) > 1000) {
                throw new InvalidArgumentException('Check the version codes, update mode and release notes.');
            }
            saveSettings(['latest_version_code' => $latest, 'minimum_version_code' => $minimum,
                'update_mode' => $mode, 'force_update' => $force, 'release_notes' => $notes],
                'Saved update rule', 'Latest ' . $latest . ' · minimum ' . $minimum . ' · ' . $mode . ($force ? ' · forced' : ''));
            redirectTab('updates', 'Update settings saved.');
        }
    } catch (InvalidArgumentException $exception) {
        $error = $exception->getMessage();
    } catch (Throwable $exception) {
        error_log($exception->getMessage());
        $error = 'The admin service could not save this request. Check the server log.';
    }
}

$matches = $unavailable = $reports = $history = [];
$days = (int) ($_GET['days'] ?? 7);
if (!in_array($days, [7, 14, 30], true)) $days = 7;
$config = defaultSettings();
$releases = [];
$selectedRelease = null;
if ($authenticated) {
    try {
        $config = settings();
        if ($tab === 'featured' || $tab === 'notifications') [$matches, $unavailable] = catalog();
        if ($tab === 'notifications') $history = db()->query('SELECT * FROM sends ORDER BY created DESC LIMIT 25')->fetchAll(PDO::FETCH_ASSOC);
        if (in_array($tab, ['updates', 'featured', 'ads', 'matches', 'channels'], true)) $history = db()->query('SELECT * FROM audit ORDER BY id DESC LIMIT 12')->fetchAll(PDO::FETCH_ASSOC);
        if ($tab === 'analytics') $reports = analytics($days);
        if ($tab === 'updates') {
            $releases = db()->query('SELECT * FROM releases ORDER BY version_code DESC LIMIT 30')->fetchAll(PDO::FETCH_ASSOC);
            $download = filter_input(INPUT_GET, 'download', FILTER_VALIDATE_INT);
            if ($download) {
                $release = recordedRelease($download);
                $file = privateDir() . '/releases/' . $download . '.apk';
                if (!$release || !is_readable($file)) {
                    http_response_code(404);
                    exit('APK unavailable.');
                }
                session_write_close();
                header('Content-Type: application/vnd.android.package-archive');
                header('Content-Length: ' . $release['bytes']);
                header('Content-Disposition: attachment; filename="Pirlo-TV-' . $release['version_name'] . '-vc' . $download . '.apk"');
                readfile($file);
                exit;
            }
            $selected = filter_input(INPUT_GET, 'release', FILTER_VALIDATE_INT);
            $selectedRelease = $selected ? recordedRelease($selected) : null;
        }
    } catch (Throwable $exception) {
        $error = $exception->getMessage();
    }
}

function matchPicker(array $matches): void { ?>
    <label>Find a match<input id="match-search" type="search" placeholder="Search teams, league or feed"></label>
    <label>Match<select name="match_id" id="match" required>
        <option value="">Choose a match</option>
        <?php foreach ($matches as $match):
            $kickoff = $match['start'] ? gmdate('j M, H:i', $match['start']) . ' UTC' : 'Kickoff TBC'; ?>
            <option value="<?= esc($match['id']) ?>" data-title="<?= esc($match['title']) ?>"
                data-detail="<?= esc(implode(' · ', array_filter([$match['league'], $kickoff]))) ?>">
                <?= esc($match['title'] . ' · ' . $match['league'] . ' · ' . $kickoff . ' · ' . $match['source']) ?>
            </option>
        <?php endforeach; ?>
    </select></label>
    <p id="match-preview" class="muted" aria-live="polite"></p>
<?php } ?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Pirlo TV Admin</title>
  <link rel="stylesheet" href="/admin.css?v=<?= filemtime(__DIR__ . '/admin.css') ?>">
  <script defer src="/admin.js?v=<?= filemtime(__DIR__ . '/admin.js') ?>"></script>
</head>
<body>
<header><div class="brand"><b>PT</b><span>Pirlo TV <small>Admin</small></span></div>
<?php if ($authenticated): ?>
  <form method="post"><input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
    <button class="secondary" name="action" value="logout">Sign out</button>
  </form>
<?php endif; ?></header>
<main>
<?php if (!$authenticated): ?>
  <section class="card login"><h1>Sign in</h1>
    <?php if ($error): ?><p class="warning" role="alert"><?= esc($error) ?></p><?php endif; ?>
    <form method="post"><input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
      <label>Admin password<input type="password" name="password" required autocomplete="current-password"></label>
      <button name="action" value="login">Sign in</button>
    </form>
  </section>
<?php else: ?>
  <nav aria-label="Admin sections"><?php foreach ($tabs as $key => $label): ?>
    <a href="/?tab=<?= esc($key) ?>" <?= $tab === $key ? 'aria-current="page"' : '' ?>><?= esc($label) ?></a>
  <?php endforeach; ?></nav>
  <h1><?= esc($tabs[$tab]) ?></h1>
  <?php if ($notice): ?><p class="notice" role="status"><?= esc($notice) ?></p><?php endif; ?>
  <?php if ($error): ?><p class="warning" role="alert"><?= esc($error) ?></p><?php endif; ?>
  <?php if ($unavailable): ?><p class="warning">Unavailable feeds · <?= esc(implode(', ', $unavailable)) ?></p><?php endif; ?>
  <?php if ($tab === 'matches' || $tab === 'channels'): require __DIR__ . '/manage.php'; ?>
  <?php elseif ($tab === 'featured'): ?>
    <section class="card">
      <?php
      $checked = array_column(activeFeaturedMatches($config), null, 'id');
      foreach ($checked as $id => $saved) {
          $matches[$id] ??= ['id' => $id, 'title' => $saved['title'], 'league' => '', 'start' => 0, 'source' => 'Saved selection'];
      }
      ?>
      <form method="post" action="/?tab=featured"><input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
        <label>Find matches<input id="featured-search" type="search" placeholder="Search teams, league or feed"></label>
        <div class="actions">
          <button name="action" value="save_featured">Save featured matches</button>
          <button class="secondary" id="clear-featured" type="button">Clear selection</button>
          <span class="muted" id="featured-count" aria-live="polite"><?= count($checked) ?> selected</span>
        </div>
        <fieldset class="featured-list" id="featured-options">
          <legend>Matches</legend>
          <p id="no-featured-results" class="muted" <?= $matches ? 'hidden' : '' ?>>No matching events.</p>
          <?php foreach ($matches as $match):
              $kickoff = $match['start'] ? gmdate('j M, H:i', $match['start']) . ' UTC' : '';
          ?>
            <label class="featured-row">
              <input type="checkbox" name="match_ids[]" value="<?= esc($match['id']) ?>" <?= isset($checked[$match['id']]) ? 'checked' : '' ?>>
              <span><?= esc($match['title']) ?><small><?= esc(implode(' · ', array_filter([$match['league'], $kickoff, $match['source']]))) ?></small></span>
            </label>
          <?php endforeach; ?>
        </fieldset>
      </form>
    </section>
    <section class="card">
      <h2>Hero artwork</h2>
      <p class="muted">Photography for the home hero. Portrait is used on phones, landscape on tablets and TV. Leave empty to keep the bundled brand artwork. The featured match above supplies the hero title and kickoff.</p>
      <form method="post" action="/?tab=featured"><input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
        <label>Portrait image URL<input type="url" name="hero_portrait" maxlength="500" placeholder="https://…/hero-portrait.jpg" value="<?= esc($config['hero_portrait_url']) ?>"></label>
        <label>Landscape image URL<input type="url" name="hero_landscape" maxlength="500" placeholder="https://…/hero-landscape.jpg" value="<?= esc($config['hero_landscape_url']) ?>"></label>
        <button name="action" value="save_hero">Save hero artwork</button>
      </form>
    </section>
  <?php elseif ($tab === 'notifications'): ?>
    <section class="card">
      <form method="post" action="/?tab=notifications"><input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
        <input type="hidden" name="nonce" value="<?= esc(bin2hex(random_bytes(16))) ?>">
        <?php matchPicker($matches); ?>
        <label>Alert title<input name="title" id="alert-title" maxlength="100" required></label>
        <label>Message<textarea name="body" id="alert-body" maxlength="240" rows="2" required></textarea></label>
        <label>Audience<select id="audience" name="audience"><option value="test">Test device</option><option value="broadcast">All subscribed viewers</option></select></label>
        <label id="device-field">Device token<input name="device_token" id="device-token" autocomplete="off" maxlength="4096" required></label>
        <label class="check" id="broadcast-field" hidden><input type="checkbox" name="confirm_broadcast" value="yes"> Send to all subscribed viewers</label>
        <button name="action" value="send">Send notification</button>
      </form>
    </section>
  <?php elseif ($tab === 'updates'): ?>
    <section class="card">
      <h2>Update settings</h2>
      <p class="muted">Update prompts apply when Google Play offers a compatible release. Set the minimum version to control who must update.</p>
      <?php if ($selectedRelease): ?>
        <p class="notice">Editing settings for <?= esc($selectedRelease['version_name']) ?> (version code <?= esc($selectedRelease['version_code']) ?>). Save after Google Play makes the release available.</p>
      <?php endif; ?>
      <form method="post" action="/?tab=updates"><input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
        <div class="columns">
          <label>Latest version code<input type="number" name="latest" min="0" max="2100000000" required value="<?= esc($selectedRelease['version_code'] ?? $config['latest_version_code']) ?>"></label>
          <label>Minimum required version<input type="number" name="minimum" min="0" max="2100000000" required value="<?= esc($selectedRelease ? 0 : $config['minimum_version_code']) ?>"></label>
        </div>
        <label>Update mode<select name="mode"><option value="store">Open Play Store</option>
          <option value="in_app" <?= $config['update_mode'] === 'in_app' ? 'selected' : '' ?>>Update inside app</option></select></label>
        <label class="check"><input type="checkbox" name="force" value="yes" <?= !$selectedRelease && $config['force_update'] ? 'checked' : '' ?>> Force update below the minimum version</label>
        <label>Release notes<textarea name="notes" maxlength="1000" rows="3"><?= esc($selectedRelease['notes'] ?? $config['release_notes']) ?></textarea></label>
        <div class="actions"><button name="action" value="update">Save update settings</button>
          <button class="secondary" name="action" value="pause" formnovalidate>Pause update prompts</button></div>
      </form>
    </section>
    <section class="card">
      <h2>Release builds</h2>
      <?php if (!$releases): ?><p class="muted">Release APKs will appear here when generated.</p><?php endif; ?>
      <dl><?php foreach ($releases as $release): ?>
        <div>
          <dt><?= esc($release['version_name']) ?> · code <?= esc($release['version_code']) ?>
            <small><?= esc(number_format($release['bytes'] / 1048576, 2)) ?> MiB · Android API <?= esc($release['min_sdk']) ?>+ · target <?= esc($release['target_sdk']) ?></small>
            <small>Registered <?= esc(gmdate('j M Y, H:i', $release['registered'])) ?> UTC</small>
            <details><summary>SHA-256</summary><code><?= esc($release['sha256']) ?></code></details>
          </dt>
          <dd class="release-links">
            <a href="/?tab=updates&amp;release=<?= esc($release['version_code']) ?>">Use for update</a>
            <a href="/?tab=updates&amp;download=<?= esc($release['version_code']) ?>">Download APK</a>
          </dd>
        </div>
      <?php endforeach; ?></dl>
    </section>
  <?php elseif ($tab === 'ads'): ?>
    <section class="card">
      <form method="post" action="/?tab=ads">
        <input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
        <label>Ad provider<select name="provider">
          <?php foreach ($adProviders as $value => $label): ?>
            <option value="<?= esc($value) ?>" <?= $config['ad_provider'] === $value ? 'selected' : '' ?>><?= esc($label) ?></option>
          <?php endforeach; ?>
        </select></label>
        <button name="action" value="save_ad_provider">Save ad provider</button>
      </form>
    </section>
    <section class="card">
      <h2>Interstitial on return to catalog</h2>
      <p class="muted">Shown once when a viewer leaves the player for the match or channel list, never during playback. Appodeal and the current mix serve it through Appodeal; AdMob mode serves the AdMob interstitial unit. Turn it off here if it hurts viewing time.</p>
      <form method="post" action="/?tab=ads">
        <input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
        <label class="check"><input type="checkbox" name="interstitial_enabled" value="yes" <?= $config['interstitial_enabled'] ? 'checked' : '' ?>> Show interstitial when returning to the catalog</label>
        <label>Minimum seconds between interstitials<input type="number" name="interstitial_interval" min="30" max="600" step="10" required value="<?= esc($config['interstitial_interval_sec']) ?>"></label>
        <button name="action" value="save_interstitial">Save interstitial settings</button>
      </form>
    </section>
    <section class="card">
      <h2>Placement</h2>
      <p class="muted">Where the current mix places ads: a banner under the catalog and player details (never over the video controls), and one native ad inside the event, channel and search lists. Provider switching above is unchanged.</p>
      <form method="post" action="/?tab=ads">
        <input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
        <label class="check"><input type="checkbox" name="banner_enabled" value="yes" <?= $config['banner_enabled'] ? 'checked' : '' ?>> Bottom banner on catalog and player screens</label>
        <label class="check"><input type="checkbox" name="native_enabled" value="yes" <?= $config['native_enabled'] ? 'checked' : '' ?>> Native ad inside lists</label>
        <label>Native ad position in lists<input type="number" name="native_interval" min="3" max="20" required value="<?= esc($config['native_interval']) ?>"></label>
        <button name="action" value="save_placement">Save placement</button>
      </form>
    </section>
    <section class="card">
      <h2>What each mode serves</h2>
      <dl>
        <div><dt>Current mix</dt><dd>Appodeal banners, native ads and return-to-catalog interstitials. AdMob app-open and rewarded interstitial ads. Appodeal (with BidMachine and Bidon under it) stays ready as the backup network.</dd></div>
        <div><dt>AdMob</dt><dd>AdMob banners, Native Advanced, app-open, rewarded interstitial and return-to-catalog interstitial ads.</dd></div>
        <div><dt>Appodeal</dt><dd>Appodeal banners, native ads, return-to-catalog interstitials and opt-in rewarded videos. App-open ads are off.</dd></div>
      </dl>
      <p class="muted">Provider mode requires app version 1.0.8 or later and applies on the next cold start. Interstitial settings require 1.0.11 or later, placement and hero artwork require 1.0.12 or later; both apply on the next config refresh.</p>
    </section>
  <?php elseif ($tab === 'analytics'): ?>
    <form class="range" method="get"><input type="hidden" name="tab" value="analytics">
      <label>Date range<select name="days"><?php foreach ([7, 14, 30] as $range): ?>
        <option value="<?= $range ?>" <?= $days === $range ? 'selected' : '' ?>>Last <?= $range ?> days</option>
      <?php endforeach; ?></select></label><button>Apply</button>
    </form>
    <?php if ($reports): $totals = $reports[0]['rows'][0]['metricValues'] ?? []; ?>
      <div class="metrics">
        <div class="card"><span>Active users</span><strong><?= esc($totals[0]['value'] ?? '0') ?></strong></div>
        <div class="card"><span>Sessions</span><strong><?= esc($totals[1]['value'] ?? '0') ?></strong></div>
        <div class="card"><span>Match alert opens</span><strong><?= esc($reports[2]['rows'][0]['metricValues'][0]['value'] ?? '0') ?></strong></div>
      </div>
      <section class="card"><h2>Screen views</h2>
        <?php $views = []; foreach ($reports[1]['rows'] ?? [] as $row) $views[$row['dimensionValues'][0]['value']] = $row['metricValues'][0]['value']; ?>
        <dl><?php foreach (['Home', 'Matches', 'Channels', 'Search', 'Player'] as $screen): ?>
          <div><dt><?= esc($screen) ?></dt><dd><?= esc($views[$screen] ?? '0') ?></dd></div>
        <?php endforeach; ?></dl>
      </section>
    <?php endif; ?>
  <?php endif; ?>
  <?php if ($tab !== 'analytics'): ?>
    <section class="card"><h2><?= $tab === 'notifications' ? 'Send history' : 'Recent changes' ?></h2>
      <?php if (!$history): ?><p class="muted">No activity yet.</p><?php else: ?>
      <dl><?php foreach ($history as $row): ?>
        <div><dt><?= esc($row['match_title'] ?? $row['action']) ?>
          <small><?= esc(gmdate('j M H:i', $row['created']) . ' UTC') ?></small></dt>
          <dd><?= esc(isset($row['target']) ? $row['target'] . ' · ' . $row['status'] : $row['detail']) ?></dd></div>
      <?php endforeach; ?></dl>
      <?php endif; ?>
    </section>
  <?php endif; ?>
<?php endif; ?>
</main></body></html>
