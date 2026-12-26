// TVF90 Server 1 public playback feed. Keep provider URLs intact.
const hocaOrigin = 'https://gtazero.click';

export function hocaPage(channel) {
  return Number.isSafeInteger(channel) && channel >= 1 && channel <= 999
    ? `${hocaOrigin}/hlsspanich.php?stream=H${channel}` : null;
}

function hocaPlaylist(value, channel) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        (host !== 'candyshop.st' && !host.endsWith('.candyshop.st')) ||
        url.pathname !== `/live3/H${channel}/index.m3u8`) return null;
    const token = url.searchParams.get('st');
    const expires = Number(url.searchParams.get('e'));
    if (!token || !Number.isSafeInteger(expires) || expires <= 0) return null;
    return { hlsUrl: url.href, expiresAt: expires * 1000 };
  } catch {
    return null;
  }
}

export function extractHocaPlaylists(html, channel) {
  if (typeof html !== 'string' || !hocaPage(channel)) return [];
  const candidates = [...html.matchAll(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/giu)]
    .map(match => match[0].replaceAll('\\u0026', '&').replaceAll('&amp;', '&'))
    .map(value => hocaPlaylist(value, channel)).filter(Boolean);
  candidates.sort((a, b) => Number(new URL(a.hlsUrl).hostname !== 'candyshop.st') -
    Number(new URL(b.hlsUrl).hostname !== 'candyshop.st'));
  return [...new Map(candidates.map(candidate => [candidate.hlsUrl, candidate])).values()];
}

async function resolveChannel(channel) {
  const page = await fetch(hocaPage(channel), {signal: AbortSignal.timeout(10000)});
  if (!page.ok) return null;
  const options = extractHocaPlaylists(await page.text(), channel);
  for (const option of options) {
    if (option.expiresAt <= Date.now() + 60000) continue;
    try {
      const result = await fetch(option.hlsUrl, {signal: AbortSignal.timeout(7000)});
      if (!result.ok) continue;
      const playlist = await result.text();
      if (playlist.trimStart().startsWith('#EXTM3U') && playlist.includes('#EXTINF:') &&
          !playlist.includes('#EXT-X-ENDLIST')) return option;
    } catch {
      // A public mirror can be unavailable independently of the other options.
    }
  }
  return null;
}

export async function resolvePlayback(events) {
  const now = Date.now();
  const channels = new Set(events.filter(event => Date.parse(event.starts_at) <= now + 15 * 60000)
    .flatMap(event => event.channels.map(c => c.channel)));
  const pending = [...channels];
  const playback = {};
  async function checkNext() {
    while (pending.length) {
      const channel = pending.shift();
      try {
        const source = await resolveChannel(channel);
        if (source) playback[channel] = source;
      } catch {
        // Keep refreshing other channels when a provider request fails.
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(3, pending.length)}, checkNext));
  return playback;
}
