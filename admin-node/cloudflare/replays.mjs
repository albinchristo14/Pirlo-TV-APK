// Pirlo TV replays backend, served from https://deportesx.live (the host the
// shipped app hardcodes). Replaces the retired VPS replay API with the same
// contract: GET /api/v1/replays lists full-match replays, and
// GET /api/v1/replays/:id/sources returns playable HLS/DASH/MP4 sources plus
// a deportesx_session cookie. The archive is scraped from soccerfull.net; every
// source below resolves over plain fetch with media-byte validation, so no
// browser and no media relay is needed for the families published here.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const SF = 'https://soccerfull.net';
const LIST_PAGES = [`${SF}/`, `${SF}/new/2`, `${SF}/new/3`];
const SOURCE_TTL = 6 * 3600000;

function clean(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function decodeEntities(value) {
  return String(value ?? '')
    .replace(/&amp;/giu, '&').replace(/&lt;/giu, '<').replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"').replace(/&(?:apos|#39|#x27);/giu, "'")
    .replace(/&#(\d+);/gu, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/\s+/gu, ' ').trim();
}

function b64ToBytes(value) {
  let b64 = String(value).replace(/-/g, '+').replace(/_/g, '/');
  b64 += '='.repeat((4 - (b64.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function absoluteUrl(value, base = SF) {
  if (!value) return '';
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function slugDate(slug) {
  const match = /(\d{2})-(\d{2})-(\d{4})/.exec(slug);
  if (!match) return '';
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(Date.parse(iso)) ? iso : '';
}

/** Archive cards from a soccerfull listing page. */
export function parseListing(html) {
  const cards = [];
  const seen = new Set();
  for (const match of String(html).matchAll(/<li class="item-movie">([\s\S]*?)<\/li>/gi)) {
    const block = match[1];
    const link = /<a\s+href="([^"]+)"[^>]*title="([^"]*)"/i.exec(block) ?? /<a\s+href="([^"]+)"/i.exec(block);
    if (!link) continue;
    let url;
    try {
      url = new URL(link[1], `${SF}/`);
    } catch {
      continue;
    }
    if (url.origin !== SF || url.username || url.password || !url.pathname.endsWith('.html')) continue;
    const slug = url.pathname.replace(/^\//, '');
    if (seen.has(slug)) continue;
    seen.add(slug);
    let title = decodeEntities(link[2] ?? '');
    if (!title) title = decodeEntities(/<div class="title-movie"><h3>([^<]+)<\/h3>/i.exec(block)?.[1] ?? '');
    if (!title) title = slug.replace(/-\d+\.html$/, '').replace(/-/gu, ' ');
    if (/\blive\b/i.test(title)) continue;
    const league = decodeEntities(/<span class="code[^"]*">([^<]+)<\/span>/i.exec(block)?.[1] ?? '').slice(0, 60);
    const numeric = slug.match(/-(\d+)\.html$/)?.[1];
    const id = numeric ? `sf-${numeric}` : 'sf-' + slug.replace(/\.html$/, '').replace(/[^A-Za-z0-9_-]/gu, '').slice(0, 60);
    cards.push({ id, title: title.slice(0, 160), league, played_on: slugDate(slug), match_url: `${SF}/${slug}` });
  }
  return cards;
}

/** Server buttons (?sid=) plus the default iframe from a match page. */
export function parseMatchServers(html) {
  const servers = [];
  const seen = new Set();
  for (const match of String(html).matchAll(/<a\s+[^>]*href=["'][^"']*[?&]sid=([A-Za-z0-9_-]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const sid = match[1];
    const label = clean(match[2].replace(/<[^>]+>/g, ''));
    if (/\blive\b/i.test(label) || /highlight/i.test(label) || seen.has(sid)) continue;
    seen.add(sid);
    servers.push({ sid, label: label || 'Full Match' });
  }
  const iframe = /<iframe[^>]+src=["']\/play\/([A-Za-z0-9_-]+)["']/i.exec(String(html)) ?? /"embedUrl":\s*"[^"]*\/play\/([A-Za-z0-9_-]+)"/i.exec(String(html));
  if (iframe && !seen.has(iframe[1])) servers.unshift({ sid: iframe[1], label: 'Full Match' });
  return servers;
}

export function partFromLabel(label) {
  const text = String(label ?? '');
  if (/highlight/iu.test(text)) return null;
  if (/^1st/iu.test(text)) return 'first-half';
  if (/^2nd/iu.test(text)) return 'second-half';
  if (/full\s*match/iu.test(text)) return 'full';
  return 'full';
}

/** Classify a /play/<sid> page into a resolver family. */
export function parsePlayPage(html) {
  const text = String(html);
  const self = /const\s+mediaSource\s*=\s*"([^"]+)"/u.exec(text);
  if (self) {
    const url = absoluteUrl(self[1].replace(/\\\//gu, '/'));
    if (url && new URL(url).origin === new URL(SF).origin) return { kind: 'self', url };
  }
  const direct = /(?:source|m3u8Url|file|streamUrl)\s*[:=]\s*["']([^"']+)["']/iu.exec(text)
    ?? /["']((?:https?:)?\/\/?\/[^\s"']+\.(?:m3u8|txt)(?:\?[^\s"']*)?)["']/iu.exec(text);
  if (direct) {
    const url = absoluteUrl(direct[1].replace(/\\\//gu, '/').replace(/\\/gu, '').trim());
    if (url && /\.m3u8|\.txt|\/vod\//iu.test(url)) {
      return new URL(url).origin === new URL(SF).origin
        ? { kind: 'self', url }
        : { kind: 'direct-hls', url };
    }
  }
  const iframe = /<iframe[^>]+src=["']([^"']+)["']/iu.exec(text);
  if (!iframe) return null;
  const src = iframe[1];
  if (/embed\.st/iu.test(src) || /\blive\b/iu.test(src)) return null;
  if (/\.mp4(?:$|\?)/iu.test(src)) return { kind: 'direct-mp4', url: absoluteUrl(src) };
  if (/\.m3u8(?:$|\?)/iu.test(src)) return { kind: 'direct-hls', url: absoluteUrl(src) };
  const ok = /ok\.ru\/(?:videoembed|video)\/(\d+)/iu.exec(src);
  if (ok) return { kind: 'okru', videoId: ok[1] };
  if (/hgcloud|audinifer|vibuxer|hanerix/iu.test(src)) return { kind: 'hgcloud', url: src };
  if (/vixeo\.io/iu.test(src)) return { kind: 'vixeo', url: src };
  if (/vidaraa\.cc|gbsagbo\.com/iu.test(src)) return { kind: 'vidara', url: src };
  if (/byse|filemoon/iu.test(src)) return { kind: 'byse', url: src };
  return null;
}

async function fetchText(url, { method = 'GET', headers = {}, body, timeout = 12000 } = {}) {
  const response = await fetch(url, {
    method, body, headers: { 'User-Agent': UA, ...headers },
    redirect: 'follow', signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.text();
}

/** OK.ru videoembed page -> best MP4 and HLS manifest. */
export function okStreamsFromHtml(html) {
  const options = /data-options="([^"]+)"/iu.exec(html) ?? /data-options='([^']+)'/iu.exec(html);
  if (!options) return null;
  let parsed;
  try {
    parsed = JSON.parse(options[1].replace(/&quot;/gu, '"').replace(/&amp;/gu, '&'));
  } catch {
    return null;
  }
  let meta = parsed?.flashvars?.metadata;
  if (typeof meta === 'string') {
    try {
      meta = JSON.parse(meta);
    } catch {
      return null;
    }
  }
  if (!meta) return null;
  const weight = { full: 1080, '1080p': 1080, hd: 720, '720p': 720, sd: 480, '480p': 480, low: 360, lowest: 240, mobile: 144 };
  const quality = { full: '1080p', hd: '720p', sd: '480p', low: '360p', lowest: '240p', mobile: '144p' };
  const videos = (Array.isArray(meta.videos) ? meta.videos : []).filter((v) => v?.url);
  videos.sort((a, b) => (weight[b.name] || 0) - (weight[a.name] || 0));
  const best = videos[0];
  return {
    hls: typeof meta.hlsManifestUrl === 'string' && meta.hlsManifestUrl.startsWith('http') ? meta.hlsManifestUrl : null,
    mp4: best ? { url: best.url, quality: quality[best.name] || best.name || '1080p' } : null,
  };
}

async function resolveOkRu(videoId) {
  const html = await fetchText(`https://ok.ru/videoembed/${videoId}`, { headers: { Referer: 'https://ok.ru/' } });
  const streams = okStreamsFromHtml(html);
  if (!streams) return [];
  const out = [];
  if (streams.hls) out.push({ url: streams.hls, type: 'hls', referer: 'https://ok.ru/', label: 'OK.ru' });
  if (streams.mp4) out.push({ url: streams.mp4.url, type: 'mp4', referer: 'https://ok.ru/', label: `OK.ru (${streams.mp4.quality})` });
  return out;
}

/** Vixeo hex-reversed source deobfuscation. */
export function decodeVixeoSource(source) {
  const hex = String(source ?? '').replaceAll('|', '');
  if (!hex || hex.length % 2) return null;
  let ascii = '';
  for (let i = 0; i < hex.length; i += 2) {
    const byte = parseInt(hex.slice(i, i + 2), 16);
    if (!Number.isFinite(byte)) return null;
    ascii += String.fromCharCode(byte);
  }
  const url = [...ascii].reverse().join('');
  return url.startsWith('http') ? url : null;
}

async function resolveVixeo(embedUrl) {
  const html = await fetchText(embedUrl, { headers: { Referer: `${SF}/` } });
  const config = /data-config=["']([^"']+)["']/iu.exec(html);
  if (!config) return [];
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(b64ToBytes(config[1])));
  } catch {
    return [];
  }
  const url = decodeVixeoSource(parsed?.source);
  return url ? [{ url, type: 'hls', label: 'Vixeo' }] : [];
}

async function resolveVidara(embedUrl) {
  let filecode;
  try {
    filecode = new URL(embedUrl).pathname.split('/').filter(Boolean).pop();
  } catch {
    return [];
  }
  if (!filecode) return [];
  const text = await fetchText('https://gbsagbo.com/api/stream', {
    method: 'POST',
    headers: { Referer: `https://gbsagbo.com/e/${filecode}`, Origin: 'https://gbsagbo.com', 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ filecode, device: 'desktop', codecs: ['h264', 'aac'] }),
  });
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const url = typeof json?.streaming_url === 'string' ? json.streaming_url : null;
  return url && url.startsWith('http') ? [{ url, type: 'hls', label: 'Vidara' }] : [];
}

/** Minimal Dean Edwards packer substitution using string ops only (never eval). */
export function unpackPacker(src) {
  const call = /\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\('\|'\)/.exec(String(src));
  if (!call) return null;
  const radix = Number(call[2]);
  let count = Number(call[3]);
  const table = call[4].split('|');
  if (!Number.isInteger(radix) || !Number.isInteger(count) || radix < 2 || radix > 36 || count < 1 || count > 10000) return null;
  let payload = '';
  const raw = call[1];
  const BS = String.fromCharCode(92);
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    payload += c === BS && i + 1 < raw.length ? raw[(i += 1)] : c;
  }
  while (count-- > 0) {
    const word = count.toString(radix);
    if (table[count]) payload = payload.replace(new RegExp(`\\b${word}\\b`, 'g'), table[count]);
  }
  return payload;
}

export function hgLinksFromHtml(html) {
  const text = String(html);
  const signature = /function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*\w+\s*\)/u.exec(text);
  if (!signature) return null;
  const unpacked = unpackPacker(text.slice(Math.max(0, signature.index - 200), signature.index + 20000));
  if (!unpacked) return null;
  const links = /var\s+links\s*=\s*(\{[^;]+\});/u.exec(unpacked);
  if (!links) return null;
  try {
    return JSON.parse(links[1]);
  } catch {
    return null;
  }
}

async function resolveHgCloud(embedUrl) {
  const code = /\/e\/([a-zA-Z0-9_-]+)/u.exec(embedUrl)?.[1];
  if (!code) return [];
  const mirrors = ['hgcloud.to', 'audinifer.com', 'vibuxer.com', 'hanerix.com'];
  try {
    const host = new URL(embedUrl.startsWith('http') ? embedUrl : `https://${embedUrl}`).hostname;
    if (host && !mirrors.includes(host)) mirrors.unshift(host);
  } catch { /* keep the default mirrors */ }
  for (const host of mirrors) {
    try {
      const html = await fetchText(`https://${host}/e/${code}`, {
        headers: { Referer: host === 'hgcloud.to' ? `${SF}/` : 'https://hgcloud.to/' }, timeout: 8000,
      });
      const links = hgLinksFromHtml(html);
      // hls2 is the open mirror; hls4 is DRM-protected and never used.
      if (typeof links?.hls2 === 'string' && links.hls2.startsWith('http')) {
        return [{ url: links.hls2, type: 'hls', label: 'HGCloud' }];
      }
    } catch { /* try the next mirror */ }
  }
  return [];
}

async function aesGcmDecrypt(parts, ivB64, payloadB64) {
  const key = await crypto.subtle.importKey('raw', new Uint8Array(parts.flatMap((p) => [...b64ToBytes(p)])), 'AES-GCM', false, ['decrypt']);
  const payload = b64ToBytes(payloadB64);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(ivB64) }, key, payload);
  return JSON.parse(new TextDecoder().decode(plain));
}

/** Byse playback envelope: two key parts picked by version, AES-256-GCM. */
export async function decryptBysePlayback(playback) {
  if (!playback?.payload || !playback?.iv || !Array.isArray(playback.key_parts)) return null;
  try {
    const version = parseInt(playback.version, 10);
    let keyParts = playback.key_parts;
    if (Number.isInteger(version) && version >= 1 && version <= 20) {
      const first = playback.key_parts[version - 1];
      const second = playback.key_parts[(31 - version) - 1];
      if (first && second) keyParts = [first, second];
    }
    return await aesGcmDecrypt(keyParts, playback.iv, playback.payload);
  } catch {
    return null;
  }
}

async function resolveByse(embedUrl) {
  let host;
  let code;
  try {
    const url = new URL(embedUrl);
    host = url.hostname;
    const parts = url.pathname.split('/').filter(Boolean);
    const eIndex = parts.indexOf('e');
    code = (eIndex >= 0 && parts[eIndex + 1]) || parts[parts.length - 1];
  } catch {
    return [];
  }
  if (!host || !code) return [];
  const text = await fetchText(`https://${host}/api/videos/${code}/`, {
    headers: { Referer: `https://${host}/e/${code}`, Origin: `https://${host}`, Accept: 'application/json, text/plain, */*' },
  });
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const decrypted = await decryptBysePlayback(json?.playback);
  if (!Array.isArray(decrypted?.sources)) return [];
  // SprintCDN tokens are IP/ASN-bound to the minting server and fail elsewhere.
  const valid = decrypted.sources.filter((s) => s?.url && !s.url.includes('sprintcdn'));
  const best = valid.find((s) => s.label === '1080p') || valid[0];
  if (!best) return [];
  return [{ url: best.url, type: 'hls', referer: `https://${host}/`, origin: `https://${host}`, label: best.label || 'Byse' }];
}

function mediaBytes(value) {
  if (!value?.length) return false;
  if (value[0] === 0x89 || value[0] === 0x47) return true;
  if (String.fromCharCode(...value.subarray(4, 8)) === 'ftyp') return true;
  const head = new TextDecoder().decode(value.subarray(0, 64)).trimStart();
  return !/^<!doctype|^<html/iu.test(head);
}

async function checkHls(url, referer) {
  const get = (target, range) => fetch(target, {
    headers: { 'User-Agent': UA, Referer: referer, ...(range ? { Range: range } : {}) },
    signal: AbortSignal.timeout(12000),
  });
  const master = await get(url);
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
  const mediaUrl = new URL(variant || lines.find((l) => l && !l.startsWith('#')) || '', url).href;
  const media = await get(mediaUrl);
  if (!media.ok) return false;
  const mediaBody = await media.text();
  if (!mediaBody.trimStart().startsWith('#EXTM3U')) {
    // Disguised single-file media (TikTok GIF-TS): scan a head chunk for a TS run.
    try {
      const res = await get(mediaUrl, 'bytes=0-65535');
      if (!res.ok && res.status !== 206) return false;
      return extractTsRun(new Uint8Array(await res.arrayBuffer())) !== null;
    } catch {
      return false;
    }
  }
  const segment = mediaBody.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  if (!segment) return false;
  try {
    const res = await get(new URL(segment, mediaUrl), 'bytes=0-2047');
    if (!res.ok && res.status !== 206) return false;
    if (/text\/html|application\/json/iu.test(res.headers.get('content-type') ?? '')) return false;
    return mediaBytes(new Uint8Array(await res.arrayBuffer()));
  } catch {
    return false;
  }
}

async function checkMp4(url, referer) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: referer, Range: 'bytes=0-2047' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok && res.status !== 206) return false;
    if (/text\/html/iu.test(res.headers.get('content-type') ?? '')) return false;
    return mediaBytes(new Uint8Array(await res.arrayBuffer()));
  } catch {
    return false;
  }
}

async function resolvePlayPage(playUrl, matchUrl) {
  const html = await fetchText(playUrl, { headers: { Referer: matchUrl } });
  const info = parsePlayPage(html);
  if (!info || info.kind === 'self') return [];
  switch (info.kind) {
    // Self-hosted TikTok GIF-TS segments need a pixel-decoding relay (v2);
    // publish only direct third-party streams in v1.
    case 'self': return [];
    case 'direct-hls': return [{ url: info.url, type: 'hls', referer: `${SF}/`, label: 'SoccerFull' }];
    case 'direct-mp4': return [{ url: info.url, type: 'mp4', referer: `${SF}/`, label: 'SoccerFull' }];
    case 'okru': return resolveOkRu(info.videoId);
    case 'vixeo': return resolveVixeo(info.url);
    case 'vidara': return resolveVidara(info.url);
    case 'hgcloud': return resolveHgCloud(info.url);
    case 'byse': return resolveByse(info.url);
    default: return [];
  }
}

/** Resolve one replay's watchable sources (validated, direct URLs only). */
export async function resolveReplaySources(matchUrl) {
  const matchHtml = await fetchText(matchUrl, { headers: { Referer: `${SF}/` } });
  const servers = parseMatchServers(matchHtml).slice(0, 4);
  const pending = [...servers];
  const found = [];
  await Promise.all(Array.from({ length: Math.min(2, pending.length || 1) }, async () => {
    while (pending.length) {
      const server = pending.shift();
      const part = partFromLabel(server.label);
      if (!part) continue;
      try {
        for (const stream of await resolvePlayPage(`${SF}/play/${server.sid}`, matchUrl)) {
          const referer = stream.referer || `${SF}/`;
          const ok = stream.type === 'mp4'
            ? await checkMp4(stream.url, referer)
            : await checkHls(stream.url, referer);
          if (!ok) continue;
          const label = `${server.label || stream.label || 'Replay'}`.slice(0, 80);
          if (found.some((s) => s.url === stream.url)) continue;
          found.push({
            label, part, type: stream.type, url: stream.url,
            ...(stream.referer ? { headers: { Referer: stream.referer, ...(stream.origin ? { Origin: stream.origin } : {}), 'User-Agent': UA } } : {}),
          });
        }
      } catch { /* one bad server must not stop the others */ }
    }
  }));
  const parts = new Set(found.map((s) => s.part));
  if (!found.length || (!parts.has('full') && !(parts.has('first-half') && parts.has('second-half')))) return [];
  return found;
}

const statement = (env, sql, ...params) => env.DB.prepare(sql).bind(...params);

async function dbAll(env, sql, ...params) {
  return (await statement(env, sql, ...params).all()).results || [];
}

function publicOrigin(request) {
  return new URL(request.url).origin;
}

function replayRow(origin, row) {
  return {
    id: row.id, title: row.title, league: row.league || '', played_on: row.played_on || '',
    sources_url: `${origin}/api/v1/replays/${row.id}/sources`,
  };
}

async function readSources(env, replayId) {
  const now = Date.now();
  const rows = await dbAll(env, 'SELECT label,part,type,url,headers,expires_at FROM replay_sources WHERE replay_id=?', replayId);
  const fresh = rows.filter((r) => r.expires_at > now);
  return {
    fresh: fresh.length ? fresh : [],
    stale: rows.length && !fresh.length ? rows : [],
  };
}

async function storeSources(env, replayId, sources) {
  const expires = Date.now() + SOURCE_TTL;
  await statement(env, 'DELETE FROM replay_sources WHERE replay_id=?', replayId).run();
  for (const s of sources) {
    await statement(env, 'INSERT INTO replay_sources VALUES(?,?,?,?,?,?,?)',
      replayId, s.label, s.part, s.type, s.url, JSON.stringify(s.headers || {}), expires).run();
  }
}

async function sourcesResponse(env, origin, item, sources) {
  const body = {
    id: item.id,
    sources: sources.map((s) => ({ label: s.label, part: s.part, type: s.type, url: s.url })),
  };
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function scrapeListing(env) {
  let added = 0;
  const seen = new Set();
  for (const page of LIST_PAGES) {
    let cards = [];
    try {
      cards = parseListing(await fetchText(page, {}));
    } catch {
      continue;
    }
    for (const card of cards) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      const existing = await statement(env, 'SELECT id FROM replay_items WHERE id=?', card.id).first();
      if (!existing) {
        await statement(env, 'INSERT INTO replay_items VALUES(?,?,?,?,?)',
          card.id, card.title, card.league, card.played_on, card.match_url, Date.now()).run();
        added += 1;
      } else {
        await statement(env, 'UPDATE replay_items SET title=?,league=?,played_on=?,match_url=? WHERE id=?',
          card.title, card.league, card.played_on, card.match_url, card.id).run();
      }
    }
  }
  return added;
}

async function refreshStaleSources(env, limit = 8) {
  const rows = await dbAll(env, `SELECT i.id,i.match_url FROM replay_items i LEFT JOIN
    (SELECT replay_id,MAX(expires_at) AS fresh FROM replay_sources GROUP BY replay_id) s
    ON s.replay_id=i.id WHERE s.fresh IS NULL OR s.fresh<? ORDER BY i.played_on DESC LIMIT ?`, Date.now() + 3600000, limit);
  let ok = 0;
  for (const row of rows) {
    try {
      const sources = await resolveReplaySources(row.match_url);
      if (sources.length) {
        await storeSources(env, row.id, sources);
        ok += 1;
      }
    } catch { /* next scheduled run retries */ }
  }
  return { checked: rows.length, refreshed: ok };
}

async function handleReplays(request, env) {
  const rows = await dbAll(env, 'SELECT id,title,league,played_on FROM replay_items ORDER BY CASE WHEN played_on IS NULL OR played_on='
    + "' THEN 1 ELSE 0 END, played_on DESC, title ASC");
  return Response.json({ replays: rows.map((r) => replayRow(publicOrigin(request), r)) }, { headers: { 'Cache-Control': 'no-store' } });
}

async function handleSources(request, env, replayId) {
  if (!/^[A-Za-z0-9_-]+$/.test(replayId)) return Response.json({ error: 'Replay not found' }, { status: 404 });
  const item = await statement(env, 'SELECT * FROM replay_items WHERE id=?', replayId).first();
  if (!item) return Response.json({ error: 'Replay not found' }, { status: 404 });
  const origin = publicOrigin(request);
  const { fresh, stale } = await readSources(env, replayId);
  if (fresh.length) {
    return sourcesResponse(env, origin, item, fresh.map((r) => ({ ...r, headers: JSON.parse(r.headers || '{}') })));
  }
  try {
    const sources = await resolveReplaySources(item.match_url);
    if (sources.length) {
      await storeSources(env, replayId, sources);
      return sourcesResponse(env, origin, item, sources);
    }
  } catch { /* fall through to stale-or-404 below */ }
  if (stale.length) {
    return sourcesResponse(env, origin, item, stale.map((r) => ({ ...r, headers: JSON.parse(r.headers || '{}') })));
  }
  return Response.json({ error: 'Replay sources unavailable' }, { status: 404 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (request.method === 'GET' && url.pathname === '/api/v1/replays') return handleReplays(request, env);
      const match = /^\/api\/v1\/replays\/([A-Za-z0-9_-]+)\/sources$/.exec(url.pathname);
      if (request.method === 'GET' && match) return handleSources(request, env, match[1]);
      return Response.json({ error: 'Not found' }, { status: 404 });
    } catch {
      return Response.json({ error: 'Unable to process this request.' }, { status: 500 });
    }
  },
  async scheduled(event, env) {
    await scrapeListing(env);
    await refreshStaleSources(env);
  },
};

export { scrapeListing, refreshStaleSources };
