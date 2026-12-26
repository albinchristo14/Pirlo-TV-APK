import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import https from 'node:https';
import {lookup} from 'node:dns/promises';
import {isIPv4} from 'node:net';

const hints=JSON.parse(readFileSync(new URL('formats.json',import.meta.url)));
export const feeds=[
  ['dx-tv','Pirlo feed Â· Channels','https://deportesx.sbs/pirlo-feed/channels'],
  ['dx-sport','Pirlo feed Â· Events','https://deportesx.sbs/pirlo-feed/events'],
  ['eva','Evaulthub','https://envivo.evaulthub.com/api/catalog'],
  ['strong','Strong8K','https://strong8ksports.top/api/matches.json']
];
const fields=['score','end','language','logo','portrait','landscape','title','category','start','format','streams','routes','featured','rank','hidden','deleted'];
const defaults={end:null,language:'',logo:'',portrait:'',landscape:'',title:'',category:'',start:'',format:'unknown',streams:[],featured:false,rank:10,hidden:false,deleted:false};
export function check(ok,msg,status=400){if(!ok)throw Object.assign(new Error(msg),{status})}
function urlOf(input,media=false){
  const protocols=media?['http:','https:']:['https:'];
  let url;
  try {url=new URL(input)} catch {check(false,'Enter a complete URL.')}
  check(protocols.includes(url.protocol) && !url.username && !url.password && !url.port && !url.hash && input.length<=4096,
    media?'Use an HTTP or HTTPS stream URL without credentials, a custom port or fragment.':'Use HTTPS without credentials, a custom port or fragment.');
  return url;
}
export function publicIP(ip){
  return isIPv4(ip) && !/^(0|10|127|169\.254|192\.(168|0|88\.99)|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.(1[89]|51\.100)|203\.0\.113|22[4-9]|2[3-5]\d)\./.test(ip);
}
export async function download(input){
  const url=urlOf(input);
  const {address}=await lookup(url.hostname,{family:4});
  check(publicIP(address),'The feed must use a public address.');
  return new Promise((resolve,reject)=>{
    const req=https.get(url,{family:4,lookup:(_,opts,cb)=>cb(null,address,4),
      agent:false, signal:AbortSignal.timeout(20000),headers:{Accept:'application/json','User-Agent':'PirloTV-Catalog/1'}},res=>{
      const chunks=[];let size=0;
      res.on('error',reject);
      if(res.statusCode!==200){res.resume();reject(new Error('HTTP '+res.statusCode));return}
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>8_000_000)res.destroy(new Error('Feed too large'));
        else chunks.push(chunk);
      });
      res.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString()))}catch{reject(new Error('Invalid JSON'))}});
    });
    req.on('error',reject);
  });
}
export const adapters=['dx-tv','dx-sport','eva','strong','json-tv','json-sport','json'];
export const adapterOf=feed=>feed.split('~')[0];
export function appListingId(key,kind){
  const [feed,originalKind]=key.split(':',2);
  const id=key.slice(feed.length+originalKind.length+2);
  if(feed==='dx-sport'||feed==='dx-tv')return 'tvf90:'+id;
  if(feed==='strong'||(feed==='eva'&&(kind||originalKind)==='channel'))return id;
  return 'managed:'+createHash('sha256').update(key).digest('hex').slice(0,32);
}
const livePlaylist='https://appadmin.deportesx.sbs/feeds/fawasp/events.json';
const liveChannels='https://appadmin.deportesx.sbs/feeds/fawasp/channels.json';
function playbackHeaders(input){
  const headers={};
  for(const name of ['Referer','Origin','User-Agent']){
    const value=input?.[name];
    if(typeof value==='string' && /^[\x20-\x7e]{1,1024}$/.test(value))headers[name]=value;
  }
  return Object.keys(headers).length?{headers}:{};
}
function directStreams(raw){
  const result=[];
  for(const s of [raw,...[raw.streams,raw.sources].filter(Array.isArray).flat()]){
    if(!s)continue;
    const urls=s.dashUrl||s.hlsUrl?[s.hlsUrl,s.dashUrl]:[typeof s==='string'?s:s.url];
    for(const url of urls){
      if(!url||result.some(item=>item.url===url))continue;
      if(typeof url!=='string'||!/^https?:\/\//i.test(url))continue;
      urlOf(url,true);
      const dash=url===s.dashUrl||/\.mpd($|\?)/i.test(url)||/^(dash|mpd)$/i.test(s.format||s.kind||s.type);
      result.push({url,label:String(s.label||s.name||'Source '+(result.length+1)).slice(0,80),format:dash?'mpd':'hls',...playbackHeaders(s.headers)});
    }
  }
  return result;
}
function normalize(feed,body,endpoint){
  const type=adapterOf(feed);
  const sets=type==='eva'||type==='json'?[['channel',body.channels??[]],['event',body.events??[]]]:
      [[['dx-tv','json-tv'].includes(type)?'channel':'event',type==='strong'?body.matches:
        type.startsWith('json')?(Array.isArray(body)?body:body.items??body[type==='json-tv'?'channels':'events']):body.items]];
  const rows=new Map();
  for(const [kind,items] of sets){
    check(Array.isArray(items),'Missing listing array');
    for(const raw of items){
      check(raw?.id!=null && String(raw.id).length>0,'Missing listing ID');
      const id=String(raw.id);
      const key=feed+':'+kind+':'+id;
      const title=String(raw.title||raw.name||id).trim();
      const start=Date.parse(raw.starts_at||'');
      const end=Date.parse(raw.ends_at||raw.end_at||'');
      const finished=raw.finished===true||raw.ended===true||/^(finished|ended|final|completed|ft|cancelled|canceled|finalizado)$/i.test(String(raw.status||'').trim());
      const options=Array.isArray(raw.sources)?raw.sources:[];
      const sources=type==='strong'?options.filter(s=>s?.iframe_url).map(s=>({iframe_url:s.iframe_url,label:s.label||s.language||'TV'})):[];
      const streams=type.startsWith('json')?directStreams(raw):[];
      const hint=feed==='dx-tv' && Object.hasOwn(hints,id) && hints[id].name===title?hints[id].format:null;
      const formats=new Set(streams.map(s=>s.format));
      for(const s of [raw,...options]){
        if(!s)continue;
        const value=String(s.format||s.kind||s.type||'').toLowerCase();
        if(s.dashUrl||['mpd','dash'].includes(value)||/\.mpd($|\?)/i.test(s.url))formats.add('mpd');
        if(s.hlsUrl||value==='hls'||/\.m3u8($|\?)/i.test(s.url))formats.add('hls');
      }
      const format=formats.size>1?'mixed':formats.size?[...formats][0]:hint||'unknown';
      const data={...defaults,title,sport:String(raw.sport||''),is_premium:raw.is_premium===true,language:String(raw.language||'').slice(0,40),category:String(raw.league||raw.category||raw.sport_category||raw.sport||''),
        start:Number.isFinite(start)?new Date(start).toISOString():'',format,sources,streams,
        ...(kind==='event'||(type==='eva'&&fixtureName(title))?{end:Number.isFinite(end)?end:null,finished}:{})};
      if(/^https:\/\//i.test(raw.logo||''))try{data.logo=urlOf(raw.logo).href}catch{}
      rows.set(key,{key,feed,kind,id,data});
    }
  }
  const authoritativeEmpty=(type==='json-sport'&&endpoint===livePlaylist&&Array.isArray(body.events))||
    (type==='json-tv'&&endpoint===liveChannels&&Array.isArray(body.channels));
  check(rows.size>0||authoritativeEmpty,'Empty feed. Previous catalog retained.');
  return [...rows.values()];
}
function providerRoutes(item,endpoint){
  const type=adapterOf(item.feed);
  if(type==='strong')return (item.sources||[]).map(s=>({label:s.label,url:s.iframe_url,format:'strong'}));
  if(type==='eva')return [{label:'Evaulthub',format:'eva',url:new URL('/api/'+((item.providerKind||item.kind)==='event'?'events/':'channels/')+encodeURIComponent(item.id)+((item.providerKind||item.kind)==='event'?'':'/play'),endpoint).href}];
  if(type==='dx-tv'||type==='dx-sport'){
    const url=new URL(endpoint);
    url.searchParams.set('id',item.id);
    return [{label:'Pirlo feed',format:'dx',url:url.href}];
  }
  return item.streams;
}
function validateRoutes(routes){
  check(Array.isArray(routes)&&routes.length<=100,'Use up to 100 playback sources.');
  return routes.map(s=>{
    check(typeof s?.label==='string' && s.label.length<=160 && typeof s.url==='string' &&
      ['hls','mpd','strong','dx','eva'].includes(s.format),'Invalid playback source.');
    const direct=['hls','mpd'].includes(s.format);
    const url=urlOf(s.url,direct);
    if(s.format==='strong')check(url.pathname==='/ch' && /^\d{1,8}$/.test(url.searchParams.get('id')),'Strong8K requires a /ch?id=NUMBER reference.');
    check(!url.pathname.startsWith('/embed/media/'),'Temporary media links expire. Keep the provider URL or enter a permanent stream.');
    const route={label:s.label,url:s.url,format:s.format};
    if(direct)Object.assign(route,playbackHeaders(s.headers));
    if(['eva','dx'].includes(s.format)&&s.slot!=null){
      check(Number.isInteger(s.slot)&&s.slot>=0&&s.slot<100,'Invalid provider position.');
      route.slot=s.slot;
    }
    return route;
  });
}
function validate(item){
  if(item.end!=null)check(Number.isSafeInteger(item.end)&&item.end>0&&item.end<8640000000000000&&(!item.start||item.end>Date.parse(item.start)),'End must be after kickoff.');
  for(const k of ['logo','portrait','landscape']){
    if(item[k]!==undefined)check(typeof item[k]==='string','Invalid artwork');
    if(item[k])urlOf(item[k]);
  }
  if(item.language!==undefined)check(typeof item.language==='string'&&item.language.length<=40,'Invalid language');
  check(!item.score||typeof item.score==='string'&&/^\d{1,3}-\d{1,3}$/.test(item.score),'Enter the score as home-away, for example 2-1.');
  check(typeof item.title==='string' && item.title.trim() && item.title.length<=240,'A title of up to 240 characters is required.');
  check(typeof item.category==='string' && item.category.length<=160,'Invalid league or category.');
  check(item.start===''||typeof item.start==='string'&&Number.isFinite(Date.parse(item.start)),'Invalid start time.');
  check(['mpd','hls','mixed','unknown'].includes(item.format),'Choose a format.');
  check(Number.isInteger(item.rank)&&item.rank>=1&&item.rank<=9999,'Priority must be between 1 and 9999.');
  for(const key of ['hidden','deleted','featured'])check(typeof item[key]==='boolean','Invalid status.');
  check(Array.isArray(item.streams)&&item.streams.length<=20,'Up to 20 streams per listing.');
  for(const s of item.streams){
    check(typeof s?.label==='string' && s.label.length<=80 && typeof s.url==='string' && ['mpd','hls'].includes(s.format),'Invalid stream.');
    urlOf(s.url,true);
  }
}
// UTC instants keep late matches visible across local midnight.
function fixtureName(title){
  const name=title.toLowerCase().replace(/\s*\[(4k|uhd|fhd|hd|sd)\]$/i,'').replace(/\s+/g,' ').trim();
  return /^.+ (vs\.?|at) .+$/.test(name)?name:'';
}
function expiration(item){
  if(item.kind!=='event')return null;
  if(item.finished)return 0;
  const start=Date.parse(item.start);
  if(Number.isFinite(item.end)&&(!Number.isFinite(start)||item.end>start))return item.end;
  return Number.isFinite(start)?start+4*3600000:null;
}
function unpack(row){
  const base=JSON.parse(row.base),patch=JSON.parse(row.patch);
  const item={key:row.key,kind:row.kind,feed:row.feed,id:row.id,missing:!!row.missing,
    version:row.version,custom:Object.keys(patch),...base,...patch};
  item.expiresAt=expiration(item);
  if(item.kind==='event'&&adapterOf(item.feed)==='json-sport'&&row.feedUrl===livePlaylist){
    item.playImmediately=true;
    item.availableAt=base.start||row.feedSynced||'';
    item.expiresAt=Number.isFinite(base.end)?base.end:null;
  }
  return item;
}
export class Catalog {
  constructor(file){
    this.db=new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA synchronous=FULL;");
    this.db.exec('CREATE TABLE IF NOT EXISTS feeds(feed TEXT PRIMARY KEY,name TEXT,url TEXT,previous TEXT,synced TEXT,error TEXT,total INTEGER);'+
      "CREATE TABLE IF NOT EXISTS items(key TEXT PRIMARY KEY,feed TEXT,kind TEXT,id TEXT,base TEXT,patch TEXT DEFAULT '{}',missing INTEGER DEFAULT 0,version INTEGER DEFAULT 1);"+
      "CREATE TABLE IF NOT EXISTS activity(seq INTEGER PRIMARY KEY,at TEXT,action TEXT,title TEXT)");
    if(!this.db.prepare('PRAGMA table_info(feeds)').all().some(column=>column.name==='removed'))
      this.db.exec('ALTER TABLE feeds ADD COLUMN removed INTEGER NOT NULL DEFAULT 0');
    this.db.exec("CREATE TABLE IF NOT EXISTS fixture_age(key TEXT PRIMARY KEY,title TEXT,seen INTEGER)");
    this.db.exec('CREATE TABLE IF NOT EXISTS mappings(id TEXT PRIMARY KEY,kind TEXT,src TEXT,target TEXT,meta TEXT,UNIQUE(kind,src))');
    this.stampFixtures();
    for(const feed of feeds)this.db.prepare('INSERT OR IGNORE INTO feeds(feed,name,url) VALUES(?,?,?)').run(...feed);
  }
  audit(action,title){
    this.db.prepare('INSERT INTO activity(at,action,title) VALUES(?,?,?)').run(new Date().toISOString(),action,title);
  }
  stampFixtures(feed){
    const add=this.db.prepare('INSERT INTO fixture_age VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET title=excluded.title,seen=excluded.seen WHERE title<>excluded.title');
    for(const row of this.db.prepare("SELECT key,feed,base FROM items WHERE missing=0 AND feed IN ('eva','dx-sport')").all()){
      if(feed&&row.feed!==feed)continue;
      const match=fixtureName(JSON.parse(row.base).title);
      if(match)add.run(row.key,match,Date.now());
    }
    this.db.exec('DELETE FROM fixture_age WHERE key NOT IN (SELECT key FROM items WHERE missing=0)');
  }
  get(key){const item=this.list().find(r=>r.key===key);check(item,'Listing not found.',404);return item}
  list(){
    const rows=this.db.prepare('SELECT items.*,seen,feeds.url AS feedUrl,feeds.synced AS feedSynced FROM items LEFT JOIN fixture_age USING(key) '+
      'LEFT JOIN feeds ON feeds.feed=items.feed WHERE COALESCE(feeds.removed,0)=0').all();
    const listings=rows.map(unpack);
    const batches=new Map(),schedule=new Map();
    for(const r of listings)if(r.feed==='dx-sport'&&!r.category&&!r.missing&&r.start)
      batches.set(r.start,(batches.get(r.start)||0)+1);
    const placeholder=r=>r.feed==='dx-sport'&&!r.category&&!r.custom.includes('start')&&(batches.get(r.start)>=10||(batches.get(r.start)>=4&&new Date(r.start).getUTCSeconds()!==0));
    for(const r of listings){
      const name=fixtureName(r.title);
      if(name&&r.kind==='event'&&!r.missing&&!r.deleted&&!r.hidden&&r.start&&!placeholder(r)){
        if(!schedule.has(name))schedule.set(name,new Map());
        schedule.get(name).set(r.start,r);
      }
    }
    for(const [index,r] of listings.entries()){
      const name=fixtureName(r.title);
      // Remove batch timestamps even from generic listings. Otherwise they become
      // false live games after the fixture rows have lost their shared timestamp.
      if(placeholder(r))r.start='';
      if(!name||!['eva','dx-sport'].includes(r.feed))continue;
      if(r.kind==='channel'){r.providerKind=r.kind;r.kind='event'}
      if(!r.start&&!r.custom.includes('start')){
        const games=schedule.get(name);
        if(games?.size===1){
          const game=games.values().next().value;
          r.start=game.start;
          if(!r.custom.includes('end'))r.end=game.expiresAt;
          if(game.finished)r.finished=true;
        }
      }
      r.expiresAt=expiration(r)??(rows[index].seen==null?null:rows[index].seen+6*3600000);
    }
    return listings;
  }
  feeds(removed=false){return this.db.prepare('SELECT * FROM feeds WHERE removed=?').all(Number(removed))}
  getFeed(feed,removed=false){
    check(typeof feed==='string'&&feed,'Choose a source.');
    const row=this.db.prepare('SELECT * FROM feeds WHERE feed=? AND removed=?').get(feed,Number(removed));
    check(row,'Source not found.',404);
    return row;
  }
  validateFeed({name,adapter,url},except){
    check(typeof name==='string'&&name.trim()&&name.length<=70,'Enter a source name (70 characters maximum).');
    check(adapters.includes(adapter),'Choose a feed format.');
    const endpoint=urlOf(url).href;
    check(!this.feeds().some(f=>f.feed!==except&&(f.name.toLowerCase()===name.trim().toLowerCase()||
      (f.url===endpoint&&adapterOf(f.feed)===adapter))),'This source name or feed already exists.',409);
    return {name:name.trim(),url:endpoint};
  }
  addFeed({name,adapter,url},body){
    const source=this.validateFeed({name,adapter,url});
    const feed=adapter+'~'+randomUUID();
    const total=this.sync(feed,source.url,body,{create:source.name});
    return {feed,total};
  }
  setFeedRemoved(feed,removed){
    const source=this.getFeed(feed,!removed);
    if(!removed)this.validateFeed({...source,adapter:adapterOf(feed)},feed);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('UPDATE feeds SET removed=? WHERE feed=?').run(Number(removed),feed);
      this.audit(removed?'Deleted source':'Restored source',source.name);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error}
    return {feed,removed};
  }
  renameFeed(feed,name){
    const current=this.getFeed(feed);
    const next=this.validateFeed({...current,name,adapter:adapterOf(feed)},feed);
    if(next.name!==current.name){
      this.db.prepare('UPDATE feeds SET name=? WHERE feed=?').run(next.name,feed);
      this.audit('Renamed source',next.name);
    }
    return current.total??0;
  }
  sync(feed,url,body,{create,name}={}){
    const current=create?null:this.getFeed(feed);
    const source=this.validateFeed({name:create??name??current.name,adapter:adapterOf(feed),url},feed);
    const rows=normalize(feed,body,source.url);
    const put=this.db.prepare('INSERT INTO items(key,feed,kind,id,base) VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET base=excluded.base,missing=0,version=version+(base<>excluded.base)');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(create){
        this.db.prepare('INSERT INTO feeds(feed,name,url) VALUES(?,?,?)').run(feed,source.name,source.url);
        this.audit('Added source',source.name);
      }
      this.db.prepare('UPDATE items SET missing=1 WHERE feed=?').run(feed);
      for(const r of rows)put.run(r.key,r.feed,r.kind,r.id,JSON.stringify(r.data));
      if(feed==='eva'||feed==='dx-sport')this.stampFixtures(feed);
      this.db.prepare('UPDATE feeds SET name=?,url=?,previous=?,error=NULL,synced=?,total=? WHERE feed=?')
        .run(source.name,source.url,current?(source.url===current.url?current.previous:current.url):null,new Date().toISOString(),rows.length,feed);
      if(current && source.name!==current.name)this.audit('Renamed source',source.name);
      if(current && source.url!==current.url)this.audit('Changed endpoint',source.name);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e}
    return rows.length;
  }
  save(key,input){
    const adding=!key;
    const kind=input.kind;
    if(adding)check(['event','channel'].includes(kind),'Invalid type.');
    const row=adding?null:this.db.prepare('SELECT * FROM items WHERE key=?').get(key);
    if(!adding){
      check(row,'Missing listing.',404);
      if(row.feed!=='manual')this.getFeed(row.feed);
      check(row.version===input.version,'This listing changed. Refresh before editing.',409);
    }
    const patch=adding?{}:JSON.parse(row.patch);
    const base=adding?defaults:JSON.parse(row.base);
    if(input.reset && row?.feed!=='manual'){
      for(const k of ['title','category','start','end','language','logo','portrait','landscape','format','streams','routes'])delete patch[k];
    }
    if(input.resetRoutes){delete patch.routes;delete patch.streams;delete patch.format}
    for(const k of fields){
      if(!Object.hasOwn(input,k))continue;
      const value=k==='routes'?validateRoutes(input[k]):input[k];
      if(k==='routes' && row && row.feed!=='manual'){
        const endpoint=this.feeds().find(f=>f.feed===row.feed).url;
        const original=providerRoutes(unpack(row),endpoint);
        for(const route of value){
          if(['dx','eva'].includes(route.format)&&original.some(s=>s.format===route.format&&s.url===route.url))
            route.inherit=true;
        }
      }
      if(JSON.stringify(base[k])===JSON.stringify(value))delete patch[k];
      else patch[k]=value;
    }
    if(Object.hasOwn(input,'score'))patch.scoreAt=Date.now();
    const item={...base,...patch};
    validate(item);
    if(adding){
      const id=randomUUID();
      key='manual:'+kind+':'+id;
      this.db.prepare("INSERT INTO items(key,feed,kind,id,base,patch) VALUES(?,'manual',?,?,?,?)")
        .run(key,kind,id,JSON.stringify(defaults),JSON.stringify(patch));
    }else{
      this.db.prepare('UPDATE items SET patch=?,version=version+1 WHERE key=?').run(JSON.stringify(patch),key);
    }
    this.audit(adding?'Added':input.deleted?'Deleted':input.deleted===false?'Restored':'Edited',item.title);
    return this.get(key);
  }
  describe(r,urls){
    const original=providerRoutes(r,urls[r.feed]);
    const active=r.routes?.map(({inherit,...route})=>{
      if(inherit&&original[0]?.format===route.format)route.url=original[0].url;
      return route;
    })??(r.custom.includes('streams')&&r.streams.length?r.streams:original);
    return {...r,original,active};
  }
  mappings(){
    return this.db.prepare('SELECT * FROM mappings ORDER BY rowid DESC').all().map(m=>({...m,meta:JSON.parse(m.meta)}));
  }
  map(data,now=Date.now()){
    const {kind,src,target,remove}=data;
    const rules=this.mappings();
    if(remove){
      const old=rules.find(r=>r.id===remove);
      check(old,'Mapping already removed.',409);
      this.db.prepare('DELETE FROM mappings WHERE id=?').run(remove);
      this.audit('Removed '+old.kind+' mapping',old.meta.from+' â†’ '+old.meta.to);
      return {ok:true};
    }
    check(['league','match'].includes(kind)&&typeof src==='string'&&typeof target==='string'&&src&&target.trim()&&src!==target,'Choose two different entries.');
    const entries=rules.filter(r=>r.kind===kind);
    check(!entries.some(r=>r.src===src||r.src===target||r.target===src),'Already mapped. Use the primary entry or remove the earlier rule first.',409);
    const events=this.list().filter(r=>r.kind==='event'&&!r.deleted&&!r.hidden&&!r.missing&&(r.expiresAt==null||r.expiresAt>now));
    let meta;
    if(kind==='league'){
      check(target.length<=160&&target===target.trim()&&events.some(r=>r.category===src),'Choose a current league and enter a name of up to 160 characters.');
      meta={from:src,to:target};
    }else{
      const a=events.find(r=>r.key===src),b=events.find(r=>r.key===target);
      check(a&&b&&a.version===data.srcVersion&&b.version===data.targetVersion,'A match changed or is no longer published. Reload Mappings.',409);
      check(Number.isFinite(Date.parse(b.start)),'Primary match needs a scheduled kickoff.');
      check(!a.start||Math.abs(Date.parse(a.start)-Date.parse(b.start))<=43200000,'Kickoffs differ by more than 12 hours. Check the match dates.');
      meta={from:a.title,to:b.title,start:b.start,sourceStart:a.start,sourceFeed:a.feed,targetFeed:b.feed};
    }
    const id=randomUUID();
    this.db.prepare('INSERT INTO mappings VALUES(?,?,?,?,?)').run(id,kind,src,target,JSON.stringify(meta));
    this.audit('Added '+kind+' mapping',meta.from+' â†’ '+meta.to);
    return {id};
  }
  // Apply to the published view only. Never rewrite provider records or source URLs.
  effective(rows=this.list()){
    const rules=this.mappings(),byKey=new Map(rows.map(r=>[r.key,r]));
    const aliases=new Map(rules.filter(r=>r.kind==='league').map(r=>[r.src,r.target]));
    const matches=new Map(rules.filter(r=>r.kind==='match').map(r=>[r.src,r]));
    return rows.map(r=>{
      if(r.kind!=='event')return r;
      const link=matches.get(r.key),primary=link&&byKey.get(link.target);
      const active=primary&&primary.kind==='event'&&!primary.missing&&!primary.deleted&&!primary.hidden&&
        r.title===link.meta.from&&primary.title===link.meta.to&&
        Math.abs(Date.parse(primary.start)-Date.parse(link.meta.start))<=43200000&&
        (!r.start||Math.abs(Date.parse(r.start)-Date.parse(primary.start))<=43200000);
      const canonical=active?primary:r;
      const category=aliases.get(canonical.category)||canonical.category;
      let title=canonical.title;
      const split=title.indexOf(':');
      if(category!==canonical.category&&split>0&&title.slice(0,split).trim().toLowerCase()===canonical.category.toLowerCase())
        title=title.slice(split+1).trim()||title;
      if(!active)return category===r.category?r:{...r,category,title};
      return {...r,category,title,start:primary.start,end:primary.end,
        expiresAt:r.finished?0:primary.expiresAt,mappedTo:primary.key,score:primary.score,scoreAt:primary.scoreAt};
    });
  }
  adminRows(){
    const urls=Object.fromEntries(this.feeds().map(s=>[s.feed,s.url]));
    const rows=this.list(),effective=this.effective(rows);
    return rows.map((row,i)=>{
      const view=effective[i];
      return {...this.describe(row,urls),mappedTo:view.mappedTo,appLeague:view.category,appTitle:view.title,appStart:view.start,appExpiresAt:view.expiresAt};
    });
  }
  published(now=Date.now(),includeAllRoutes=false){
    const urls=Object.fromEntries(this.feeds().map(s=>[s.feed,s.url]));
    return this.effective().filter(r=>!r.deleted&&!r.hidden&&!r.missing&&(r.expiresAt===null||r.expiresAt>now)).map(r=>{
      const {key,kind,id,title,category,start,featured,rank,format}=r;
      const {active}=this.describe(r,urls);
      const streams=active.filter(s=>s.format==='mpd'||s.format==='hls').map(({label,url,format,headers})=>({label,url,format,...playbackHeaders(headers)}));
      const sources=active.filter(s=>s.format==='strong').map(s=>({iframe_url:s.url,label:s.label}));
      const resolver=active.find(s=>['dx','eva'].includes(s.format));
      const feed=resolver?.format==='eva'?'eva':resolver?kind==='channel'?'dx-tv':'dx-sport':sources.length?'strong':'manual';
      const visuals=Object.fromEntries(['language','logo','portrait','landscape'].filter(k=>r[k]).map(k=>[k,r[k]]));
      return {key,kind,feed,id,title,category,start:r.playImmediately?r.availableAt:start,featured,rank,format,streams,...visuals,...(kind==="event"?{expiresAt:r.expiresAt}:{}),
        ...(r.playImmediately?{playImmediately:true}:{}),sport:r.sport||'',is_premium:!!r.is_premium,
        playback:resolver?.url||'',sources,...(r.routes||includeAllRoutes?{routes:active}:{}),
        ...(includeAllRoutes?{appId:appListingId(key,kind),sourceFeed:r.feed}:{})};
    }).sort((a,b)=>Number(b.featured)-Number(a.featured)||(a.featured?a.rank-b.rank:0)||
      (a.start||'z').localeCompare(b.start||'z')||a.title.localeCompare(b.title,'es',{numeric:true}));
  }
}

