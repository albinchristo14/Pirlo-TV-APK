import {createHash} from 'node:crypto';

const id=(provider,parts)=>provider+'-'+createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,16);
const request=url=>fetch(url,{redirect:'error',signal:AbortSignal.timeout(8000)});

async function download(url) {
  const response=await request(url);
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

function playlist(text) {
  if(!text.trimStart().startsWith('#EXTM3U'))throw new Error('Invalid playlist');
  const channels=[];
  let entry;
  for(const line of text.split(/\r?\n/)){
    if(line.startsWith('#EXTINF:')){
      const name=line.slice(line.lastIndexOf(',')+1).trim();
      const category=line.match(/group-title="([^"]*)"/)?.[1];
      entry={name,category,id:line.match(/tvg-id="([^"]*)"/)?.[1]||name};
    }else if(entry&&line.startsWith('https://')){
      channels.push({...entry,streams:[{url:line.trim(),label:entry.name}]});
      entry=null;
    }
  }
  return {channels};
}

async function server2() {
  for(const kind of ['events','channels']){
    try {
      const raw=JSON.parse(await download('https://appadmin.deportesx.sbs/feeds/fawasp/'+kind+'.json'));
      const events=fawasp(raw);
      if(events.length)return events;
    }catch{
      // The original VPS may be unavailable. Try the next configured feed.
    }
  }
  return fawasp(playlist(await download('https://fawasp.pages.dev/playlist.txt')));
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

async function directRoute(source) {
  const url=new URL(source.url);
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||!/\.(m3u8|mpd)$/i.test(url.pathname))return;
  const format=url.pathname.endsWith('.mpd')?'mpd':'hls';
  const body=await download(url.href);
  if(format==='hls'?!body.trimStart().startsWith('#EXTM3U')||!/#EXTINF:|#EXT-X-STREAM-INF:/.test(body):!/<MPD[\s>]/.test(body))return;
  return {url:url.href,format,label:source.label||format.toUpperCase()};
}

export async function refreshProvider(provider,localTime) {
  try {
    const rows=provider==='s2'?await server2():streamxhd(JSON.parse(await download('https://streamxhd1.com/eventos.json')),localTime);
    const events=rows.filter(r=>r.title&&Date.parse(r.ends_at)>Date.now());
    for(const event of events){
      const sources=event.sources;
      delete event.sources;
      event.routes=[];
      if(Date.parse(event.starts_at)>Date.now()+15*60000)continue;
      for(const source of sources){
        try {
          const route=await directRoute(source);
          if(route)event.routes.push(route);
        }catch{
          // A failed stream must not prevent the rest of the schedule from importing.
        }
      }
    }
    return {provider,events};
  }catch(error){
    return {provider,events:[],error:provider==='s2'?'Fawasp unavailable. '+(error.message.startsWith('HTTP ')?error.message:'Feed request failed.'): 'StreamXHD schedule unavailable.'};
  }
}
