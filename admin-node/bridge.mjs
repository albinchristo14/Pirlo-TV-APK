import {DatabaseSync} from 'node:sqlite';
import {writeFileSync, renameSync, mkdirSync, rmSync, readFileSync, existsSync, chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {appListingId,adapterOf} from './catalog.mjs';

// The Pirlo app reads three artifacts: the raw feeds, overrides.json (RojaDirecta
// app-test) and the PHP admin config (state.sqlite behind /api.php). This bridge
// publishes the Node catalog's edits, merges and operations into those artifacts
// so the panel controls the shipped app without changing its contracts.
const OVERRIDES = process.env.PIRLO_OVERRIDES || '/www/wwwroot/admin.rojadirectaenvivo.biz/app-test/overrides.json';
const PHP_DB = process.env.PIRLO_PHP_DB || '/opt/pirlotv-admin/state.sqlite';

function pirloTarget(item) {
  const type = adapterOf(item.feed);
  if (item.feed !== type) return null;
  if (item.feed === 'manual') return null;
  if (item.kind === 'channel') {
    if (['dx-tv', 'eva', 'json-tv', 'json'].includes(type)) return {section: 'channels', id: item.id};
    return null;
  }
  if (type === 'dx-sport' || type === 'json-sport') return {section: 'matches', id: 'tvf90:' + item.id};
  if (type === 'strong') return {section: 'matches', id: item.id};
  return null;
}

// The earlier APK could also read hand-edited PHP overrides. Carry those
// entries forward only for built-in listings and only where the panel has no edit.
export function legacyCatalogRows(db, rows){
  let legacy;
  try { legacy=JSON.parse(readFileSync(OVERRIDES,'utf8')); }
  catch { return rows; }
  const items=new Map(db.list().map(item=>[item.key,item]));
  const eva=db.feeds().find(feed=>feed.feed==='eva');
  return rows.flatMap(row=>{
    if(!['strong','eva','dx-tv','dx-sport'].includes(row.sourceFeed))return [row];
    const item=items.get(row.key);
    const target=pirloTarget(item);
    if(!target||ownedByBridge(legacy,target.section,target.id))return [row];
    const edit=legacy[target.section]?.[target.id];
    if(!edit||typeof edit!=='object')return [row];
    if(!item.custom.includes('hidden')&&edit.hidden===true)return [];
    const title=edit[row.kind==='event'?'title':'name'];
    const category=edit[row.kind==='event'?'league':'category'];
    const updated={...row};
    if(typeof title==='string'&&!item.custom.includes('title'))updated.title=title;
    if(typeof category==='string'&&!item.custom.includes('category'))updated.category=category;
    if(row.kind==='channel'&&typeof edit.url==='string'&&!item.custom.includes('routes')&&!item.custom.includes('streams')){
      try{
        const url=new URL(edit.url);
        if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.hash)
          updated.routes=[{label:'Direct source',format:edit.type==='dash'||edit.type==='mpd'?'mpd':'hls',url:url.href}];
      }catch{/* Invalid old media URL: keep catalog routes. */}
    }
    if(eva&&row.kind==='event'&&!item.custom.includes('routes')&&!item.custom.includes('streams')&&Array.isArray(edit.channel_ids)){
      const links=edit.channel_ids.map(String).filter(id=>/^[1-9][0-9]{0,6}$/.test(id));
      updated.routes=[...row.routes,...links.map(id=>({label:'Channel '+id,format:'eva',url:new URL('/api/channels/'+id+'/play',eva.url).href}))];
    }
    return [updated];
  });
}

function withLock(file, action) {
  const lock = file + '.nodelock';
  const deadline = Date.now() + 4000;
  for (;;) {
    try { mkdirSync(lock); break; }
    catch (error) {
      if (error.code !== 'EEXIST' || Date.now() > deadline) throw Error('Could not lock ' + file);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60);
    }
  }
  try { return action(); }
  finally { rmSync(lock, {recursive: true, force: true}); }
}

function atomicJson(file, value) {
  const tmp = file + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  chmodSync(tmp, 0o644);
  renameSync(tmp, file);
}

export function syncCatalog(db) {
  // Local/test runs have no VPS artifacts; publishing is a no-op there.
  if (!existsSync(dirname(OVERRIDES))) return {matches: {}, channels: {}};
  const rules = db.mappings();
  const aliases = new Map(rules.filter(r => r.kind === 'league').map(r => [r.src, r.target]));
  const merged = new Set(rules.filter(r => r.kind === 'match').map(r => r.src));
  const baseOf = new Map(db.db.prepare('SELECT key, base FROM items').all()
    .map(r => [r.key, JSON.parse(r.base)]));
  const overrides = {matches: {}, channels: {}};
  for (const item of db.list()) {
    const target = pirloTarget(item);
    if (!target) continue;
    const base = baseOf.get(item.key) || {};
    const entry = {};
    const isChannel = target.section === 'channels';
    if (item.custom.includes('title')) entry[isChannel ? 'name' : 'title'] = item.title;
    const category = aliases.get(item.category) || item.category;
    if (item.custom.includes('category') || aliases.has(item.category)) {
      entry[isChannel ? 'category' : 'league'] = category;
    }
    if (item.hidden || item.deleted || merged.has(item.key)) entry.hidden = true;
    if (isChannel) {
      const custom = (item.routes || []).filter(r => !r.inherit && ['hls', 'mpd'].includes(r.format));
      const stream = custom[0] || (item.custom.includes('streams') ? item.streams[0] : null);
      if (stream) { entry.url = stream.url; entry.type = stream.format === 'mpd' ? 'dash' : 'hls'; }
    }
    if (Object.keys(entry).length) overrides[target.section][target.id] = entry;
  }
  withLock(OVERRIDES, () => {
    const current = existsSync(OVERRIDES) ? JSON.parse(readFileSync(OVERRIDES, 'utf8')) : {};
    // Preserve entries the bridge does not own (manual PHP edits for other ids).
    const next = {matches: {...(current.matches || {}), ...overrides.matches},
      channels: {...(current.channels || {}), ...overrides.channels}};
    for (const section of ['matches', 'channels']) {
      for (const id of Object.keys(next[section])) {
        if (!Object.hasOwn(overrides[section], id) && ownedByBridge(current, section, id)) delete next[section][id];
      }
    }
    atomicJson(OVERRIDES, next);
  });
  return overrides;
}

// Ids previously published by the bridge are tracked in a sidecar so removing an
// edit in the panel also removes the override, without touching manual PHP edits.
const OWNED = OVERRIDES + '.bridged';
function ownedByBridge(current, section, id) {
  try {
    const owned = JSON.parse(readFileSync(OWNED, 'utf8'));
    return (owned[section] || []).includes(id);
  } catch { return false; }
}
function rememberOwned(overrides) {
  atomicJson(OWNED, {matches: Object.keys(overrides.matches), channels: Object.keys(overrides.channels)});
}

export function syncSettings(ops, db) {
  if (!existsSync(PHP_DB)) return {};
  const s = ops.settings();
  // Until operations are saved in this panel, the PHP settings stay authoritative
  // (ad provider, featured picks and update rules configured there are preserved).
  if (!Object.keys(s).length) return {};
  const now = Date.now();
  const featured = db.list()
    .filter(r => r.kind === 'event' && r.featured && !r.hidden && !r.deleted && !r.missing)
    .map(r => ({r, target: {id: appListingId(r.key,r.kind)}}))
    .filter(x => x.r.expiresAt == null || x.r.expiresAt > now)
    .sort((a, b) => a.r.rank - b.r.rank);
  const rows = featured.map(x => ({
    id: x.target.id,
    until: new Date(x.r.expiresAt ?? (Number.isFinite(Date.parse(x.r.start)) ? Date.parse(x.r.start) + 4 * 3600000 : now + 4 * 3600000)).toISOString()
  }));
  const hero = featured[0]?.r || {};
  const origin = process.env.ORIGIN || 'https://admin.pirlotvapp.live';
  const heroDir = process.env.PIRLO_HERO_DIR || '/var/lib/pirlo-app/hero';
  const uploaded = kind => {
    for (const ext of ['jpg', 'png', 'webp']) {
      if (existsSync(heroDir + '/' + kind + '.' + ext)) return origin + '/hero/' + kind + '.' + ext;
    }
    return '';
  };
  const values = {
    ad_provider: s.admob ? 'admob' : (s.appodeal ? 'appodeal' : 'mixed'),
    interstitial_enabled: s.playerReturn !== false,
    interstitial_interval_sec: s.adGap ?? 120,
    banner_enabled: s.banner !== false,
    native_enabled: s.eventsNative !== false || s.channelsNative !== false,
    native_interval: s.nativeCap ?? 6,
    hero_portrait_url: uploaded('portrait') || hero.portrait || '',
    hero_landscape_url: uploaded('landscape') || hero.landscape || '',
    featured_matches: rows,
    featured_match_id: rows[0]?.id || '',
    featured_until: rows[0]?.until || '',
    latest_version_code: s.updates === false ? 0 : (s.code ?? 0),
    minimum_version_code: s.updates === false ? 0 : (s.minimum ?? 0),
    force_update: s.updates !== false && s.forceUpdate === true,
    update_mode: s.updateMode === 'in_app' ? 'in_app' : 'store',
    release_notes: s.notes || ''
  };
  const php = new DatabaseSync(PHP_DB);
  try {
    php.exec('PRAGMA busy_timeout=4000;');
    const put = php.prepare('INSERT INTO settings(name, value) VALUES(?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value');
    for (const [name, value] of Object.entries(values)) put.run(name, JSON.stringify(value));
  } finally { php.close(); }
  return values;
}

/** Registered release builds from the PHP registry (read-only). */
export function releases() {
  if (!existsSync(PHP_DB)) return [];
  const php = new DatabaseSync(PHP_DB, {readOnly: true});
  try {
    return php.prepare('SELECT * FROM releases ORDER BY version_code DESC LIMIT 30').all();
  } catch {
    return [];
  } finally { php.close(); }
}

export function publish(db, ops) {
  const overrides = syncCatalog(db);
  if (existsSync(dirname(OWNED))) rememberOwned(overrides);
  const settings = syncSettings(ops, db);
  db.audit('Pirlo bridge', 'Published ' + Object.keys(overrides.matches).length + ' match and ' +
    Object.keys(overrides.channels).length + ' channel overrides; ' + (settings.featured_matches || []).length + ' featured');
  return {overrides, settings};
}
