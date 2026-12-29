import {createHash} from 'node:crypto';
import {refreshTimStreams} from './timstreams.mjs';
import {refreshDaddyLive} from './daddylive.mjs';

const id=(provider,parts)=>provider+'-'+createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,16);
const request=(url,headers)=>fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(8000)});
const tvfOrigin=process.env.TVF_FEED_ORIGIN?.replace(/\/$/,'');

async function download(url,headers) {
  const response=await request(url,headers);
  if(!response.ok)throw new Error('HTTP '+response.status);
  return response.text();
}

function fawasp(raw) {
  const rows=raw.events||raw.channels;
  if(!Array.isArray(rows))throw new Error('Invalid Fawasp feed');
  const now=Date.now();
  return rows.map(row=>{
    const title=row.title||row.name;
    const category=row.league||row.category||'Sports';
    const start=Date.parse(row.starts_at||row.available_at)||now;
    const end=Date.parse(row.ends_at)||now+30*60000;
    return {id:id('s2',['event',row.id||title,title]),title,category,
      starts_at:new Date(start).toISOString(),ends_at:new Date(end).toISOString(),sources:row.streams||[]};
  });
}

// Ported from the DeportesX Fawasp cron exporter.
const playbackOptions = new Map([
  ['http-referrer', 'Referer'],
  ['http-origin', 'Origin'],
  ['http-user-agent', 'User-Agent'],
]);

function competitionName(value) {
  return value.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// Match whole competition names so a second division or youth league
// cannot qualify just by including the name of a top division.
const topCompetitions = new Set([
  // International football and continental cups.
  'FIFA World Cup', 'World Cup', 'FIFA Women’s World Cup', 'Women’s World Cup', 'FIFA Club World Cup',
  'World Cup Qualifiers', 'FIFA World Cup Qualifiers', 'UEFA Euro', 'UEFA European Championship',
  'UEFA Nations League', 'Copa América', 'AFCON', 'Africa Cup of Nations', 'AFC Asian Cup',
  'CONCACAF Gold Cup', 'UEFA Champions League', 'Champions League', 'UEFA Europa League', 'Europa League',
  'UEFA Conference League', 'Conference League', 'UEFA Women’s Champions League', 'Copa Libertadores',
  'CONMEBOL Libertadores', 'Copa Sudamericana', 'CONMEBOL Sudamericana', 'AFC Champions League Elite',
  'AFC Champions League', 'CAF Champions League', 'CONCACAF Champions Cup',
  // Domestic football.
  'England Premier League', 'English Premier League', 'Premier League', 'EPL', 'England FA Cup', 'FA Cup',
  'EFL Cup', 'Carabao Cup', 'Women’s Super League', 'England Women Super League', 'WSL',
  'Spain La Liga', 'La Liga', 'LaLiga', 'Spain LaLiga', 'La Liga EA Sports', 'Spain Copa del Rey',
  'Copa del Rey', 'Liga F', 'Spain Liga F', 'Italy Serie A', 'Italian Serie A', 'Serie A', 'Italy Coppa Italia',
  'Coppa Italia', 'Germany Bundesliga', 'German Bundesliga', 'Bundesliga', 'DFB Pokal', 'Germany DFB Pokal',
  'Frauen Bundesliga', 'Women Bundesliga', 'France Ligue 1', 'French Ligue 1', 'Ligue 1', 'Coupe de France',
  'Portugal Primeira Liga', 'Primeira Liga', 'Portugal Liga Portugal', 'Liga Portugal', 'Portugal Liga 1',
  'Dutch Eredivisie', 'Netherlands Eredivisie', 'Eredivisie', 'Belgium Pro League', 'Belgian Pro League',
  'Jupiler Pro League', 'Scotland Premiership', 'Scottish Premiership', 'Turkey Super Lig', 'Turkish Super Lig',
  'Türkiye Süper Lig', 'Süper Lig', 'Greece Super League', 'Greek Super League',
  'Brazil Serie A', 'Brazil Brasileirão Serie A', 'Brasileirão', 'Brazil Brasileirao', 'Campeonato Brasileiro Serie A',
  'Argentina Primera División', 'Argentina Liga Profesional', 'Liga Profesional Argentina', 'Argentina LPF',
  'Mexico Liga MX', 'Liga MX', 'Liga MX Femenil', 'Mexico Liga MX Femenil', 'USA MLS', 'MLS',
  'Major League Soccer', 'NWSL', 'USA NWSL', 'National Women’s Soccer League',
  'Saudi Pro League', 'Saudi Arabia Pro League', 'Saudi Arabia Saudi Pro League', 'Roshn Saudi League',
  'Japan J1 League', 'J1 League', 'Japan J League', 'South Korea K League 1', 'K League 1',
  'Australia A-League', 'A-League', 'A-League Men', 'Australia A-League Men',
  'South Africa Betway Premiership', 'South Africa Premier Soccer League',
  // Major leagues and tournaments in other sports.
  'NBA', 'Basketball NBA', 'USA NBA', 'WNBA', 'Basketball WNBA', 'EuroLeague', 'Basketball EuroLeague',
  'Basketball EuroLeague Women', 'Basketball Greece League', 'Greek Basket League',
  'Spain Liga ACB', 'Basketball Spain ACB', 'NCAA Basketball', 'NCAA March Madness', 'FIBA World Cup',
  'NFL', 'American Football NFL', 'USA NFL', 'NCAA Football', 'Super Bowl',
  'NHL', 'Hockey NHL', 'Ice Hockey NHL', 'USA NHL', 'IIHF World Championship',
  'MLB', 'Baseball MLB', 'USA MLB', 'World Baseball Classic',
  'Cricket BBL', 'BBL', 'Big Bash League', 'Cricket WBBL', 'Women’s Big Bash League',
  'IPL', 'Cricket IPL', 'Indian Premier League', 'Cricket Indian Premier League', 'Cricket WPL',
  'ICC Cricket World Cup', 'ICC T20 World Cup', 'Cricket World Cup', 'Cricket T20 World Cup',
  'ICC Champions Trophy', 'ICC World Test Championship', 'The Ashes', 'Cricket The Ashes',
  'Rugby World Cup', 'Six Nations', 'Rugby Six Nations', 'The Rugby Championship',
  'Super Rugby Pacific', 'United Rugby Championship', 'Rugby Premiership', 'Rugby Top 14', 'NRL',
  'Australian Open', 'Roland Garros', 'French Open', 'Wimbledon', 'US Open Tennis', 'ATP Finals', 'WTA Finals',
  'ATP Masters 1000', 'WTA 1000', 'Davis Cup', 'Billie Jean King Cup',
  'Formula 1', 'F1', 'Motorsport F1', 'MotoGP', 'IndyCar', 'NASCAR Cup Series',
  'PGA Tour', 'Golf PGA Tour', 'The Masters', 'PGA Championship', 'Ryder Cup',
  'UFC', 'MMA UFC', 'FIS Alpine Ski World Cup', 'Alpine Skiing World Cup', 'Olympic Games', 'Winter Olympics',
].map(competitionName));

const cricketTeams = new Set([
  'Afghanistan', 'Australia', 'Bangladesh', 'England', 'India', 'Ireland', 'New Zealand', 'Pakistan',
  'South Africa', 'Sri Lanka', 'West Indies', 'Zimbabwe',
].map(competitionName));

function isTopCompetition({ category, name }) {
  const group = competitionName(category);
  if (topCompetitions.has(group)) return true;
  if (group === 'alpine skiing')
    return /^(?:fis )?alpine ski(?:ing)? world cup(?: |$)/.test(competitionName(name));
  if (group === 'cricket') {
    const teams = competitionName(name).split(/ (?:vs?|versus) /);
    return teams.length === 2 &&
      teams.every(team => cricketTeams.has(team.replace(/ (?:women|w)$/, '')));
  }
  return false;
}

export function filterPlaylist(channels) {
  return channels.filter(isTopCompetition);
}

function playlistUrl(value) {
  if (!/^https?:\/\//i.test(value ?? '') || value.includes('|') || value.length > 4096) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !url.port && !url.hash) return url;
  } catch {
    // Ignore malformed media and artwork URLs.
  }
}

export function parsePlaylist(playlist) {
  const [header, ...lines] = playlist.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (!/^#EXTM3U(?:\s|$)/.test(header)) throw new Error('Expected an extended M3U playlist');

  const channels = new Map();
  const skipped = { unsupportedUrl: 0, missingMetadata: 0 };
  let entry;
  let headers = {};
  for (const line of lines.map(line => line.trim())) {
    if (line.startsWith('#EXTVLCOPT:')) {
      const [, option, value] = line.match(/^#EXTVLCOPT:([^=]+)=(.*)$/) ?? [];
      const name = playbackOptions.get(option);
      if (name && /^[\x20-\x7e]{1,1024}$/.test(value ?? '')) headers[name] = value;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      if (entry) skipped.missingMetadata++;
      // Split at the first comma outside of quoted attributes.
      const [, spec, title] = line.match(/^#EXTINF:((?:[^",]|"[^"]*")*),(.*)$/) ?? [];
      const attrs = Object.fromEntries(
        Array.from((spec ?? '').matchAll(/([\w-]+)="([^"]*)"/g), match => [match[1], match[2]])
      );
      entry = { title: title?.trim() || attrs['tvg-name']?.trim(), attrs };
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    if (!entry?.title) {
      skipped.missingMetadata++;
      entry = undefined;
      headers = {};
      continue;
    }
    const { title, attrs } = entry;
    const playbackHeaders = headers;
    entry = undefined;
    headers = {};
    const url = playlistUrl(line);
    if (!url) {
      skipped.unsupportedUrl++;
      continue;
    }
    const name = title.slice(0, 240);
    const identity = attrs['tvg-id']?.trim() || title;
    const id = 'fawasp-' + createHash('sha256')
      .update(identity.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '))
      .digest('hex').slice(0, 24);
    const category = attrs['group-title']?.trim().slice(0, 160) || 'Sports';
    const logoUrl = playlistUrl(attrs['tvg-logo']);
    const logo = logoUrl?.protocol === 'https:' ? logoUrl.href : undefined;
    const channel = channels.get(id) ?? { id, name, category, ...(logo ? { logo } : {}), streams: [] };
    if (channel.streams.length < 20 && !channel.streams.some(stream => stream.url === url.href)) {
      const format = /\.mpd$/i.test(url.pathname) ? 'mpd' : 'hls';
      channel.streams.push({
        label: name.slice(0, 80), format, url: url.href,
        ...(Object.keys(playbackHeaders).length ? { headers: playbackHeaders } : {}),
      });
    }
    channels.set(id, channel);
  }
  if (entry) skipped.missingMetadata++;
  if (!channels.size && (skipped.unsupportedUrl || skipped.missingMetadata ||
    lines.some(line => /^\s*#EXT-X-/i.test(line))))
    throw new Error('No valid media entries; retained last good export');
  return { channels: [...channels.values()], skipped };
}

async function server2() {
  const url=process.env.FAWASP_PLAYLIST_URL||'https://fawasp.pages.dev/playlist.txt';
  if(new URL(url).protocol!=='https:')throw new Error('Invalid playlist URL');
  const {channels}=parsePlaylist(await download(url));
  return fawasp({channels:filterPlaylist(channels)});
}
function streamxhd(raw,localTime) {
  if(!Array.isArray(raw.sports))throw new Error('Invalid StreamXHD agenda');
  const events=[];
  for(const sport of raw.sports)for(const league of sport.leagues||[])for(const row of league.events||[]){
    const servers=(row.servers||[]).filter(s=>s.active!==false);
    if(!row.title||!servers.length)continue;
    const match=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(row.time);
    const start=match?localTime(Number(match[3]),Number(match[2]),Number(match[1]),Number(match[4]),Number(match[5]),row.timezone||'America/Lima'):row.time;
    if(!Number.isFinite(Date.parse(start)))continue;
    const duration=Number(row.duration)>0?Number(row.duration)+(Number(row.extraTime)||0):240;
    const category=row.league||league.name||sport.name;
    events.push({id:id('s5',[row.title,row.time,row.code||'']),title:row.title,category,
      starts_at:new Date(start).toISOString(),ends_at:new Date(Date.parse(start)+duration*60000).toISOString(),
      sources:servers.map(s=>({url:s.url,label:s.name}))});
  }
  return events;
}

export function decodePlaybackURL(html) {
  if (typeof html !== 'string') return null;
  const decl = /var playbackURL=""\s*,\s*(\w+)=\[\]/.exec(html);
  if (!decl) return null;
  const p0 = decl.index;
  const p1 = html.indexOf(decl[1] + '.sort', p0);
  if (p1 < 0) return null;
  const chunks = [...html.slice(p0, p1).matchAll(/\[(\d+),"([A-Za-z0-9+/=]+)"\]/g)];
  if (!chunks.length) return null;
  const scope = html.slice(p1, p1 + 4000);
  const kline = /var k=(\w+)\(\)\+(\w+)\(\)/.exec(scope);
  if (!kline) return null;
  let k = 0;
  const defs = html.slice(p1);
  for (const name of [kline[1], kline[2]]) {
    const m = new RegExp('function ' + name + '\\(\\)\\{return (\\d+);').exec(defs);
    if (!m) return null;
    k += Number(m[1]);
  }
  chunks.sort((a, b) => Number(a[1]) - Number(b[1]));
  let url = '';
  for (const [, , v] of chunks) {
    const digits = Buffer.from(v, 'base64').toString('binary').replace(/\D/g, '');
    if (!digits) return null;
    const code = (parseInt(digits, 10) - k) % 65536;
    url += String.fromCharCode(code < 0 ? code + 65536 : code);
  }
  return /^https?:\/\/[^ ]+\.m3u8/.test(url) ? url : null;
}

async function directRoute(source) {
  const url=new URL(source.url);
  const relay=source.relay===true&&url.origin===tvfOrigin&&url.pathname.startsWith('/embed/media/');
  if(!['http:','https:'].includes(url.protocol)||!url.hostname.includes('.')||/^[\d.]+$|(?:^|\.)(?:localhost|local|internal)$/i.test(url.hostname)||url.username||url.password||url.port||url.hash||(!relay&&!/\.(m3u8|mpd)$/i.test(url.pathname)))return;
  const format=/\.mpd$/i.test(url.pathname)?'mpd':'hls';
  const headers={};
  for(const key of ['Referer','Origin','User-Agent']){
    const value=source.headers?.[key];
    if(typeof value==='string'&&/^[\x20-\x7e]{1,1024}$/.test(value))headers[key]=value;
  }
  const body=await download(url.href,headers);
  if(format==='hls'?!body.trimStart().startsWith('#EXTM3U')||!/#EXTINF:|#EXT-X-STREAM-INF:/.test(body):!/<MPD[\s>]/.test(body))return;
  return {url:url.href,format,headers,label:source.label||format.toUpperCase()};
}

// TVF90 publishes its own app feeds. Server 5 returns same-origin playback
// paths, while Server 2 uses ordinary HLS URLs. Never parse player pages here.
export function appFeedEvents(provider,raw) {
  if(!Array.isArray(raw.events))throw new Error('Invalid TVF90 feed');
  return raw.events.filter(row=>row.title&&Number.isFinite(Date.parse(row.starts_at))&&
    Date.parse(row.ends_at)>Date.now()).map(row=>{
    const sources=[];
    for(const source of row.streams||[]){
      if(provider==='s2'&&source.url) sources.push({url:source.url,label:source.label,headers:source.headers});
      if(provider==='s5'&&typeof source.path==='string'&&source.path.startsWith('/embed/media/')){
        const url=new URL(source.path,tvfOrigin);
        if(url.origin===tvfOrigin&&url.pathname.startsWith('/embed/media/'))
          sources.push({url:url.href,label:source.label,relay:true});
      }
    }
    const eventId=new RegExp('^'+provider+'-[a-f0-9]{16}$').test(row.id)?row.id:id(provider,[row.id,row.starts_at]);
    return {id:eventId,title:row.title,category:row.league||'Sports',starts_at:row.starts_at,
      ends_at:row.ends_at,sources};
  });
}

async function appFeed(provider) {
  if(!tvfOrigin)return [];
  const name=provider==='s2'?'fawasp':'streamxhd';
  try{
    const raw=JSON.parse(await download(tvfOrigin+'/app-feed/'+name));
    return appFeedEvents(provider,raw);
  }catch{
    console.warn('TVF90 '+name+' feed unavailable. Checking the original schedule.');
    return [];
  }
}

export async function refreshProvider(provider,localTime) {
  if(provider==='s3')return refreshTimStreams();
  if(provider==='s4')return refreshDaddyLive();
  try {
    const [published,original]=await Promise.allSettled([appFeed(provider),
      provider==='s2'?server2():download('https://streamxhd1.com/eventos.json').then(text=>streamxhd(JSON.parse(text),localTime))]);
    const rows=published.value||[];
    if(original.status==='fulfilled'){
      const matches=new Set(rows.map(r=>r.title.trim().toLowerCase()+'|'+Date.parse(r.starts_at)));
      rows.push(...original.value.filter(r=>!matches.has(r.title?.trim().toLowerCase()+'|'+Date.parse(r.starts_at))));
    }else if(!rows.length)throw original.reason;
    const pagesOnly=original.value?.length&&original.value.every(e=>e.sources.every(s=>!s.url || !/\.(m3u8|mpd)(\?|$)/i.test(s.url)));
    const events=rows.filter(r=>r.title&&Date.parse(r.ends_at)>Date.now());
    const pending=events.values();
    await Promise.all(Array.from({length:6},async()=>{
      for(const event of pending){
        const sources=event.sources;
        delete event.sources;
        event.routes=[];
        if(Date.parse(event.starts_at)>Date.now()+15*60000)continue;
        for(const source of sources){
          try {
            let address = source.url;
            if (provider === 's5' && !/\.(m3u8|mpd)(\?|$)/i.test(new URL(address).pathname)) {
              address = decodePlaybackURL(await download(address, source.headers));
              if (!address) continue;
            }
            const route=await directRoute({...source, url: address});
            if(route)event.routes.push(route);
          }catch{
            // A failed stream must not prevent the rest of the schedule from importing.
          }
        }
      }
    }));
    if(provider==='s5'&&events.length&&events.every(e=>!e.routes.length)&&
      pagesOnly){
      return {provider,events,error:'StreamXHD lists player pages only. No playable feed available.'};
    }
    return {provider,events};
  }catch(error){
    return {provider,events:[],error:provider==='s2'?'Fawasp unavailable. '+(error.message.startsWith('HTTP ')?error.message:'Feed request failed.'): 'StreamXHD schedule unavailable.'};
  }
}
