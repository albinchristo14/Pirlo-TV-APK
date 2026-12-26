// Loopback only. No upstream requests, accounts or viewer records.
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Catalog} from '../catalog.mjs';
const dir=mkdtempSync(join(tmpdir(),'dx-rehearse-'));
const file=join(dir,'fixture.sqlite');
const db=new Catalog(file);
const events=Array.from({length:500},(_,i)=>({
 id:String(i),title:'Match '+i+' vs '+(i+500),category:'League '+i%24,
 starts_at:'2026-12-14T14:00:00Z',streams:[{label:'Arena',url:'https://media.invalid/'+createHash('sha256').update(String(i)).digest('hex')+'.m3u8'}]
}));
const {feed}=db.addFeed({name:'Fixture',adapter:'json',url:'https://fixture.invalid/feed'},{events});
try{db.sync(feed,'https://fixture.invalid/feed',{events:[]});throw Error('empty import accepted')}
catch(e){if(e.message==='empty import accepted'||db.published().length!==500)throw e}
db.db.close();
const playlist=readFileSync('app/src/main/assets/check.m3u8'),segment=readFileSync('app/src/main/assets/part0.ts');
const host='127.0.0.1';
const fixture=http.createServer((req,res)=>{
 if(req.url==='/failed'){res.writeHead(503);return res.end()}
 if(!['/check.m3u8','/part0.ts'].includes(req.url)){res.writeHead(404);return res.end()}
 res.end(req.url==='/check.m3u8'?playlist:segment);
});
fixture.listen(0,host);await once(fixture,'listening');
const media=fixture.address().port;
const server=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{env:{...process.env,SKIP_SYNC:'1',PORT:'3199',DB_FILE:file,DX_HASH:randomBytes(32).toString('hex')},stdio:['ignore','pipe','inherit']});
const agent=new http.Agent({keepAlive:true,maxSockets:128});
function get(port,path,status=200,headers={}){
 return new Promise((resolve,reject)=>{
  const req=http.get({host,port,path,agent,headers},res=>{
   let size=0;
   res.on('data',b=>size+=b.length);
   res.on('error',reject);
   res.on('end',()=>res.statusCode===status?resolve({size,headers:res.headers}):reject(Error('HTTP '+res.statusCode)));
  });
  req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('Timeout')));
 });
}
const start=performance.now.bind(performance);
function stats(samples){
 samples.sort((a,b)=>a-b);
 const q=p=>Math.round(samples[Math.ceil(samples.length*p)-1]*100)/100;
 return {p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)};
}
try{
 await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('API startup failed')})]);
 const raw=await get(3199,'/v1/catalog');
 const tag=raw.headers.etag;
 if(!tag)throw Error('ETag missing');
 const report={catalogItems:500,rawBytes:raw.size,emptyFeedRetained:true,scenarios:[]};
 for(const [mode,n,ms] of [['cold',10000,60000],['burstFailover',2000,5000]]){
  const cold=mode==='cold', times=[],api=[],tasks=[];
  let failures=0,bytes=0,peak=0,inflight=0;
  const epoch=start();
  async function viewer(){
   const t=start();peak=Math.max(peak,++inflight);
   try{
    const response=await get(3199,'/v1/catalog',cold?200:304,cold?{'Accept-Encoding':'gzip'}:{'If-None-Match':tag});
    if(cold?response.headers['content-encoding']!=='gzip'||!response.size:response.size!==0)throw Error('response mismatch');
    bytes+=response.size;api.push(start()-t);
    if(!cold)await get(media,'/failed',503);
    if((await get(media,'/check.m3u8')).size!==playlist.length||(await get(media,'/part0.ts')).size!==segment.length)throw Error('truncated');
    times.push(start()-t);
   }catch(e){if(!failures)console.error(e.message);failures++}
   finally{inflight--}
  }
  for(let i=0;i<n;i++){
   const wait=epoch+i*ms/n-start();
   if(wait>1)await sleep(wait);
   tasks.push(viewer());
  }
  await Promise.all(tasks);
  const sample={mode,starts:n,completed:times.length,failures,elapsedMs:Math.round(start()-epoch),peakInFlight:peak,catalogBytes:bytes,apiMs:stats(api),throughFirstSegmentMs:stats(times)};
  console.log(sample);report.scenarios.push(sample);if(failures)process.exitCode=1;
 }
 writeFileSync('build/rehearsal.json',JSON.stringify(report,null,2));
}finally{
 agent.destroy();fixture.close();server.kill();if(server.exitCode===null&&!server.signalCode)await once(server,'exit');
 rmSync(dir,{recursive:true,force:true});
}
