// Server 3 · TimStreams. Fetch-only provider: the schedule API, the embed
// ticket exchange and the playlist checks below all run over plain HTTPS,
// so this works from GitHub Actions runners and needs no browser. The
// parsing and ticket logic are ported from the TVF90 timstreams integration.
import { createHash } from 'node:crypto';

const timstreamsBase = process.env.TIMSTREAMS_API_BASE || 'https://tim-streams.com';
const ticketBase = (process.env.TIMSTREAMS_TICKET_BASE || 'https://tims-001.servehttp.com').replace(/\/$/, '');
const browserUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const siteTimeZone = 'America/New_York';

const id = (parts) => 's3-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

function clean(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function timeZoneOffset(timeZone, date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day),
    Number(values.hour), Number(values.minute), Number(values.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

export function timstreamsStart(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/u.exec(value.trim());
  if (match) {
    const [, year, month, day, hour, minute, second = '0'] = match;
    const guess = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
    let utc = guess - timeZoneOffset(siteTimeZone, new Date(guess));
    utc = guess - timeZoneOffset(siteTimeZone, new Date(utc));
    const timestamp = new Date(utc);
    return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function genreLabel(genres, rawGenre) {
  if (Array.isArray(genres)) {
    const matched = genres.find((genre) => genre && genre.id === rawGenre);
    if (matched?.name) return clean(matched.name);
  } else if (rawGenre && typeof rawGenre === 'object') {
    return clean(rawGenre.name ?? rawGenre.title ?? '');
  } else if (genres && typeof genres === 'object') {
    const entry = genres[String(rawGenre)];
    return clean(entry?.name ?? entry ?? '');
  }
  return clean(typeof rawGenre === 'string' ? rawGenre : '');
}

function embedsOf(streams, fallbackName) {
  const embeds = [];
  const seen = new Set();
  for (const stream of Array.isArray(streams) ? streams : []) {
    if (!stream || typeof stream !== 'object' || stream.vip) continue;
    const url = clean(stream.url);
    if (!/^https:\/\//iu.test(url) || seen.has(url)) continue;
    seen.add(url);
    const label = clean(stream.name);
    embeds.push({ name: /tim\s*streams/iu.test(label) ? '' : label || fallbackName, url });
  }
  return embeds;
}

function parseEvents(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Unexpected TimStreams events format');
  if (raw.events != null && !Array.isArray(raw.events)) throw new Error('Unexpected TimStreams events format');
  const rows = [];
  for (const [index, event] of (raw.events ?? []).entries()) {
    if (!event || typeof event !== 'object') continue;
    const contest = clean(event.name);
    if (!contest) continue;
    const league = genreLabel(raw.genres, event.genre);
    const embeds = embedsOf(event.streams, contest);
    if (!embeds.length) continue;
    const startsAt = timstreamsStart(event.time);
    const startMs = Date.parse(startsAt ?? '');
    if (Number.isFinite(startMs) && Date.now() - startMs > 12 * 60 * 60_000) continue;
    const endsAt = Number.isFinite(startMs)
      ? new Date(Math.max(startMs + 4 * 60 * 60_000, Date.now() + 60 * 60_000)).toISOString()
      : null;
    rows.push({
      id: id(['event', clean(event.url) || String(index), contest, startsAt]),
      title: league ? `${league}: ${contest}` : contest,
      category: league || 'Sports',
      starts_at: startsAt, ends_at: endsAt, kind: 'event', embeds,
    });
  }
  return rows;
}

function parseChannels(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.channels)) {
    throw new Error('Unexpected TimStreams channels format');
  }
  const genres = new Map((Array.isArray(raw.genres) ? raw.genres : [])
    .filter((genre) => genre && genre.id != null).map((genre) => [genre.id, clean(genre.name)]));
  const rows = [];
  for (const channel of raw.channels) {
    if (!channel || typeof channel !== 'object' || channel.vip) continue;
    const name = clean(channel.name);
    if (!name) continue;
    const embeds = embedsOf(channel.streams, name);
    if (!embeds.length) continue;
    const slug = clean(channel.url).toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');
    rows.push({
      id: id(['channel', slug || name]),
      title: name,
      category: genres.get(channel.genre) || 'Live TV',
      starts_at: null, ends_at: null, kind: 'channel', embeds,
    });
  }
  if (raw.channels.length && !rows.length) throw new Error('TimStreams channels contain no recognizable channel records');
  return rows;
}

export function extractMetaContent(html, name) {
  if (typeof html !== 'string' || !name) return '';
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const first = new RegExp(`<meta\\b[^>]*\\bname\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']+)["']`, 'iu').exec(html);
  if (first) return first[1].trim();
  const second = new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*\\bname\\s*=\\s*["']${escaped}["']`, 'iu').exec(html);
  return second ? second[1].trim() : '';
}

export function decodeObfuscatedScript(html) {
  if (typeof html !== 'string') return null;
  const arrMatch = /var\s+\w+\s*=\s*\[([\d,\s]+)\]/u.exec(html);
  if (!arrMatch) return null;
  const arr = arrMatch[1].split(',').map(Number);
  const loopMatch = /String\.fromCharCode\(\s*\(+[^\^]+\^\s*(\w+)\s*\)\s*-\s*(\w+)\s*\+\s*256\s*\)\s*(?:%|&)\s*(?:256|255)\)/u.exec(html);
  if (!loopMatch) return null;
  const xorMatch = new RegExp(loopMatch[1] + '\\s*=\\s*(\\d+)', 'u').exec(html);
  const subMatch = new RegExp(loopMatch[2] + '\\s*=\\s*(\\d+)', 'u').exec(html);
  if (!xorMatch || !subMatch) return null;
  const xor = parseInt(xorMatch[1], 10);
  const sub = parseInt(subMatch[1], 10);
  let decoded = '';
  for (let i = 0; i < arr.length; i += 1) {
    decoded += String.fromCharCode(((arr[i] ^ xor) - sub + 256) % 256);
  }
  return decoded;
}

const playlistPattern = /https?:\/\/[^\x22\x27<>\s]+\.m3u8[^\x22\x27<>\s]*/u;

export function decryptTicket(bytes, tokenUrl) {
  if (!bytes || bytes.length <= 1) return null;
  const tk = tokenUrl.substring(tokenUrl.lastIndexOf('/') + 1);
  if (!tk) return null;
  const seed = bytes[0];
  let decrypted = '';
  for (let i = 1; i < bytes.length; i += 1) {
    decrypted += String.fromCharCode(bytes[i] ^ tk.charCodeAt((i - 1) % tk.length) ^ ((seed + i - 1) & 255));
  }
  return playlistPattern.exec(decrypted)?.[0] ?? null;
}

async function fetchAndDecryptToken(tokenUrl, embedUrl, fetchImpl) {
  const response = await fetchImpl(tokenUrl, {
    headers: { Referer: embedUrl, Origin: new URL(embedUrl).origin, 'User-Agent': browserUA },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel?.();
    return null;
  }
  return decryptTicket(new Uint8Array(await response.arrayBuffer()), tokenUrl);
}

async function segmentAlive(fetchImpl, playlistUrl, body, referer) {
  const segment = body.split(/\r?\n/u).map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
  if (!segment) return false;
  try {
    const response = await fetchImpl(new URL(segment, playlistUrl), {
      headers: { 'User-Agent': browserUA, Referer: referer, Range: 'bytes=0-2047' },
      signal: AbortSignal.timeout(10_000),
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

export function playlistStale(body, now = Date.now()) {
  const segments = String(body ?? '').split(/\r?\n/u).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  const stamp = /(\d{13}|\d{10})$/u.exec(segments.at(-1)?.split('/').at(-1) ?? '')?.[1];
  if (!stamp) return false;
  const ms = stamp.length === 13 ? Number(stamp) : Number(stamp) * 1000;
  return now - ms > 180_000;
}

async function validatePlaylist(fetchImpl, hlsUrl, referer) {
  const response = await fetchImpl(hlsUrl, {
    headers: { 'User-Agent': browserUA, Referer: referer },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel?.();
    return false;
  }
  const body = await response.text();
  if (!body.trimStart().startsWith('#EXTM3U')) return false;
  if (playlistStale(body)) return false;
  return segmentAlive(fetchImpl, hlsUrl, body, referer);
}

function playlistExpiry(hlsUrl) {
  const match = /\/(\d{10})\//u.exec(new URL(hlsUrl).pathname);
  const epoch = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch * 1000 : undefined;
}

export async function extractTimStreamsPlaylist(embedUrl, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(embedUrl, {
    headers: { 'User-Agent': browserUA, Referer: `${timstreamsBase}/` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel?.();
    return null;
  }
  const html = await response.text();
  let hlsUrl = null;
  const decoded = decodeObfuscatedScript(html);
  if (decoded) {
    hlsUrl = playlistPattern.exec(decoded)?.[0] ?? null;
    if (!hlsUrl) {
      const loadUrl = /loadStreamUrl\s*\(\s*["']([^"']+)["']/u.exec(decoded)?.[1];
      if (loadUrl) hlsUrl = await fetchAndDecryptToken(loadUrl, embedUrl, fetchImpl);
    }
  } else {
    const tokenUrl = extractMetaContent(html, 'tu') ||
      (extractMetaContent(html, 'tk') ? `${ticketBase}/p/${extractMetaContent(html, 'tk')}` : '');
    if (tokenUrl) hlsUrl = await fetchAndDecryptToken(tokenUrl, embedUrl, fetchImpl);
  }
  if (!hlsUrl) return null;
  const referer = new URL(embedUrl).origin;
  if (!await validatePlaylist(fetchImpl, hlsUrl, referer)) return null;
  return { name: null, hlsUrl, referer, expiresAt: playlistExpiry(hlsUrl) };
}

async function resolveEmbed(embed, fetchImpl) {
  try {
    const found = await extractTimStreamsPlaylist(embed.url, { fetchImpl });
    return found ? { ...found, name: embed.name } : null;
  } catch (error) {
    console.error(`[timstreams] embed resolution failed for ${embed.name}: ${error.message}`);
    return null;
  }
}

async function resolveAll(items, fetchImpl, concurrency = 8) {
  const pending = [...items];
  const out = new Map();
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length || 1) }, async () => {
    while (pending.length) {
      const item = pending.shift();
      const streams = [];
      for (const embed of item.embeds) {
        const found = await resolveEmbed(embed, fetchImpl);
        if (found && !streams.some((s) => s.hlsUrl === found.hlsUrl)) streams.push(found);
      }
      out.set(item.id, streams);
    }
  }));
  return out;
}

function toRoute(stream, label) {
  return {
    url: stream.hlsUrl, format: 'hls', label: (stream.name || label || 'Live').slice(0, 80),
    headers: { Referer: stream.referer, 'User-Agent': browserUA },
  };
}

async function loadPayloads(fetchImpl) {
  const load = async (url) => {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await fetchImpl(url, {
          headers: { 'User-Agent': browserUA, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
      }
    }
    throw lastError;
  };
  const [eventsRaw, channelsRaw] = await Promise.all([
    load(timstreamsBase + '/api/live-upcoming'),
    load(timstreamsBase + '/api/channels'),
  ]);
  return [eventsRaw, channelsRaw];
}

export async function refreshTimStreams(options = {}) {
  const provider = 's3';
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const [eventsRaw, channelsRaw] = await loadPayloads(fetchImpl);
    const events = parseEvents(eventsRaw);
    const channels = parseChannels(channelsRaw);
    const now = Date.now();
    const liveEvents = events.filter((e) => Date.parse(e.ends_at) > now);
    const dueEvents = liveEvents.filter((e) => !e.starts_at || Date.parse(e.starts_at) <= now + 15 * 60_000);
    const resolved = await resolveAll([...dueEvents, ...channels], fetchImpl);
    const out = [];
    for (const event of liveEvents) {
      const routes = (resolved.get(event.id) ?? []).map((s) => toRoute(s, event.title));
      if (event.kind === 'channel') {
        if (!routes.length) continue;
        out.push({ id: event.id, title: event.title, category: event.category, kind: 'channel', starts_at: '', ends_at: '', routes });
      } else if (dueEvents.includes(event)) {
        if (!routes.length) continue;
        out.push({ id: event.id, title: event.title, category: event.category, kind: 'event', starts_at: event.starts_at, ends_at: event.ends_at, routes });
      } else {
        out.push({ id: event.id, title: event.title, category: event.category, kind: 'event', starts_at: event.starts_at, ends_at: event.ends_at, routes: [] });
      }
    }
    for (const channel of channels) {
      if (out.some((e) => e.id === channel.id)) continue;
      const routes = (resolved.get(channel.id) ?? []).map((s) => toRoute(s, channel.title));
      if (!routes.length) continue;
      out.push({ id: channel.id, title: channel.title, category: channel.category, kind: 'channel', starts_at: '', ends_at: '', routes });
    }
    return { provider, events: out };
  } catch (error) {
    return { provider, events: [], error: 'TimStreams unavailable. ' + error.message.slice(0, 120) };
  }
}