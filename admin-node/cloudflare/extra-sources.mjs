import {createHash} from 'node:crypto';

const id=(provider,parts)=>provider+'-'+createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,16);
const request=url=>fetch(url,{redirect:'error',signal:AbortSignal.timeout(8000)});
const tvfOrigin='https://deportesx.sbs';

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
  const relay=source.relay===true&&url.origin===tvfOrigin&&url.pathname.startsWith('/embed/media/');
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||(!relay&&!/\.(m3u8|mpd)$/i.test(url.pathname)))return;
  const format=/\.mpd$/i.test(url.pathname)?'mpd':'hls';
  const body=await download(url.href);
  if(format==='hls'?!body.trimStart().startsWith('#EXTM3U')||!/#EXTINF:|#EXT-X-STREAM-INF:/.test(body):!/<MPD[\s>]/.test(body))return;
  return {url:url.href,format,label:source.label||format.toUpperCase()};
}

// TVF90 publishes its own app feeds. Server 5 returns same-origin playback
// paths, while Server 2 uses ordinary HLS URLs. Never parse player pages here.
export function appFeedEvents(provider,raw) {
  if(!Array.isArray(raw.events))throw new Error('Invalid TVF90 feed');
  return raw.events.filter(row=>row.title&&Number.isFinite(Date.parse(row.starts_at))&&
    Date.parse(row.ends_at)>Date.now()).map(row=>{
    const sources=[];
    for(const source of row.streams||[]){
      if(provider==='s2'&&source.url) sources.push({url:source.url,label:source.label});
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
  try {
    const [published,original]=await Promise.allSettled([appFeed(provider),
      provider==='s2'?server2():download('https://streamxhd1.com/eventos.json').then(text=>streamxhd(JSON.parse(text),localTime))]);
    const rows=published.value||[];
    if(original.status==='fulfilled'){
      const matches=new Set(rows.map(r=>r.title.trim().toLowerCase()+'|'+Date.parse(r.starts_at)));
      rows.push(...original.value.filter(r=>!matches.has(r.title?.trim().toLowerCase()+'|'+Date.parse(r.starts_at))));
    }else if(!rows.length)throw original.reason;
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
