import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseListing, parseMatchServers, partFromLabel, parsePlayPage,
  okStreamsFromHtml, decodeVixeoSource, unpackPacker, hgLinksFromHtml,
  resolveReplaySources,
} from './replays.mjs';

test('alphanumeric server ids and TikTok self-hosted exclusion', () => {
  const html = '<a href="/match.html?sid=r3059">1st DAZN2 SPAIN</a><iframe src="/play/r3060"></iframe>';
  const servers = parseMatchServers(html);
  assert.deepEqual(servers.map((s) => s.sid), ['r3060', 'r3059']);
  const tik = parsePlayPage('<script>const mediaSource = "/fmrpl/x_TIKTIKPX_finished.txt";</script>');
  assert.equal(tik.kind, 'self');
});

test('listing cards parse into app-compatible replay rows', () => {
  const html = `<ul><li class="item-movie"><a href="/crystal-palace-vs-arsenal-17384.html" title="Crystal Palace vs Arsenal"></a>` +
    `<span class="code">England Premier League</span><div class="title-movie"><h3>Crystal Palace vs Arsenal</h3></div></li>` +
    `<li class="item-movie"><a href="/live-tonight.html" title="Live Tonight"></a></li></ul>`;
  const rows = parseListing(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'sf-17384');
  assert.equal(rows[0].title, 'Crystal Palace vs Arsenal');
  assert.equal(rows[0].league, 'England Premier League');
  assert.equal(rows[0].played_on, '');
  assert.ok(/^[A-Za-z0-9_-]+$/.test(rows[0].id));
});

test('listing slug dates become played_on', () => {
  const html = `<li class="item-movie"><a href="/real-madrid-vs-barcelona-08-02-2026.html" title="Real Madrid vs Barcelona"></a></li>`;
  const rows = parseListing(html);
  assert.equal(rows[0].played_on, '2026-02-08');
});

test('match servers skip live buttons and keep the default iframe first', () => {
  const html = `<a href="/watch?v=1&sid=11">Full Match</a><a href="/watch?v=1&sid=12">1st Half</a>` +
    `<a href="/watch?v=1&sid=13">Live Now</a><a href="/watch?v=1&sid=11">Full Match</a>` +
    `<iframe src="/play/99"></iframe>`;
  const servers = parseMatchServers(html);
  assert.deepEqual(servers.map((s) => s.sid), ['99', '11', '12']);
  assert.equal(partFromLabel('1st Half'), 'first-half');
  assert.equal(partFromLabel('Full Match'), 'full');
  assert.equal(partFromLabel('Highlights'), null);
});

test('play pages classify into resolver families', () => {
  assert.equal(parsePlayPage('<script>const mediaSource = "/fmrpl/x_TIKTIKPX_finished.txt";</script>').kind, 'self');
  const xhost = parsePlayPage('<script>const mediaSource = "https://cdn.example.org/hls/a.m3u8";</script>');
  assert.equal(xhost.kind, 'direct-hls');
  assert.equal(xhost.url, 'https://cdn.example.org/hls/a.m3u8');
  assert.equal(parsePlayPage('<script>var src = "https://cdn.example.org/a/index.m3u8?x=1";</script>').kind, 'direct-hls');
  assert.equal(parsePlayPage('<video src="https://cdn.example.org/a.mp4"></video>'), null);
  assert.equal(parsePlayPage('<iframe src="https://cdn.example.org/a.mp4"></iframe>').kind, 'direct-mp4');
  assert.equal(parsePlayPage('<iframe src="https://ok.ru/videoembed/123456"></iframe>').kind, 'okru');
  assert.equal(parsePlayPage('<iframe src="https://vixeo.io/e/abc"></iframe>').kind, 'vixeo');
  assert.equal(parsePlayPage('<iframe src="https://gbsagbo.com/e/abc"></iframe>').kind, 'vidara');
  assert.equal(parsePlayPage('<iframe src="https://hgcloud.to/e/abc"></iframe>').kind, 'hgcloud');
  assert.equal(parsePlayPage('<iframe src="https://bysefhd.com/e/abc"></iframe>').kind, 'byse');
  assert.equal(parsePlayPage('<iframe src="https://embed.st/e/1"></iframe>'), null);
});

test('OK.ru metadata picks the best MP4 and HLS', () => {
  const meta = { videos: [{ name: 'sd', url: 'https://okcdn.example/sd.mp4' }, { name: 'full', url: 'https://okcdn.example/full.mp4' }], hlsManifestUrl: 'https://okcdn.example/master.m3u8' };
  const html = `<div data-options="{&quot;flashvars&quot;:{&quot;metadata&quot;:${JSON.stringify(meta).replace(/"/g, '&quot;')}}}"></div>`;
  const streams = okStreamsFromHtml(html);
  assert.equal(streams.hls, 'https://okcdn.example/master.m3u8');
  assert.equal(streams.mp4.url, 'https://okcdn.example/full.mp4');
});

test('Vixeo hex reversal decodes the source URL', () => {
  const url = 'https://cdn.example.org/stream/index.m3u8';
  const hex = [...Buffer.from([...url].reverse().join(''), 'utf8')].map((b) => b.toString(16).padStart(2, '0')).join('').replace(/(..)/g, '$1|').slice(0, -1);
  assert.equal(decodeVixeoSource(hex), url);
  assert.equal(decodeVixeoSource('zz'), null);
});

test('packer substitution unpacks without eval', () => {
  const table = ['alpha', 'beta'];
  const src = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0 1 0',2,2,'${table.join('|')}'.split('|'),0,{}))`;
  assert.equal(unpackPacker(src), 'alpha beta alpha');
  assert.equal(unpackPacker('var x = 1;'), null);
  const links = hgLinksFromHtml(`<script>eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('var 0={\\"1\\":\\"10\\"};',2,3,'links|hls2|https://cdn.example.org/x.m3u8'.split('|'),0,{}))</script>`);
  assert.equal(links.hls2, 'https://cdn.example.org/x.m3u8');
});

test('full match resolves to validated contract sources', async (t) => {
  const stream = 'https://cdn.example.org/sky/index.m3u8?token=abc';
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.endsWith('.html')) {
      return new Response('<a href="/watch?v=1&sid=42">Full Match</a>');
    }
    if (href.includes('/play/42')) return new Response(`<script>var src = "${stream}";</script>`);
    if (href.includes('index.m3u8')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nvideo.m3u8');
    if (href.includes('video.m3u8')) return new Response('#EXTM3U\n#EXTINF:6,\nseg-1.ts');
    if (href.includes('seg-1.ts')) return new Response(new Uint8Array([0x47, 1, 2, 3]));
    throw new Error('unexpected fetch ' + href);
  });
  const sources = await resolveReplaySources('https://soccerfull.net/match-1.html');
  assert.equal(sources.length, 1);
  assert.equal(sources[0].type, 'hls');
  assert.equal(sources[0].part, 'full');
  assert.ok(['hls', 'dash', 'mpd', 'mp4'].includes(sources[0].type));
  assert.ok(sources[0].url.startsWith('https://'));
});
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker, { scrapeListing } from './replays.mjs';

test('the first archive import and the public replay list work against the D1 schema', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('./replay-schema.sql', import.meta.url), 'utf8'));
  const env = { DB: { prepare: sql => ({ bind: (...args) => ({
    first: () => db.prepare(sql).get(...args),
    run: () => db.prepare(sql).run(...args),
    all: () => ({ results: db.prepare(sql).all(...args) }),
  }) }) } };
  t.mock.method(globalThis, 'fetch', async () => new Response(
    '<li class="item-movie"><a href="/match-42.html" title="Test match"></a></li>'
  ));
  assert.equal(await scrapeListing(env), 1);
  assert.equal(await scrapeListing(env), 0);
  const response = await worker.fetch(new Request('https://deportesx.live/api/v1/replays'), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).replays[0].sources_url, 'https://deportesx.live/api/v1/replays/sf-42/sources');
});
