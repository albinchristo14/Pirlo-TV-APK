// Server 4 · DaddyLive. Fetch-only provider: the public schedule homepage,
// the 24/7 channels page and the HDM1 player pages all resolve over plain
// HTTPS, so this runs from GitHub Actions runners with no browser. Endpoint
// layout follows what the live-sport-plugin project probes; the parsing,
// validation and publishing below are our own.
import { createHash } from 'node:crypto';

const base = process.env.DADDYLIVE_BASE || 'https://thedaddy.li';
const slugMapUrl = process.env.DADDYLIVE_SLUGS_URL ||
  'https://raw.githubusercontent.com/rajhodedara/live-sport-plugin/main/src/data/hdm1_slugs.json';
const browserUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36';
const hdm1Origin = 'https://wideiptv.top/';
const deadHosts = new Set(['ksohls.ru', 'www.ksohls.ru']);

const id = (parts) => 's4-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

function clean(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function stripEmojis(value) {
  return clean(clean(value).replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]/gu, ''));
}

function decodeEntities(value) {
  return value.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

const durations = {
  cricket: 8 * 3600000, mma: 6 * 3600000, fighting: 6 * 3600000, boxing: 5 * 3600000,
  motorsport: 4 * 3600000, american_football: 4 * 3600000, baseball: 3.5 * 3600000,
  basketball: 3 * 3600000, tennis: 4 * 3600000, golf: 6 * 3600000, football: 2.5 * 3600000,
  rugby: 2.5 * 3600000, hockey: 3 * 3600000, darts: 4 * 3600000,
};

const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function dayTimestamp(dayHeader) {
  const match = /(\d{1,2})\s*[a-z]{0,3}\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{4})/i.exec(dayHeader);
  if (!match) return null;
  const month = months[match[2].slice(0, 3).toLowerCase()];
  return { year: Number(match[3]), month, day: Number(match[1]) };
}

function kickoff(day, time) {
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!day || !clock) return null;
  let stamp = Date.UTC(day.year, day.month, day.day, Number(clock[1]), Number(clock[2]));
  if (time < '06:00') stamp += 24 * 3600000;
  return new Date(stamp).toISOString();
}

function splitTitle(raw) {
  const title = stripEmojis(decodeEntities(raw));
  const idx = title.indexOf(' : ');
  if (idx > 0) return { league: title.slice(0, idx).trim(), title: title.slice(idx + 3).trim() };
  return { league: '', title };
}

export function parseSchedule(html) {
  const rows = [];
  const dayChunks = String(html).split('schedule__day">').slice(1);
  for (const chunk of dayChunks) {
    const header = clean(((/schedule__dayTitle">([^<]+)</.exec(chunk) || [])[1] || ''));
    const day = dayTimestamp(header);
    const catSlices = chunk.split('card__meta">').slice(1);
    for (const catSlice of catSlices) {
      const category = stripEmojis(decodeEntities(catSlice.slice(0, catSlice.indexOf('<'))));
      if (!category || /big brother/i.test(category)) continue;
      const eventSlices = catSlice.split('schedule__event">').slice(1);
      for (const eventSlice of eventSlices) {
        const time = clean((/schedule__time"[^>]*>([^<]+)</.exec(eventSlice) || [])[1] || '');
        const rawTitle = clean((/schedule__eventTitle">([^<]+)</.exec(eventSlice) || [])[1] || '');
        if (!rawTitle || !/^\d\d:\d\d$/.test(time)) continue;
        const channels = [...eventSlice.matchAll(/<a[^>]+href="[^"]*watch\.php\?id=(\d+)"[^>]*>([^<]*)<\/a>/gi)]
          .map((m) => ({ id: m[1], name: stripEmojis(decodeEntities(m[2] || '')) }))
          .filter((c) => c.id !== '00' && !/^event\s*[-_]?\s*(sd\s*[-_]?\s*)?(stream)?\b/i.test(c.name));
        if (!channels.length) continue;
        const starts_at = kickoff(day, time);
        if (!starts_at) continue;
        const { league, title } = splitTitle(rawTitle);
        if (!title || /kings xi punjab/i.test(league + ' ' + title)) continue;
        const key = (category + ' ' + league).toLowerCase();
        const sport = Object.keys(durations).find((s) => key.includes(s.replace('_', ' ')) || key.includes(s)) || '';
        const duration = durations[sport] || 3 * 3600000;
        const startMs = Date.parse(starts_at);
        rows.push({
          id: id(['event', title, starts_at, channels[0].id]),
          title: league ? `${league}: ${title}` : title,
          category: league || category || 'Sports',
          starts_at, ends_at: new Date(startMs + duration).toISOString(), kind: 'event',
          channelIds: channels,
        });
      }
    }
  }
  return rows;
}

export function parseChannels(html) {
  const rows = [];
  const seen = new Set();
  for (const m of String(html).matchAll(/href=["'](?:\/)?watch\.php\?id=(\d+)["'][\s\S]*?<div class="card__title">([^<]+)<\/div>/gi)) {
    const chId = m[1].trim();
    const name = stripEmojis(decodeEntities(m[2]));
    if (!chId || !name || seen.has(chId) || /18\+/.test(name)) continue;
    if (/^event\s*[-_]?\s*(sd\s*[-_]?\s*)?(stream)?\b/i.test(name)) continue;
    seen.add(chId);
    rows.push({ id: id(['channel', chId, name]), title: name, category: 'Live TV', kind: 'channel', channelIds: [{ id: chId, name }] });
  }
  return rows;
}

async function download(url, headers, fetchImpl) {
  const response = await (fetchImpl || fetch)(url, {
    headers: { 'User-Agent': browserUA, ...(headers || {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.text();
}

async function loadSlugMap(fetchImpl) {
  try {
    const response = await (fetchImpl || fetch)(slugMapUrl, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return {};
    const raw = await response.json();
    const map = {};
    for (const [channelId, slug] of Object.entries(raw || {})) {
      if (/^\d+$/.test(channelId) && /^[A-Za-z0-9]{1,64}$/.test(slug)) map[channelId] = slug;
    }
    return map;
  } catch {
    return {};
  }
}

function streamUrlOf(html) {
  const match = /streamUrl:\s*"((?:[^"\\]|\\.)*)"/.exec(html) ||
    /(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/i.exec(html);
  if (!match) return null;
  const url = match[1].replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\"/g, '"');
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && /\.m3u8(\?|$)/i.test(parsed.pathname + parsed.search)) return parsed.href;
  } catch { /* not a usable stream URL */ }
  return null;
}

async function mediaOk(playlistUrl, referer, fetchImpl) {
  const get = (url, range) => (fetchImpl || fetch)(url, {
    headers: { 'User-Agent': browserUA, Referer: referer, ...(range ? { Range: range } : {}) },
    signal: AbortSignal.timeout(12000),
  });
  const master = await get(playlistUrl);
  if (!master.ok) return false;
  const body = await master.text();
  if (!body.trimStart().startsWith('#EXTM3U')) return false;
  const lines = body.split(/\r?\n/).map((l) => l.trim());
  let variant = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const inf = lines[i];
      const next = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
      if (next && (inf.includes('RESOLUTION') || inf.includes('VIDEO') || !variant)) {
        variant = next;
        if (inf.includes('RESOLUTION') || inf.includes('VIDEO')) break;
      }
    }
  }
  const mediaUrl = new URL(variant || lines.find((l) => l && !l.startsWith('#')) || '', playlistUrl).href;
  const media = await get(mediaUrl);
  if (!media.ok) return false;
  const mediaBody = await media.text();
  if (!mediaBody.trimStart().startsWith('#EXTM3U')) return false;
  const segment = mediaBody.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  if (!segment) return false;
  try {
    const response = await (fetchImpl || fetch)(new URL(segment, mediaUrl), {
      headers: { 'User-Agent': browserUA, Referer: referer, Range: 'bytes=0-2047' },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok && response.status !== 206) {
      await response.body?.cancel?.();
      return false;
    }
    const type = response.headers.get('content-type') ?? '';
    if (/text\/html|application\/json/iu.test(type)) {
      await response.body?.cancel?.();
      return false;
    }
    if (!response.body?.getReader) return true;
    const reader = response.body.getReader();
    const { value } = await reader.read();
    await reader.cancel().catch(() => {});
    if (!value?.length) return false;
    const head = new TextDecoder().decode(value.subarray(0, 64)).trimStart();
    return value[0] === 0x89 || value[0] === 0x47 ||
      String.fromCharCode(...value.subarray(4, 8)) === 'ftyp' ||
      !/^<!doctype|^<html/iu.test(head);
  } catch {
    return false;
  }
}

async function resolveSlugChannel(slug, fetchImpl) {
  const pageUrl = 'https://wideiptv.top/player/' + slug;
  const html = await download(pageUrl, { Referer: hdm1Origin }, fetchImpl);
  const url = streamUrlOf(html);
  if (!url) return null;
  if (!await mediaOk(url, hdm1Origin, fetchImpl)) return null;
  return { url, format: 'hls', headers: { Referer: hdm1Origin, 'User-Agent': browserUA } };
}

async function resolveFolderChannel(channelId, fetchImpl) {
  const playerUrl = `${base}/player/stream-${channelId}.php`;
  let html;
  try {
    html = await download(playerUrl, { Referer: base + '/' }, fetchImpl);
  } catch {
    return null;
  }
  const iframes = [...html.matchAll(/<iframe[^>]+src=["']?([^"'\s>]+)["']?/gi)].map((m) => m[1])
    .map((raw) => {
      if (raw.startsWith('//')) return 'https:' + raw;
      if (raw.startsWith('/')) return new URL(raw, playerUrl).href;
      return raw;
    })
    .filter((u) => {
      try {
        const host = new URL(u).hostname.toLowerCase();
        return !deadHosts.has(host) && !/daddyliveplayer\.st/i.test(host);
      } catch { return false; }
    });
  for (const iframeUrl of iframes.slice(0, 3)) {
    try {
      const embed = await download(iframeUrl, { Referer: playerUrl }, fetchImpl);
      let url = streamUrlOf(embed);
      if (!url) {
        const phpRef = /api\/player\.php\?id=\d+|player\.php\?[^"'\s]*[?&]id=\d+/i.exec(embed);
        if (phpRef) {
          const apiUrl = new URL(phpRef[0], iframeUrl).href;
          try {
            const apiBody = await download(apiUrl, { Referer: iframeUrl, Accept: 'application/json' }, fetchImpl);
            const target = (JSON.parse(apiBody).url) || null;
            if (target && /^https?:\/\//i.test(target)) {
              const nested = await download(target, { Referer: iframeUrl }, fetchImpl);
              url = streamUrlOf(nested);
            }
          } catch { /* keep looking at the next iframe */ }
        }
      }
      if (!url) continue;
      const referer = new URL(iframeUrl).origin + '/';
      if (!await mediaOk(url, referer, fetchImpl)) continue;
      return { url, format: 'hls', headers: { Referer: referer, 'User-Agent': browserUA } };
    } catch { /* a single bad iframe must not stop the other candidates */ }
  }
  return null;
}

async function resolveAll(items, slugs, fetchImpl, concurrency = 8, folders = false) {
  const pending = [...items];
  const out = new Map();
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length || 1) }, async () => {
    while (pending.length) {
      const item = pending.shift();
      let route = null;
      const ordered = [...item.channelIds].sort((a, b) => Number(Boolean(slugs[b.id]) - Boolean(slugs[a.id])));
      for (const channel of ordered) {
        const slug = slugs[channel.id];
        try {
          if (slug) route = await resolveSlugChannel(slug, fetchImpl);
          else if (folders) route = await resolveFolderChannel(channel.id, fetchImpl);
        } catch (error) {
          console.error(`[daddylive] resolve failed for ${channel.name || channel.id}: ${error.message}`);
        }
        if (route) {
          route.label = channel.name || item.title;
          break;
        }
      }
      out.set(item.id, route);
    }
  }));
  return out;
}

export async function refreshDaddyLive(options = {}) {
  const provider = 's4';
  try {
    const fetchImpl = options.fetchImpl || fetch;
    const [schedule, channels, slugs] = await Promise.all([
      download(base + '/', null, fetchImpl).then(parseSchedule, () => []),
      download(base + '/24-7-channels.php', null, fetchImpl).then(parseChannels, () => []),
      loadSlugMap(fetchImpl),
    ]);
    const now = Date.now();
    const liveEvents = schedule.filter((e) => Date.parse(e.ends_at) > now);
    const dueEvents = liveEvents.filter((e) => Date.parse(e.starts_at) <= now + 15 * 60000);
    const dueRoutes = await resolveAll(dueEvents, slugs, fetchImpl, 8, true);
    const channelRoutes = await resolveAll(channels, slugs, fetchImpl, 10, false);
    const out = [];
    for (const event of liveEvents) {
      if (!dueEvents.includes(event)) {
        out.push({ ...event, routes: [] });
        continue;
      }
      const route = dueRoutes.get(event.id);
      if (!route) continue;
      out.push({ ...event, routes: [{ ...route, label: route.label.slice(0, 80) }] });
    }
    for (const channel of channels) {
      const route = channelRoutes.get(channel.id);
      if (!route) continue;
      out.push({ ...channel, starts_at: '', ends_at: '', routes: [{ ...route, label: route.label.slice(0, 80) }] });
    }
    return { provider, events: out };
  } catch (error) {
    return { provider, events: [], error: 'DaddyLive unavailable. ' + String(error?.message || error).slice(0, 120) };
  }
}