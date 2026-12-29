const origin = 'https://admin.pirlotvapp.live';
const pages = 'https://pirlo-admin.pages.dev';
const json = (value, status = 200) => Response.json(value, {status, headers:{'Cache-Control':'no-store'}});
const check = (ok, message, status = 400) => {
  if (!ok) throw Object.assign(new Error(message), {status});
};
const text = (value, size = 240) => String(value ?? '').trim().slice(0, size);
const now = () => Date.now();
const key = () => crypto.randomUUID();
const active = r => !r.deleted && !r.hidden && !r.missing && (!r.expiresAt || r.expiresAt > now());
const statement = (env, sql, ...params) => env.DB.prepare(sql).bind(...params);
async function read(env) {
  const record = await statement(env,'SELECT version,body FROM state WHERE id=1').first();
  return {...JSON.parse(record.body), revision:record.version};
}
async function save(env, state) {
  const {revision, ...body} = state;
  const result = await statement(env,'UPDATE state SET body=?,version=version+1 WHERE id=1 AND version=?',
    JSON.stringify(body),revision).run();
  check(result.meta.changes === 1,'Another change was saved. Reload and retry.',409);
  state.revision++;
}
function effective(state) {
  return state.rows.map(row => {
    const r = {...row};
    const link = state.mappings.find(m => m.kind==='match' && m.src===r.key);
    const target = link && state.rows.find(t => t.key===link.target && active(t));
    if (target) {
      Object.assign(r,{title:target.title,category:target.category,start:target.start,expiresAt:target.expiresAt,mappedTo:target.key});
    }
    const league = state.mappings.find(m => m.kind==='league' && m.src===r.category);
    if (league && r.kind==='event') r.category=league.target;
    return r;
  });
}
function fixtureSources(state,row) {
  return (row.channels||[]).flatMap(({channel,label})=>{
    const source=state.playback?.[channel];
    return source&&source.expiresAt>now()+30000?[{label,format:'hls',url:source.hlsUrl}]:[];
  });
}
function catalog(state) {
  return {version:1,items:effective(state).filter(r=>active(r)&&(r.kind!=='channel'||r.routes.length)&&(!['s2','s3','s4','s5'].includes(r.feed)||r.routes.length)&&(r.feed!=='fixtures'||r.routes.length||
    (!r.edits?.includes('routes')&&fixtureSources(state,r).length))).sort((a,b)=>a.rank-b.rank).map(r=>({
    appId:r.appId,kind:r.kind,title:r.title,category:r.category,sport:r.sport||'',
    sourceFeed:r.feed,featured:r.featured,rank:r.rank,start:r.start,expiresAt:r.expiresAt,
    hasSources:r.routes.length>0||r.feed==='fixtures',
    routes:r.feed==='fixtures'&&!r.routes.length?[{label:'Cartelive',format:'dx',url:origin+'/v1/fixtures/'+r.key.split(':').at(-1)+'/sources'}]:r.routes,
    is_premium:false
  }))};
}
function settings(state) {
  const o=state.operations;
  const featured_matches=catalog(state).items.filter(r=>r.featured && r.kind==='event' && r.expiresAt)
    .map(r=>({id:r.appId,until:new Date(r.expiresAt).toISOString()}));
  return {featured_matches,latest_version_code:o.updates?o.code:0,minimum_version_code:o.updates?o.minimum:0,
    force_update:!!(o.updates&&o.forceUpdate),update_mode:o.updateMode,release_notes:o.notes||'',
    ad_provider:o.admob===o.appodeal?'mixed':o.admob?'admob':'appodeal',
    banner_enabled:o.banner!==false,native_enabled:o.eventsNative!==false,
    interstitial_enabled:o.playerReturn!==false,interstitial_interval_sec:o.adGap||120,
    hero_portrait_url:state.hero.portrait||'',hero_landscape_url:state.hero.landscape||''};
}
function urlOf(value, feed=false) {
  let url;
  try {url=new URL(value)} catch {check(false,'Invalid URL.')}
  check((url.protocol==='https:'||(!feed&&url.protocol==='http:'))&&!url.username&&!url.password&&!url.hash
    && !url.port && url.hostname.includes('.') && !/^[\d.]+$|(?:^|\.)(?:localhost|local|internal)$/i.test(url.hostname),
    'Use a public URL without credentials.');
  return url.href;
}
function routes(values) {
  check(Array.isArray(values)&&values.length<=20,'Maximum 20 playback sources.');
  return values.map((s,i)=>{
    const url=urlOf(s.url);
    const format=s.format==='mpd'||s.format==='dash'||/\.mpd(?:\?|$)/i.test(url)?'mpd':'hls';
    const headers={};
    for(const name of ['Origin','Referer','User-Agent']) {
      if (/^[\x20-\x7e]{1,1024}$/.test(s.headers?.[name]||'')) headers[name]=s.headers[name];
    }
    return {url,format,label:text(s.label,160)||'Source '+(i+1),...(Object.keys(headers).length?{headers}:{})};
  });
}
function listing(data, old, feed='manual') {
  const kind=old?.kind||data.kind;
  check(['event','channel'].includes(kind),'Invalid listing type.');
  const id=old?.key||'managed:'+key();
  const title=text(data.title??old?.title);
  check(title,'Title is required.');
  const start=kind==='event'?(data.start??old?.start):'';
  const time=Date.parse(start);
  check(kind==='channel'||Number.isFinite(time),'Enter a match start time.');
  const end=kind==='event'?(Object.hasOwn(data,'end')?data.end:old?.end)??time+14400000:null;
  check(kind==='channel'||(Number.isFinite(end)&&end>time),'End must follow kickoff.');
  const streams=routes(data.routes??old?.routes??[]);
  const types=new Set(streams.map(s=>s.format));
  return {...old,key:id,id,appId:id,feed,kind,title,category:text(data.category??old?.category,160),
    start,end,expiresAt:end,version:(old?.version||0)+1,featured:!!(data.featured??old?.featured),
    hidden:!!(data.hidden??old?.hidden),deleted:!!(data.deleted??old?.deleted),
    rank:Math.max(1,Math.min(9999,Number(data.rank??old?.rank)||10)),
    routes:streams,active:streams,streams,original:old?.original??streams,
    format:types.size>1?'mixed':streams[0]?.format||'unknown'};
}
async function sync(state, feed) {
  if(feed.automated)return;
  const response=await fetch(urlOf(feed.url,true),{redirect:'manual',signal:AbortSignal.timeout(12000)}).catch(()=>check(false,'Feed connection failed.',502));
  check(response.ok,'Source returned HTTP '+response.status);
  const body=await response.text();
  check(body.length<1500000,'Feed too large.');
  const data=JSON.parse(body);
  const sets=feed.adapter==='json'?[['channel',data.channels||[]],['event',data.events||[]]]:
    [[feed.adapter==='json-tv'?'channel':'event',Array.isArray(data)?data:data.items??data[feed.adapter==='json-tv'?'channels':'events']]];
  const updated=new Map();
  for(const [kind,items] of sets) {
    check(Array.isArray(items),'Missing listings.');
    for(const raw of items) {
      if(raw.is_premium||raw.finished||raw.ended||raw.id==null) continue;
      const id=feed.feed+':'+kind+':'+text(raw.id,100);
      const current=state.rows.find(r=>r.key===id);
      const sources=[raw,...(raw.streams||raw.sources||[])].map(s=>typeof s==='string'?{url:s}:s)
        .map(s=>({...s,url:s.url||s.hlsUrl||s.dashUrl,format:s.dashUrl?'mpd':s.format||s.type})).filter(s=>s.url);
      if(!sources.length&&(kind!=='channel'||raw.pending!==true))continue;
      const start=raw.starts_at||raw.start;
      const end=Date.parse(raw.ends_at||raw.end_at||'')||null;
      const fresh=listing({kind,title:raw.title||raw.name,category:raw.league||raw.category,start,end,routes:sources},
        {key:id,kind,version:current?.version||0},feed.feed);
      fresh.original=fresh.routes; if(!sources.length)fresh.hidden=true;
      fresh.sport=text(raw.sport);
      for(const field of current?.edits||[]) fresh[field]=current[field];
      if(current) {
        for(const field of ['edits','hidden','deleted','featured','rank'])fresh[field]=current[field];
        if(fresh.edits?.includes('routes'))fresh.active=fresh.streams=fresh.routes;
        fresh.expiresAt=fresh.end;
      }
      updated.set(id,fresh);
    }
  }
  check(updated.size>0,'No playable listings. Previous data retained.');
  state.rows=state.rows.filter(r=>r.feed!==feed.feed||(!updated.has(r.key)&&r.deleted));
  state.rows.push(...updated.values());
  Object.assign(feed,{total:updated.size,synced:new Date().toISOString(),error:''});
}
async function refresh(state, selected) {
  const errors=[];
  for(const feed of state.feeds.filter(f=>!f.removed&&(!selected||f.feed===selected))) {
    try {await sync(state,feed)} catch {feed.error='Refresh failed. Last good import retained.';errors.push(feed.name)}
  }
  return {errors};
}
async function verifyWorkflow(request) {
  const token=request.headers.get('Authorization')?.match(/^Bearer ([\w.-]+)$/)?.[1];
  check(token&&token.length<12000,'Unauthorized.',401);
  const parts=token.split('.');
  check(parts.length===3,'Unauthorized.',401);
  const decode=value=>Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
  const parse=value=>JSON.parse(new TextDecoder().decode(decode(value)));
  const header=parse(parts[0]),claims=parse(parts[1]);
  const issuer='https://token.actions.githubusercontent.com';
  const repo='albinchristo14/Pirlo-TV-APK';
  const timestamp=Math.floor(now()/1000);
  check(header.alg==='RS256'&&claims.iss===issuer&&claims.aud===origin+'/automation/fixtures'
    &&claims.repository_id==='1437884634'&&claims.repository===repo&&claims.ref==='refs/heads/main'
    &&claims.workflow_ref===repo+'/.github/workflows/refresh-fixtures.yml@refs/heads/main'
    &&['schedule','push','workflow_dispatch'].includes(claims.event_name)
    &&claims.nbf<=timestamp&&claims.exp>timestamp,'Unauthorized.',401);
  const response=await fetch(issuer+'/.well-known/jwks',{signal:AbortSignal.timeout(8000)});
  const jwk=(await response.json()).keys.find(item=>item.kid===header.kid);
  check(jwk,'Unauthorized.',401);
  const publicKey=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  const verified=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',publicKey,decode(parts[2]),
    new TextEncoder().encode(parts[0]+'.'+parts[1]));
  check(verified,'Unauthorized.',401);
}
async function importProvider(env,data) {
  const {provider,events,error}=data;
  const configs={
    s2:['Server 2 · Fawasp','https://appadmin.deportesx.sbs/feeds/fawasp/channels.json'],
    s3:['Server 3 · TimStreams','https://tim-streams.com/api/live-upcoming'],
    s4:['Server 4 · DaddyLive','https://thedaddy.li/'],
    s5:['Server 5 · StreamXHD','https://streamxhd1.com/eventos.json']
  };
  check(Object.hasOwn(configs,provider)&&Array.isArray(events)&&events.length<=500,'Invalid provider.');
  const state=await read(env);
  if (provider !== 'fixtures' && !events.length) {
    const previous = state.rows.filter(r=>r.feed===provider&&active(r));
    let feed=state.feeds.find(f=>f.feed===provider);
    if (feed) feed.error=text(error)||'Waiting for playable streams.';
    await save(env,state);
    return json({total:previous.length,playable:previous.filter(r=>r.routes.length).length});
  }
  let feed=state.feeds.find(f=>f.feed===provider);
  if(!feed){
    const [name,url]=configs[provider];
    feed={feed:provider,name,url,adapter:'json-sport',automated:true};
    state.feeds.push(feed);
  }
  if(feed.removed)return json({total:0,playable:0,disabled:true});
  const existing=new Map(state.rows.filter(r=>r.feed===provider).map(r=>[r.key,r]));
  const next=new Map();
  for(const event of events){
    check(new RegExp('^'+provider+'-[a-f0-9]{16}$').test(event.id),'Invalid event ID.');
    const id=provider+':event:'+event.id;
    const old=existing.get(id);
    const end=Date.parse(event.ends_at);
    if(end<=now())continue;
    const kind=event.kind==='channel'?'channel':'event';
    const row=listing({kind,title:event.title,category:event.category,start:event.starts_at,
      end,routes:event.routes},old||{key:id,kind,version:0},provider);
    row.original=row.routes;
    for(const field of old?.edits||[])row[field]=old[field];
    row.expiresAt=row.end;
    row.active=row.streams=row.routes;
    if(old&&['title','category','start','end','routes'].every(k=>JSON.stringify(old[k])===JSON.stringify(row[k])))row.version=old.version;
    next.set(id,row);
  }
  for(const [id,row] of existing){
    if(!next.has(id)&&(row.deleted||row.expiresAt>now()))next.set(id,row);
  }
  state.rows=state.rows.filter(r=>r.feed!==provider).concat([...next.values()]);
  const current=[...next.values()].filter(active);
  const playable=current.filter(r=>r.routes.length).length;
  feed.total=current.length;
  feed.error=text(error)||(!playable?'Waiting for playable streams.':'');
  if(!error)feed.synced=new Date().toISOString();
  await save(env,state);
  return json({total:feed.total,playable});
}
async function importFixtures(request,env) {
  await verifyWorkflow(request);
  const data=await request.json();
  if(data.provider)return importProvider(env,data);
  const {events,playback={}}=data;
  check(Array.isArray(events)&&events.length>0&&events.length<=500,'Invalid fixture list.');
  const state=await read(env);
  const sources={};
  for(const [channel,source] of Object.entries(playback)) {
    const url=new URL(source.hlsUrl);
    check(/^\d{1,3}$/.test(channel)&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
      (url.hostname==='candyshop.st'||url.hostname.endsWith('.candyshop.st'))&&
      url.pathname==='/live3/H'+channel+'/index.m3u8'&&Number.isFinite(source.expiresAt)&&
      source.expiresAt===Number(url.searchParams.get('e'))*1000,'Invalid playback source.');
    if(source.expiresAt>now()+30000)sources[channel]={...source,checkedAt:now()};
  }
  for(const [channel,source] of Object.entries(state.playback||{})) {
    if(!sources[channel]&&source.expiresAt>now()+30000&&source.checkedAt>now()-900000)sources[channel]=source;
  }
  state.playback=sources;
  const existing=new Map(state.rows.filter(r=>r.feed==='fixtures').map(r=>[r.key,r]));
  const next=new Map();
  for(const event of events) {
    check(/^s1-[a-f0-9]{16}$/.test(event.id),'Invalid fixture identifier.');
    const id='fixtures:event:'+event.id;
    const old=existing.get(id);
    const end=Date.parse(event.ends_at);
    if(end<=now())continue;
    const row=listing({kind:'event',title:event.title,category:event.category,start:event.starts_at,end},
      old||{key:id,kind:'event',version:0},'fixtures');
    row.channels=(event.channels||[]).filter(c=>Number.isInteger(c.channel)&&c.channel>0&&c.channel<=999)
      .map(c=>({channel:c.channel,label:text(c.label,80)}));
    for(const field of old?.edits||[])row[field]=old[field];
    row.expiresAt=row.end;
    if(old&&['title','category','start','end'].every(k=>old[k]===row[k]))row.version=old.version;
    next.set(id,row);
  }
  check(next.size,'No current fixtures.');
  for(const [id,row] of existing) {
    if(!next.has(id)&&row.expiresAt>now()&&(row.deleted||row.routes.length))next.set(id,row);
  }
  state.rows=state.rows.filter(r=>r.feed!=='fixtures').concat([...next.values()]);
  const playable=catalog(state).items.filter(r=>r.sourceFeed==='fixtures').length;
  state.fixtures={total:next.size,playable,synced:new Date().toISOString()};
  await save(env,state);
  return json(state.fixtures);
}
async function signIn(env, request, data) {
  const ip=request.headers.get('CF-Connecting-IP')||'local';
  const rate=await statement(env,'INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(ip) DO UPDATE SET count=CASE WHEN until<? THEN 1 ELSE count+1 END,until=CASE WHEN until<? THEN excluded.until ELSE until END RETURNING count',ip,now()+600000,now(),now()).first();
  check(rate.count<=6,'Try again in ten minutes.',429);
  const bytes=new TextEncoder();
  const digest=async value=>crypto.subtle.digest('SHA-256',bytes.encode(value));
  check(env.ADMIN_PASSWORD&&crypto.subtle.timingSafeEqual(await digest(data.password),await digest(env.ADMIN_PASSWORD)),'Incorrect password.',401);
  const token=key()+key();
  await env.DB.batch([statement(env,'DELETE FROM attempts WHERE ip=? OR until<?',ip,now()),
    statement(env,'DELETE FROM sessions WHERE expires<?',now()),
    statement(env,'INSERT INTO sessions VALUES(?,?)',token,now()+43200000)]);
  const response=json({ok:true});
  response.headers.set('Set-Cookie','__Host-pirlo='+token+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200');
  return response;
}
async function firebase(env, topic, data, validateOnly=false) {
  check(env.FIREBASE,'Firebase is unavailable.',503);
  const account=JSON.parse(env.FIREBASE);
  const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  const bytes=new TextEncoder();
  const part=value=>encode(bytes.encode(JSON.stringify(value)));
  const aud='https://oauth2.googleapis.com/token';
  const iat=Math.floor(now()/1000);
  const claims=part({alg:'RS256',typ:'JWT'})+'.'+part({iss:account.client_email,
    scope:'https://www.googleapis.com/auth/firebase.messaging',aud,iat,exp:iat+900});
  const der=Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g,'')),c=>c.charCodeAt(0));
  const signingKey=await crypto.subtle.importKey('pkcs8',der,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',signingKey,bytes.encode(claims));
  const auth=await fetch(aud,{method:'POST',body:new URLSearchParams({
    grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:claims+'.'+encode(new Uint8Array(signature))})});
  check(auth.ok,'Unable to authorize Firebase.',502);
  const token=(await auth.json()).access_token;
  const response=await fetch('https://fcm.googleapis.com/v1/projects/'+account.project_id+'/messages:send',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({validate_only:validateOnly,message:{topic,data,android:{priority:'high',ttl:'1800s'}}})});
  check(response.ok,'Firebase rejected the notification.',502);
}
async function deliver(env,state) {
  const o=state.operations;
  const row=state.rows.find(r=>r.key===o.alertKey&&active(r)&&r.kind==='event');
  check(row&&o.push&&o.alerts&&o.notice&&(!o.expireAt||o.expireAt>now()),'Select an active match and message.');
  check(!state.sent&&!state.sending,'Notification already sent or in progress.',409);
  state.sending=true;
  state.queued=null;
  await save(env,state);
  try {
    await firebase(env,'pirlo_match_alerts',{title:o.notice,body:o.noticeEn||o.notice,
      match_id:row.appId,alert_id:o.campaign.replaceAll('-','')});
    state.sent=new Date().toISOString();
  } finally {
    state.sending=false;
    await save(env,state);
  }
  return {sent:state.sent};
}
async function admin(request,env,path) {
  const post=request.method==='POST';
  check(post||request.method==='GET','Method not allowed.',405);
  if(post)check(request.headers.get('Origin')===origin&&request.headers.get('Content-Type')==='application/json','Invalid request.',403);
  const data=post?await request.json():{};
  if(post&&path==='login')return signIn(env,request,data);
  const token=request.headers.get('Cookie')?.match(/(?:^|; )__Host-pirlo=([^;]+)/)?.[1]||'';
  check(await statement(env,'SELECT 1 FROM sessions WHERE token=? AND expires>?',token,now()).first(),'Sign in to continue.',401);
  if(post&&path==='logout') {
    await statement(env,'DELETE FROM sessions WHERE token=?',token).run();
    return json({ok:true});
  }
  const state=await read(env);
  if(!post&&path==='data') {
    const {playback,...dashboard}=state;
    dashboard.rows=state.rows.map(r=>r.feed==='fixtures'&&!r.edits?.includes('routes')&&fixtureSources(state,r).length?
      {...r,format:'hls',automatic:true}:r);
    return json({...dashboard,feeds:state.feeds.filter(f=>!f.removed),
    removedFeeds:state.feeds.filter(f=>f.removed),pushReady:!!env.FIREBASE,counts:{},daily:[]});
  }
  check(post,'Not found.',404);
  let result={ok:true},title='';
  if(path==='firebase-check') {
    await firebase(env,'pirlo_updates',{type:'update',title:'Validation',body:'Validation'},true);
    return json({validated:true});
  } else if(path==='release-push') {
    check(text(data.title)&&text(data.body),'Enter a title and message.');
    await firebase(env,'pirlo_updates',{type:'update',title:text(data.title,100),body:text(data.body)});
    return json({sent:new Date().toISOString()});
  } else if(path==='push') {
    check(data.campaign===state.operations.campaign,'Reload the notification.');
    if(data.cancel)state.queued=null;
    else if(state.operations.publishAt>now())state.queued=data.campaign;
    else return json(await deliver(env,state));
    result={queued:state.queued};title='Notification schedule';
  } else if(path==='save') {
    const old=state.rows.find(r=>r.key===data.key);
    check(!data.key||old?.version===data.version,'Listing changed. Reload and retry.',409);
    const row=listing(data,old,old?.feed);
    if(old&&old.feed!=='manual') {
      row.edits=[...new Set([...(old.edits||[]),...['title','category','start','end','routes'].filter(k=>Object.hasOwn(data,k))])];
      if(data.resetRoutes){
        row.routes=row.active=row.streams=old.original;
        row.edits=row.edits.filter(k=>k!=='routes');
        const formats=new Set(row.routes.map(r=>r.format));
        row.format=formats.size>1?'mixed':row.routes[0]?.format||'unknown';
      }
    }
    state.rows=state.rows.filter(r=>r.key!==row.key);
    state.rows.push(row);
    result=row;title=row.title;
  } else if(path==='add-feed'||path==='edit-feed') {
    const feed=state.feeds.find(f=>f.feed===data.feed)||{feed:'json~'+key(),adapter:data.adapter};
    check(['json','json-tv','json-sport'].includes(feed.adapter)&&text(data.name),'Select a JSON source.');
    check(!feed.automated,'This source is managed by GitHub Actions.');
    Object.assign(feed,{name:text(data.name,70),url:urlOf(data.url,true)});
    await sync(state,feed);
    if(!state.feeds.includes(feed))state.feeds.push(feed);
    result=feed;title=feed.name;
  } else if(path==='sync') {
    result=await refresh(state,data.feed);
    title='Catalog';
  } else if(path==='delete-feed'||path==='restore-feed') {
    const feed=state.feeds.find(f=>f.feed===data.feed);
    check(feed,'Source unavailable.');
    feed.removed=path==='delete-feed';
    for(const row of state.rows.filter(r=>r.feed===feed.feed))row.missing=feed.removed;
    if(!feed.removed)await sync(state,feed);
    title=feed.name;
  } else if(path==='mapping') {
    if(data.remove)state.mappings=state.mappings.filter(m=>m.id!==data.remove);
    else {
      const a=state.rows.find(r=>r.key===data.src),b=state.rows.find(r=>r.key===data.target);
      check(data.kind==='league'||(a&&b&&a!==b&&active(a)&&active(b)),'Invalid mapping.');
      state.mappings.push({id:key(),kind:data.kind,src:data.src,target:data.target,meta:{from:a?.title||data.src,to:b?.title||data.target,sourceFeed:a?.feed,targetFeed:b?.feed,start:b?.start}});
    }
    title='Mapping';
  } else if(path==='operations') {
    const o=state.operations;
    const allowed={operations:['code','minimum','updates','forceUpdate','notes','updateMode'],advertising:['admob','appodeal','banner','eventsNative','playerReturn','adGap'],notifications:['notice','noticeEn','alertKey','alerts','push','publishAt','expireAt']};
    check(Object.hasOwn(allowed,data.section),'Invalid settings.');
    for(const field of allowed[data.section])if(Object.hasOwn(data,field))o[field]=data[field];
    if(data.section==='notifications'){o.campaign=key();state.sent=null;state.queued=null;state.sending=false}
    check(!o.updates||Number.isInteger(o.code)&&o.code>0&&o.minimum<=o.code,'Check the version numbers.');
    check(!o.forceUpdate||o.minimum>0,'Set a minimum version for forced updates.');
    check(o.admob||o.appodeal,'Select at least one ad network.');
    result=o;title=data.section;
  } else if(path==='hero-upload'||path==='hero-clear') {
    if(path==='hero-clear')state.hero={};
    else {
      check(['portrait','landscape'].includes(data.kind)&&['image/png','image/jpeg','image/webp'].includes(data.mime)&&data.image.length<=8000000,'Unsupported image.');
      const content=Uint8Array.from(atob(data.image),c=>c.charCodeAt(0));
      await statement(env,'INSERT OR REPLACE INTO artwork VALUES(?,?,?)',data.kind,data.mime,content).run();
      state.hero[data.kind]=origin+'/hero/'+data.kind+'?v='+key();
      result={url:state.hero[data.kind]};
    }
    title='Home artwork';
  } else check(false,'Not available.',404);
  state.activity.unshift({action:path,title,at:new Date().toISOString()});
  state.activity=state.activity.slice(0,50);
  await save(env,state);
  return json(result);
}
export default {
  async fetch(request,env) {
    const path=new URL(request.url).pathname;
    try {
      if(path==='/automation/fixtures'&&request.method==='POST')return await importFixtures(request,env);
      if(path.startsWith('/admin/'))return await admin(request,env,path.slice(7));
      if(!['GET','HEAD'].includes(request.method))return json({error:'Method not allowed'},405);
      if(['/v1/pirlo-catalog','/v1/catalog','/pirlo-feed/channels'].includes(path)){
        const state=await read(env), data=catalog(state), items=[];
        const feeds=new Set(state.feeds.filter(f=>!f.removed&&f.name.startsWith('TVF90')).map(f=>f.feed));
        const isNewChannel=r=>r.kind==='channel'&&feeds.has(r.sourceFeed);
        data.items.sort((a,b)=>a.rank-b.rank||Number(isNewChannel(b))-Number(isNewChannel(a)));
        const id=new URL(request.url).searchParams.get('id');
        for(const r of data.items){
          if(r.kind!=='channel')continue;
          const key=r.appId==='emergency:channel:beinxtra'?'bein-sports-xtra':feeds.has(r.sourceFeed)?r.appId.split(':').at(-1):null;
          if(!key)continue;
          if(path==='/pirlo-feed/channels'&&id===key)return json({sources:r.routes.map(s=>({...s,kind:s.format==='mpd'?'dash':'hls'}))});
          items.push({id:key,name:r.title,category:r.category});
          r.routes=[{label:'Pirlo feed',format:'dx',url:origin+'/pirlo-feed/channels?id='+encodeURIComponent(key)}];
        }
        if(path!=='/pirlo-feed/channels')return json(data);
        return id===null?json({items}):json({error:'Channel unavailable'},404);
      }
      const fixture=path.match(/^\/v1\/fixtures\/(s1-[a-f0-9]{16})\/sources$/);
      if(fixture) {
        const state=await read(env);
        const row=state.rows.find(r=>r.key==='fixtures:event:'+fixture[1]);
        check(row&&active(row)&&!row.edits?.includes('routes'),'Match unavailable.',404);
        return json({sources:fixtureSources(state,row)});
      }
      if(path==='/api.php'||path==='/v1/settings')return json(settings(await read(env)));
      if(path.startsWith('/hero/')) {
        const kind=path.slice(6);
        const row=await statement(env,'SELECT mime,content FROM artwork WHERE kind=?',kind).first();
        check(row&&(await read(env)).hero[kind],'Not found.',404);
        return new Response(new Uint8Array(row.content),{headers:{'Content-Type':row.mime,'X-Content-Type-Options':'nosniff'}});
      }
      check(['/','/index.html','/admin.css','/admin.js'].includes(path),'Not found.',404);
      if(new URL(request.url).origin!==origin)return Response.redirect(origin+path,302);
      const page=await fetch(pages+path,{redirect:'follow'});
      const response=new Response(page.body,page);
      response.headers.set('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      response.headers.set('X-Content-Type-Options','nosniff');
      return response;
    } catch(error) {return json({error:error.status?error.message:'Unable to process this request.'},error.status||500)}
  },
  async scheduled(event,env) {
    const state=await read(env);
    if(state.queued&&state.operations.publishAt<=now()){
      if(state.operations.expireAt&&state.operations.expireAt<=now()){state.queued=null;await save(env,state)}
      else await deliver(env,state);
    }
    if(new Date(event.scheduledTime).getUTCMinutes()%5===0&&state.feeds.some(f=>!f.removed)){
      await refresh(state);await save(env,state);
    }
  }
};
