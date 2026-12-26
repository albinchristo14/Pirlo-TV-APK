import {gzipSync} from 'node:zlib';
import http from 'node:http';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Catalog,check,download,adapterOf} from './catalog.mjs';

const origin=process.env.ORIGIN||'http://127.0.0.1:3179';
const secure=origin.startsWith('https:');
const secret=process.env.DX_HASH;
if(!/^[a-f0-9]{64}$/.test(secret))throw Error('DX_HASH is required');
const db=new Catalog(process.env.DB_FILE||':memory:');
import {operations} from './operations.mjs';
import {sendPush,sendUpdatePush} from './push.mjs';
import {windowed,scoreboard} from './scores.mjs';
import {publish,releases,legacyCatalogRows} from './bridge.mjs';
import {createReadStream,statSync,existsSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
const heroDir=()=>process.env.PIRLO_HERO_DIR||'/var/lib/pirlo-app/hero';
function heroUrl(kind){
  for(const ext of ['jpg','png','webp'])if(existsSync(heroDir()+'/'+kind+'.'+ext))return origin+'/hero/'+kind+'.'+ext;
  return null;
}
const scores=scoreboard(db);
const ops=operations(db);
// All catalog mutations go through this process. Metrics and login traffic never evict a snapshot.
let cached, pirloCached;
let bridgeTimer=null;
function scheduleBridge(){
  if(bridgeTimer)return;
  bridgeTimer=setTimeout(()=>{
    bridgeTimer=null;
    try{publish(db,ops)}catch(e){db.audit('Pirlo bridge',e.message)}
  },250);
  bridgeTimer.unref();
}
function changed(value){cached=null;pirloCached=null;scheduleBridge();return value}
function snapshot(){
  const now=Date.now();
  if(!cached||now>=cached.until){
    const items=windowed(db.published(now),now);
    const until=items.reduce((t,r)=>Math.min(t,r.expiresAt??Infinity,r.opensAt??Infinity),ops.boundary(now));
    const raw=Buffer.from(JSON.stringify({version:1,operations:ops.publicSettings(now),items}));
    const hash=createHash('sha256').update(raw).digest('hex');
    cached={until,raw,gzip:gzipSync(raw,{level:4}),etag:'W/"'+hash+'"'};
  }
  return cached;
}
function pirloSnapshot(){
  const now=Date.now();
  if(!pirloCached||now>=pirloCached.until){
    const rows=legacyCatalogRows(db,db.published(now,true)).map(row=>({...row,hasSources:row.routes.length>0}));
    const items=rows.map(row=>{
      if(!Number.isFinite(Date.parse(row.start)))return row;
      const available=windowed([row],now)[0];
      return {...available,routes:available.routes??[]};
    });
    const until=items.reduce((end,row)=>Math.min(end,row.expiresAt??Infinity,row.opensAt??Infinity),now+15000);
    const raw=Buffer.from(JSON.stringify({version:1,items}));
    pirloCached={until,raw,gzip:gzipSync(raw,{level:4})};
  }
  return pirloCached;
}
const keyFile=process.env.CREDENTIALS_DIRECTORY?process.env.CREDENTIALS_DIRECTORY+'/push.pem':null;
const pushReady=!!keyFile&&!!process.env.DX_PUSH;
let sending=false;
db.db.exec('CREATE TABLE IF NOT EXISTS push_sent(campaign TEXT PRIMARY KEY, sent TEXT)');
const sent=id=>id?db.db.prepare('SELECT sent FROM push_sent WHERE campaign=?').get(id)?.sent:null;
db.db.exec('CREATE TABLE IF NOT EXISTS push_queue(campaign TEXT PRIMARY KEY,due INTEGER)');
db.db.exec('CREATE TABLE IF NOT EXISTS release_pushes(seq INTEGER PRIMARY KEY,at TEXT,title TEXT,body TEXT,result TEXT)');
const lastReleasePush=()=>db.db.prepare('SELECT * FROM release_pushes ORDER BY seq DESC LIMIT 1').get()||null;
const queue=db.db.prepare('SELECT campaign,due FROM push_queue LIMIT 1');
const clearQueue=()=>db.db.exec('DELETE FROM push_queue');
async function dispatch(o){
  sending=true;
  try{
    await sendPush(keyFile,o.campaign,o);
    const at=new Date().toISOString();
    db.db.prepare('INSERT INTO push_sent VALUES(?,?)').run(o.campaign,at);
    db.audit('Firebase','Campaign accepted by FCM');
    return at;
  }catch{
    db.audit('Firebase','Push failed');
    check(false,'Push failed. Scheduled checks are still active.',502);
  }finally{sending=false}
}
async function deliverDue(){
  if(sending||!pushReady)return;
  const job=queue.get();
  if(!job||job.due>Date.now())return;
  const o=ops.publicSettings();
  // Claim once. A network failure can be retried explicitly in admin.
  clearQueue();
  if(o.push&&o.campaign===job.campaign&&!sent(job.campaign)&&Date.now()-job.due<1800000){
    try{await dispatch(o)}catch{/* failure recorded in activity */}
  }else db.audit('Firebase','Skipped outdated campaign');
}
setInterval(deliverDue,15000).unref();
const sessions=new Map(), running=new Set(), failures=new Map();
function websiteSources(key){
  const item=db.get(key);
  if(item.feed!=='dx-tv')return [];
  const snapshot=process.env.WEBSITE_SNAPSHOT;
  if(!snapshot)return [];
  const entries=JSON.parse(readFileSync(snapshot,'utf8'));
  return Object.hasOwn(entries,item.id)?entries[item.id]:[];
}
function describe(item){
  return db.describe(item,Object.fromEntries(db.feeds().map(f=>[f.feed,f.url])));
}
async function inspect(data){
  const item=describe(db.get(data.key));
  const source=[...item.active,...item.original].find(r=>r.url===data.url&&r.format===data.format);
  check(source&&['eva','dx'].includes(source.format),'Save the source URL before inspecting it.');
  let rows;
  try{rows=(await download(source.url)).sources}catch{}
  check(Array.isArray(rows)&&rows.length,'No live options returned. The provider may be off air or MPD-only.',422);
  return rows.slice(0,100).map((s,slot)=>{
    const path=typeof s.path==='string'&&s.path.startsWith('/embed/media/')?new URL(s.path,source.url).href:'';
    const ref=path||s.url||s.watchId||'';
    return {slot,label:s.label||'Option '+(slot+1),kind:s.kind||'HLS',ref};
  });
}
const files=new Map(['index.html','admin.css','admin.js'].map(name=>['/'+name,readFileSync(new URL('public/'+name,import.meta.url))]));
const cookie=(value,lifetime)=>'dxadmin='+value+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+lifetime+(secure?'; Secure':'');
async function sync(feed,candidate,name){
  check(!running.has(feed),'Already updating. Try again shortly.',409);
  const current=db.getFeed(feed);
  const source=db.validateFeed({name:name??current.name,adapter:adapterOf(feed),url:candidate??current.url},feed);
  if(name!==undefined&&source.url===current.url)return changed(db.renameFeed(feed,source.name));
  running.add(feed);
  try{
    const data=await download(source.url);
    return changed(db.sync(feed,source.url,data,{name:source.name}));
  }catch(e){
    const message=e.status?e.message:/^HTTP \d+$/.test(e.message)?e.message:'Feed unavailable or invalid.';
    if(current.url===source.url)db.db.prepare('UPDATE feeds SET error=? WHERE feed=?').run(message,feed);
    check(false,message+' Last good import retained.',422);
  }finally{running.delete(feed)}
}
async function refresh(){
  await Promise.allSettled(db.feeds().map(s=>sync(s.feed)));
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  function send(value,status=200){
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(value));
  }
  try{
    const path=new URL(req.url,origin).pathname==='/'?'/index.html':new URL(req.url,origin).pathname;
    const get=req.method==='GET';
    if(get&&files.has(path)){
      res.setHeader('Content-Type',({'/index.html':'text/html','/admin.css':'text/css','/admin.js':'text/javascript'})[path]+'; charset=utf-8');
      return res.end(files.get(path));
    }
    if(get&&path==='/v1/scores')return send(scores());
    if(get&&path==='/v1/catalog'){
      const {etag,gzip,raw,until}=snapshot();
      res.setHeader('Cache-Control','public,max-age='+Math.max(0,Math.min(15,Math.floor((until-Date.now())/1000))));
      res.setHeader('ETag',etag);
      res.setHeader('Vary','Accept-Encoding');
      const tags=(req.headers['if-none-match']||'').split(',').map(value=>value.trim().replace(/^W\//,''));
      if(tags.includes('*')||tags.includes(etag.slice(2))){res.writeHead(304);return res.end()}
      const encoding=(req.headers['accept-encoding']||'').split(',').find(e=>/^gzip\s*(;|$)/i.test(e.trim()));
      const compressed=encoding&&!/;\s*q\s*=\s*0(?:\.0*)?\s*$/i.test(encoding);
      if(compressed)res.setHeader('Content-Encoding','gzip');
      const body=compressed?gzip:raw;
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':body.length});
      return res.end(body);
    }
    if(get&&path==='/v1/pirlo-catalog'){
      const {raw,gzip}=pirloSnapshot();
      const encoding=(req.headers['accept-encoding']||'').split(',').find(e=>/^\s*gzip\s*(;|$)/i.test(e));
      const compressed=encoding&&!/;\s*q\s*=\s*0(?:\.0*)?\s*$/i.test(encoding);
      res.setHeader('Vary','Accept-Encoding');
      if(compressed)res.setHeader('Content-Encoding','gzip');
      const body=compressed?gzip:raw;
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':body.length});
      return res.end(body);
    }
    if(get&&path==='/v1/settings')return send(ops.publicSettings());
    if(get&&path.startsWith('/hero/')){
      const name=path.slice(6);
      const kinds=['portrait','landscape'],exts=['jpg','png','webp'];
      const ok=kinds.some(k=>exts.some(e=>name===k+'.'+e));
      const file=heroDir()+'/'+name;
      check(ok&&existsSync(file),'Artwork unavailable.',404);
      res.writeHead(200,{'Content-Type':{jpg:'image/jpeg',png:'image/png',webp:'image/webp'}[name.split('.').pop()],
        'Cache-Control':'public, max-age=300','Content-Length':statSync(file).size});
      return createReadStream(file).pipe(res);
    }
    if(req.method==='POST'&&path==='/v1/count'&&req.headers['content-type']==='application/json'){
      let body='';
      for await(const chunk of req){body+=chunk;check(body.length<=64,'Invalid metric');}
      let event;
      try{event=JSON.parse(body)}catch{check(false,'Invalid metric')}
      ops.record(event?.metric,secure?req.headers['x-real-ip']:req.socket.remoteAddress,event.value);
      return send({ok:true});
    }
    check(path.startsWith('/admin/'),'Not found',404);
    let data={};
    if(!get){
      check(req.method==='POST'&&req.headers.origin===origin&&req.headers['content-type']==='application/json','Invalid request.',403);
      let body='';
      req.setEncoding('utf8');
      const cap=path==='/admin/hero-upload'?8_000_000:120000;
      for await(const chunk of req){body+=chunk;check(body.length<=cap,'Request too large.',413)}
      try {data=JSON.parse(body)} catch{check(false,'Invalid JSON.')}
      check(data&&typeof data==='object','Invalid data.');
    }
    const sid=req.headers.cookie?.match(/(?:^|; )dxadmin=([a-f0-9]{64})/)?.[1];
    if(!get&&path==='/admin/login'){
      const ip=secure?req.headers['x-real-ip']:req.socket.remoteAddress;
      const bad=(failures.get(ip)||[]).filter(t=>Date.now()-t<600000);
      check(bad.length<8,'Please wait ten minutes before retrying.',429);
      const actual=createHash('sha256').update(String(data.password)).digest();
      if(!timingSafeEqual(actual,Buffer.from(secret,'hex'))){
        failures.set(ip,[...bad,Date.now()]);check(false,'Incorrect password.',401);
      }
      failures.delete(ip);
      const token=randomBytes(32).toString('hex');
      sessions.set(token,Date.now()+43200000);
      res.setHeader('Set-Cookie',cookie(token,43200));return send({ok:true});
    }
    check(sessions.get(sid)>Date.now(),'Sign in to continue.',401);
    if(get&&path==='/admin/data'){
      const rows=db.adminRows();
      return send({rows,mappings:db.mappings(),pushReady,queued:queue.get()?.campaign,sent:sent(ops.settings().campaign),operations:ops.settings(),counts:ops.report(),daily:ops.daily(),feeds:db.feeds().map(f=>({...f,adapter:adapterOf(f.feed)})),removedFeeds:db.feeds(true).map(f=>({...f,adapter:adapterOf(f.feed)})),activity:db.db.prepare('SELECT * FROM activity ORDER BY seq DESC LIMIT 50').all(),releases:releases(),releasePush:lastReleasePush(),hero:{portrait:heroUrl('portrait'),landscape:heroUrl('landscape')}});
    }
    if(get&&path==='/admin/release-download'){
      const code=Number(new URL(req.url,origin).searchParams.get('code'));
      const row=releases().find(r=>r.version_code===code);
      const file=(process.env.PIRLO_RELEASES||'/opt/pirlotv-admin/releases')+'/'+code+'.apk';
      check(Number.isInteger(code)&&row&&existsSync(file),'Release unavailable.',404);
      res.writeHead(200,{'Content-Type':'application/vnd.android.package-archive',
        'Content-Disposition':'attachment; filename="Pirlo-TV-'+row.version_name+'-vc'+code+'.apk"',
        'Content-Length':statSync(file).size});
      return createReadStream(file).pipe(res);
    }
    if(!get&&path==='/admin/hero-upload'){
      const kind=data.kind==='landscape'?'landscape':'portrait';
      const mime=String(data.mime||'');
      const ext={ 'image/jpeg':'jpg','image/png':'png','image/webp':'webp' }[mime];
      check(ext,'Use a JPG, PNG or WebP image.');
      const buffer=Buffer.from(String(data.image||''),'base64');
      check(buffer.length>0&&buffer.length<=6_000_000,'Image must be under 6 MB.');
      const magic={jpg:b=>b[0]===0xFF&&b[1]===0xD8&&b[2]===0xFF,
        png:b=>b[0]===0x89&&b[1]===0x50&&b[2]===0x4E&&b[3]===0x47,
        webp:b=>b.toString('latin1',0,4)==='RIFF'&&b.toString('latin1',8,12)==='WEBP'}[ext];
      check(magic(buffer),'The file does not look like a '+ext.toUpperCase()+' image.');
      mkdirSync(heroDir(),{recursive:true});
      for(const other of ['jpg','png','webp'])if(other!==ext){
        const old=heroDir()+'/'+kind+'.'+other;
        if(existsSync(old))rmSync(old);
      }
      writeFileSync(heroDir()+'/'+kind+'.'+ext,buffer);
      db.audit('Hero artwork','Uploaded '+kind+'.'+ext);
      scheduleBridge();
      return send({url:origin+'/hero/'+kind+'.'+ext});
    }
    if(!get&&path==='/admin/hero-clear'){
      for(const kind of ['portrait','landscape'])for(const ext of ['jpg','png','webp']){
        const file=heroDir()+'/'+kind+'.'+ext;
        if(existsSync(file))rmSync(file);
      }
      db.audit('Hero artwork','Removed uploaded hero');
      scheduleBridge();
      return send({ok:true});
    }
    if(!get&&path==='/admin/release-push'){
      check(pushReady,'Firebase credentials are unavailable on this server.',409);
      check(!sending,'Wait for the current push to finish.',409);
      const title=String(data.title||'').trim(),body=String(data.body||'').trim();
      check(title&&body&&title.length<=100&&body.length<=240,'Enter a title and message within the character limits.');
      sending=true;
      try{
        await sendUpdatePush(keyFile,{title,body});
        const at=new Date().toISOString();
        db.db.prepare('INSERT INTO release_pushes(at,title,body,result) VALUES(?,?,?,?)').run(at,title,body,'Accepted by Firebase');
        db.audit('Firebase','Update notice accepted by FCM');
        return send({sent:at});
      }catch(e){
        db.db.prepare('INSERT INTO release_pushes(at,title,body,result) VALUES(?,?,?,?)').run(new Date().toISOString(),title,body,'Failed: '+e.message);
        db.audit('Firebase','Update notice failed');
        check(false,'Push failed: '+e.message,502);
      }finally{sending=false}
    }
    if(!get&&path==='/admin/mapping')return send(changed(db.map(data)));
    if(!get&&path==='/admin/logout'){
      sessions.delete(sid);res.setHeader('Set-Cookie',cookie('',0));return send({ok:true});
    }
    if(!get&&path==='/admin/operations'){
      check(!sending,'Wait for the current push to finish.',409);
      const saved=changed(ops.save(data));
      if(!saved.push||queue.get()?.campaign!==saved.campaign)clearQueue();
      return send(saved);
    }
    if(!get&&path==='/admin/push'){
      const o=ops.settings();
      check(pushReady&&o.push&&o.alerts&&o.campaign&&data.campaign===o.campaign,'Save and reload the active campaign first.',409);
      check(!sending&&!sent(o.campaign),'Already sent or sending.',409);
      if(data.cancel===true){
        check(queue.get()?.campaign===o.campaign,'No queued campaign.',409);
        clearQueue();db.audit('Firebase','Cancelled scheduled push');return send({cancelled:true});
      }
      if(o.publishAt>Date.now()){
        check(ops.publicSettings(o.publishAt).push,'The selected listing is unavailable at delivery time.',409);
        check(data.schedule===true,'This campaign has not started.',409);
        clearQueue();
        db.db.prepare('INSERT INTO push_queue VALUES(?,?)').run(o.campaign,o.publishAt);
        db.audit('Firebase','Scheduled push');return send({queued:o.campaign});
      }
      check(!data.schedule&&ops.publicSettings().push,'Check the campaign time and refresh.',409);
      clearQueue();return send({sent:await dispatch(o)});
    }
    if(!get&&path==='/admin/save')return send(describe(changed(db.save(data.key,data))));
    if(!get&&path==='/admin/inspect')return send(await inspect(data));
    if(!get&&path==='/admin/website-sources')return send(websiteSources(data.key));
    if(!get&&path==='/admin/add-feed'){
      let body;
      try{body=await download(data.url)}catch(e){
        check(false,e.status?e.message:'Cannot fetch the feed. Check the public HTTPS URL and JSON response.',422);
      }
      return send(changed(db.addFeed(data,body)));
    }
    if(!get&&path==='/admin/edit-feed'){
      check(typeof data.name==='string'&&typeof data.url==='string','Enter the source name and URL.');
      return send({total:await sync(data.feed,data.url,data.name)});
    }
    if(!get&&(path==='/admin/delete-feed'||path==='/admin/restore-feed')){
      check(!running.has(data.feed),'Already updating. Try again shortly.',409);
      return send(changed(db.setFeedRemoved(data.feed,path==='/admin/delete-feed')));
    }
    if(!get&&path==='/admin/sync'){
      if(data.feed)return send({total:await sync(data.feed,data.url)});
      await refresh();return send({errors:db.feeds().filter(f=>f.error).map(f=>f.name)});
    }
    check(false,'Not found',404);
  }catch(error){
    if(!error.status)console.error('Request failed',error.code||error.name);
    send({error:error.status?error.message:'Unable to complete request.'},error.status||500);
  }
});
server.listen(Number(process.env.PORT||3179),'127.0.0.1',()=>{
  console.log('Pirlo admin listening');
  if(!process.env.SKIP_SYNC)refresh();
  scheduleBridge();
});
setInterval(()=>{
  for(const [k,t] of sessions)if(t<Date.now())sessions.delete(k);
  for(const [k,a] of failures)if(a.at(-1)<Date.now()-600000)failures.delete(k);
  if(!process.env.SKIP_SYNC)refresh();
},300000).unref();

