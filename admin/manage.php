<?php
declare(strict_types=1);
// Content library: rename, hide, merge channels into matches, custom stream links.
// Included by index.php after authentication; writes the same overrides.json the app reads.

$view = $tab === 'channels' ? 'channels' : 'matches';
$overrides = overrides();
$allChannels = channelCatalog();
$available = $view === 'matches' ? rawMatches() : [];
$rows = $view === 'channels' ? $allChannels : $available;
$message = '';
$error = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST' && post('action') === 'manage') {
    if (!hash_equals($csrf, post('csrf'))) {
        http_response_code(403);
        exit('The session expired. Refresh and try again.');
    }
    $kind = $view;
    $id = post('id');
    $row = $rows[$id] ?? null;
    if (!$row) {
        $error = 'This item is no longer in the schedule. Nothing was saved.';
    } else {
        try {
            $title = post('title');
            $group = post('group');
            $url = post('url');
            $type = post('type') === 'dash' ? 'dash' : 'hls';
            if ($title === '' || $group === '' || mb_strlen($title) > 200 || mb_strlen($group) > 100) {
                throw new InvalidArgumentException('Enter a valid name and category.');
            }
            if ($kind === 'channels' && $url !== '' && (!validMediaLink($url) || !in_array($type, ['hls', 'dash'], true))) {
                throw new InvalidArgumentException('The link must use HTTPS and a valid domain.');
            }
            $value = $kind === 'channels' ? ['name' => $title, 'category' => $group] : ['title' => $title, 'league' => $group];
            $value['hidden'] = post('hidden') === '1';
            if ($kind === 'channels' && $url !== '') {
                $value['url'] = $url;
                $value['type'] = $type;
            }
            if ($kind === 'matches') {
                if (!$allChannels) throw new InvalidArgumentException('Could not validate the channel list. Try again later.');
                $linked = $_POST['channel_ids'] ?? [];
                if (!is_array($linked) || count($linked) > 20) throw new InvalidArgumentException('Select up to 20 channels.');
                $ids = [];
                foreach ($linked as $channelId) {
                    if (!is_string($channelId) || !isset($allChannels[$channelId])) throw new InvalidArgumentException('One of the selected channels is no longer available.');
                    $channel = $allChannels[$channelId];
                    $channelName = (string) ($channel['name'] ?? '');
                    $channelCategory = strtolower((string) ($channel['category'] ?? ''));
                    if ($channelCategory === 'daznit' || stripos($channelName, '[DAZN IT]') === 0
                            || preg_match('/\s+(?:vs\.?|v\.?|@|[-–—])\s+/iu', $channelName)) {
                        throw new InvalidArgumentException('Select a channel available in the app.');
                    }
                    $ids[$channelId] = true;
                }
                $value['channel_ids'] = array_map('strval', array_keys($ids));
            }
            $section = $overrides[$kind];
            if (post('reset') === '1') unset($section[$id]);
            else $section[$id] = $value;
            writeOverrides([$kind => $section]);
            $overrides = overrides();
            $message = post('reset') === '1' ? 'Original data restored.' : 'Changes saved. The app picks them up on its next refresh.';
        } catch (InvalidArgumentException $exception) {
            $error = $exception->getMessage();
        } catch (Throwable $exception) {
            error_log($exception->getMessage());
            $error = 'Could not save the content configuration. Check the server log.';
        }
    }
}

$inspectKind = $inspectId = '';
if (is_string($_GET['inspect'] ?? null) && preg_match('/^(match|channel|tvf):(.+)$/', $_GET['inspect'], $m)) {
    $inspectKind = $m[1];
    $inspectId = $m[2];
}
$inspectRows = $inspectId !== ''
    ? inspectSources($inspectKind === 'match' ? 'match' : 'channel', $inspectKind === 'tvf' ? 'tvf90:' . $inspectId : $inspectId)
    : [];

$linkable = [];
foreach ($allChannels as $channelId => $channel) {
    $cn = (string) ($channel['name'] ?? '');
    $cc = (string) ($channel['category'] ?? '');
    $co = $overrides['channels'][$channelId] ?? [];
    if (!empty($co['hidden']) || strtolower($cc) === 'daznit' || stripos($cn, '[DAZN IT]') === 0
            || preg_match('/\s+(?:vs\.?|v\.?|@|[-–—])\s+/iu', $cn)) continue;
    $linkable[$channelId] = ($co['name'] ?? $cn) . ' · ' . ($co['category'] ?? $cc);
}
$editedCount = $hiddenCount = 0;
foreach ($rows as $id => $row) {
    if (isset($overrides[$view][$id])) {
        $editedCount++;
        if (!empty($overrides[$view][$id]['hidden'])) $hiddenCount++;
    }
}
?>
<section class="card">
  <h2><?= $view === 'channels' ? 'Manage channels' : 'Manage matches' ?></h2>
  <p class="muted">Search, check sources, edit what appears in the app, and merge channels into a match. Hiding keeps the original data so you can restore it.</p>
  <div class="metrics">
    <div class="card"><span><?= $view === 'channels' ? 'Available channels' : 'Scheduled matches' ?></span><strong><?= number_format(count($rows)) ?></strong></div>
    <div class="card"><span>Edited</span><strong><?= number_format($editedCount) ?></strong></div>
    <div class="card"><span>Hidden</span><strong><?= number_format($hiddenCount) ?></strong></div>
  </div>
  <?php if ($message): ?><p class="notice" role="status"><?= esc($message) ?></p><?php endif; ?>
  <?php if ($error): ?><p class="warning" role="alert"><?= esc($error) ?></p><?php endif; ?>
  <?php if (!$rows): ?><p class="warning">The feed is unavailable. Try again.</p><?php endif; ?>
  <div class="manage-filter">
    <input type="search" id="manage-search" placeholder="Search by name or ID…" aria-label="Search">
    <select id="manage-group" aria-label="Filter category"><option value="">All categories</option>
      <?php $groups = [];
      foreach ($rows as $id => $row) {
          $o = $overrides[$view][$id] ?? [];
          $g = (string) ($view === 'channels' ? ($o['category'] ?? $row['category'] ?? '') : ($o['league'] ?? $row['league'] ?? ''));
          if ($g !== '') $groups[$g] = true;
      }
      ksort($groups, SORT_NATURAL | SORT_FLAG_CASE);
      foreach (array_keys($groups) as $g): ?><option value="<?= esc($g) ?>"><?= esc($g) ?></option><?php endforeach; ?>
    </select>
    <select id="manage-status" aria-label="Filter status"><option value="">All statuses</option><option value="edited">Edited</option><option value="hidden">Hidden</option><?php if ($view === 'matches'): ?><option value="source">No source</option><?php endif; ?></select>
  </div>
  <?php foreach ($rows as $id => $row):
      $o = $overrides[$view][$id] ?? [];
      $title = (string) ($view === 'channels' ? ($o['name'] ?? $row['name'] ?? '') : ($o['title'] ?? $row['title'] ?? ''));
      $group = (string) ($view === 'channels' ? ($o['category'] ?? $row['category'] ?? '') : ($o['league'] ?? $row['league'] ?? ''));
      $noSource = $view === 'matches' && empty($row['sources']) && empty($o['channel_ids']);
      $open = ($inspectId === (string) $id);
  ?>
  <details class="record" data-group="<?= esc($group) ?>" data-edited="<?= !empty($o) ? '1' : '0' ?>" data-hidden="<?= !empty($o['hidden']) ? '1' : '0' ?>" data-source="<?= $noSource ? '0' : '1' ?>" <?= $open ? 'open' : '' ?>>
    <summary><span><?= esc($title) ?></span>
      <?php if (!empty($o['hidden'])): ?><b class="record-badge danger">HIDDEN</b>
      <?php elseif (!empty($o)): ?><b class="record-badge">EDITED</b>
      <?php elseif ($noSource): ?><b class="record-badge warning">NO SOURCE</b><?php endif; ?>
    </summary>
    <small><?= esc($group) ?> · ID <?= esc((string) $id) ?></small>
    <?php if ($view === 'matches'): $sources = is_array($row['sources'] ?? null) ? $row['sources'] : []; ?>
      <div class="sources"><strong>Schedule sources</strong>
        <?php if (!$sources): ?><p>No source available in the schedule.</p>
        <?php else: foreach ($sources as $source): ?>
          <p><?= esc((string) ($source['label'] ?? 'Source')) ?> · <?= esc((string) ($source['language'] ?? '')) ?><br>
          <span class="source-url"><?= esc((string) ($source['iframe_url'] ?? 'No link')) ?></span></p>
          <?php $urlParts = parse_url((string) ($source['iframe_url'] ?? ''));
          parse_str((string) ($urlParts['query'] ?? ''), $sourceQuery);
          $sourceId = (string) ($sourceQuery['id'] ?? '');
          if (($urlParts['scheme'] ?? '') === 'https' && ($urlParts['host'] ?? '') === 's3.vertex.st' && ($urlParts['path'] ?? '') === '/ch' && preg_match('/^[1-9][0-9]{0,6}$/D', $sourceId)): ?>
            <a class="quiet-link" href="?tab=<?= esc($view) ?>&amp;inspect=match:<?= esc($sourceId) ?>">Check current HLS link</a>
          <?php endif; ?>
        <?php endforeach; endif; ?>
        <?php if (!empty($row['player'])): ?><small>Reported status: <?= esc((string) ($row['player']['status'] ?? 'not checked')) ?> · checked: <?= esc((string) ($row['player']['checked_at'] ?? 'no date')) ?>. This status does not guarantee playback.</small><?php endif; ?>
        <?php if (str_starts_with((string) $id, 'tvf90:')): ?><a class="quiet-link" href="?tab=<?= esc($view) ?>&amp;inspect=tvf:<?= esc(substr((string) $id, 6)) ?>">Check current links</a><?php endif; ?>
      </div>
    <?php else: ?>
      <div class="sources"><strong>Provider sources</strong>
        <p><?= !empty($o['url']) ? 'Custom link active (see below).' : 'No custom link; the app retrieves provider servers when playback starts.' ?></p>
        <a class="quiet-link" href="?tab=<?= esc($view) ?>&amp;inspect=channel:<?= esc((string) $id) ?>">Check current links</a>
        <small>Links may expire. Looking them up does not verify playback.</small>
      </div>
    <?php endif; ?>
    <?php if ($open && $inspectRows): ?>
      <div class="sources"><strong>Current links</strong>
        <?php foreach ($inspectRows as $s): ?><p><?= esc($s['label']) ?><br><span class="source-url"><?= esc($s['url']) ?></span></p><?php endforeach; ?>
      </div>
    <?php endif; ?>
    <form method="post" action="?tab=<?= esc($view) ?>">
      <input type="hidden" name="csrf" value="<?= esc($csrf) ?>">
      <input type="hidden" name="action" value="manage">
      <input type="hidden" name="id" value="<?= esc((string) $id) ?>">
      <label>Name<input type="text" name="title" value="<?= esc($title) ?>" maxlength="200" required></label>
      <label><?= $view === 'channels' ? 'Category' : 'League' ?><input type="text" name="group" value="<?= esc($group) ?>" maxlength="100" required></label>
      <?php if ($view === 'matches'): ?>
        <label>Merge channels into this match
          <select name="channel_ids[]" class="channel-links" multiple size="6" aria-label="Linked channels">
            <?php $chosen = array_flip($o['channel_ids'] ?? []);
            foreach ($linkable as $channelId => $label): ?>
              <option value="<?= esc((string) $channelId) ?>" <?= isset($chosen[$channelId]) ? 'selected' : '' ?>><?= esc($label) ?></option>
            <?php endforeach; ?>
          </select>
        </label>
        <small>Hold Ctrl or Cmd to select several. Schedule sources are retained.</small>
      <?php else: ?>
        <label>Optional HLS (.m3u8) or DASH (.mpd) link<input type="url" name="url" value="<?= esc((string) ($o['url'] ?? '')) ?>" maxlength="4096" placeholder="https://"></label>
        <label>Format<select name="type"><option value="hls" <?= ($o['type'] ?? 'hls') === 'hls' ? 'selected' : '' ?>>HLS / M3U8</option><option value="dash" <?= ($o['type'] ?? '') === 'dash' ? 'selected' : '' ?>>DASH / MPD</option></select></label>
      <?php endif; ?>
      <div class="actions">
        <label class="check"><input type="checkbox" name="hidden" value="1" <?= !empty($o['hidden']) ? 'checked' : '' ?>> Hide in app</label>
        <button>Save</button>
        <button class="secondary" name="reset" value="1">Restore original</button>
      </div>
    </form>
  </details>
  <?php endforeach; ?>
</section>
