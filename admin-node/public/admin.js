const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names={channel:'Channels',event:'Events',featured:'Featured',sources:'Sources',trash:'Trash',activity:'Activity',operations:'App controls',notifications:'Notifications',analytics:'Analytics',advertising:'Advertising',mapping:'Mappings',releases:'Releases'};
const icons=['M3 5h18v13H3z M8 21h8 M10 9l5 3-5 3z','M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16','M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z','M3 4h18v6H3z M3 14h18v6H3z M7 7h1 M7 17h1','M4 6h16 M6 6l1 15h10l1-15 M9 6V3h6v3 M10 10v7 M14 10v7','M2 12h5l3-8 4 16 3-8h5'];
icons.push('M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M9 15v6');
icons.push('M5 16L6 9A6 6 0 0 1 18 9L19 16L21 18H3L5 16M10 21H14','M4 3v18h17M9 17V9m5 8V5m5 12v-5','M3 6h18v13H3zM7 15l2-6 2 6m-3-2h2m4-4h1a3 3 0 0 1 0 6h-1z');
icons.push('M9 14l6-6M7 10l-2 2a5 5 0 0 0 7 7l3-3M17 14l2-2a5 5 0 0 0-7-7l-3 3');
icons.push('M12 15V3M7 8l5-5 5 5M4 17v4h16v-4');
let tab='channel',data,providers,page=0,timer;
const size=25;
const adapters=[['json','JSON · Channels and events'],['json-tv','JSON · Channels'],['json-sport','JSON · Events'],['dx-tv','Pirlo feed · Channels'],['dx-sport','Pirlo feed · Events'],['eva','Evaulthub'],['strong','Strong8K']];
const routeTypes=[['hls','HLS'],['mpd','MPD'],['dx','Pirlo feed API'],['eva','Evaulthub API'],['strong','Strong8K']];
const date=s=>s?new Date(s).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'';
const format=f=>({mpd:'MPD',mixed:'HLS + MPD',hls:'HLS',unknown:'Unknown'}[f]||'Unknown');
function toast(message){clearTimeout(timer);$('toast').textContent=message;$('toast').hidden=false;timer=setTimeout(()=>$('toast').hidden=true,4500)}
async function api(path,body){
 const r=await fetch('/admin/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
 const value=await r.json();
 if(!r.ok){
  if(r.status===401){$('dialog').close();$('app').hidden=true;$('login').hidden=false}
  throw Error(value.error||'Request failed');
 }
 return value;
}
$('signin').onsubmit=async e=>{
 e.preventDefault();$('loginError').textContent='';
 try{await api('login',{password:e.target.password.value});e.target.reset();await load()}
 catch(err){$('loginError').textContent=err.message}
};
$('logout').onclick=async()=>{await api('logout',{});location.reload()};
function options(entries,chosen){
 return entries.map(([key,label])=>'<option value="'+esc(key)+'" '+(chosen===key?'selected':'')+'>'+esc(label)+'</option>').join('');
}
async function load(){
 data=await api('data');
 providers={manual:'Manual',...Object.fromEntries(data.feeds.map(f=>[f.feed,f.name.split(' · ')[0]]))};
 $('login').hidden=true;$('app').hidden=false;
 $('provider').innerHTML=options([['','All sources'],...data.feeds.map(f=>[f.feed,f.name]),['manual','Manual']],$('provider').value);
 render();
}
function go(next){
 tab=next;page=0;
 for(const id of ['search','provider','category','format','status'])$(id).value='';
 render();
}
const finished=r=>r.kind==='event'&&(r.appExpiresAt??r.expiresAt)!=null&&(r.appExpiresAt??r.expiresAt)<=Date.now();
const current=r=>!finished(r)&&!(r.kind==='event'&&r.missing);
let expiryTimer;
function status(row){return !row.deleted&&finished(row)?'Finished':row.deleted?'Deleted':row.hidden?'Hidden':row.missing?'Off feed':'Published'}
function summary(count,label){return '<span><b>'+count+'</b> '+label+'</span>'}
function render(){
 $('nav').innerHTML=Object.entries(names).map(([k,label],i)=>'<button data-nav="'+k+'" class="'+(tab===k?'active':'')+'"><svg viewBox="0 0 24 24"><path d="'+icons[i]+'"/></svg>'+label+'</button>').join('');
 $('nav').insertBefore($('nav').querySelector('[data-nav=mapping]'),$('nav').querySelector('[data-nav=featured]'));
 $('heading').textContent=names[tab];
 $('add').hidden=!['channel','event','sources'].includes(tab);
 $('add').textContent='＋ Add '+(tab==='sources'?'source':tab);
 $('filters').hidden=['sources','activity','mapping',...sections].includes(tab);
 $('sync').hidden=sections.includes(tab);
 document.querySelector('.eyebrow').textContent=sections.includes(tab)?'PIRLO TV  /MANAGEMENT':'PIRLO TV  /CONTENT';
 $('nav').querySelector('.active')?.scrollIntoView({inline:'nearest',block:'nearest'});
 const all=data.rows.filter(r=>!r.deleted&&current(r));
 clearTimeout(expiryTimer);
 const next=all.reduce((t,r)=>Math.min(t,r.expiresAt??Infinity),Infinity);
 if(Number.isFinite(next)&&['channel','event','featured'].includes(tab))
   expiryTimer=setTimeout(render,Math.min(2147483647,Math.max(50,next-Date.now()+50)));
 $('summary').innerHTML=summary(all.filter(r=>r.kind==='channel').length,'channels')+summary(all.filter(r=>r.kind==='event').length,'events')+summary(all.filter(r=>r.featured).length,'featured')+summary(all.filter(r=>r.hidden).length,'hidden');
 if(tab==='mapping')return mappingPanel();
 if(tab==='sources'){
  const active=data.feeds.map(f=>{
   const id=esc(f.feed);
   const adapter=adapters.find(([key])=>key===f.adapter)?.[1]||'';
   return '<section class="source"><div class="row"><h2>'+esc(f.name)+'</h2><small>'+esc(adapter)+'</small>'+
    '<span class="tag '+(f.error?'warn':'published')+'">'+(f.total??0)+' imported</span></div>'+
    '<p>'+esc(f.url)+'</p><p>'+(f.error?esc(f.error)+' · ':'')+'Last good import '+(date(f.synced)||'pending')+'</p>'+
    '<div class="actions"><button data-edit-feed="'+id+'">Edit</button><button data-sync="'+id+'">Sync now</button>'+
    (f.previous?'<button data-rollback="'+id+'">Roll back</button>':'')+
    '<button class="danger" data-delete-feed="'+id+'">Delete</button></div></section>';
  }).join('');
  const removed=(data.removedFeeds||[]).map(f=>
   '<div class="row"><div><b>'+esc(f.name)+'</b><p>'+esc(f.url)+'</p></div>'+
   '<button data-restore-feed="'+esc(f.feed)+'">Restore</button></div>').join('');
  $('results').innerHTML=(active||'<p class="source">No sources. Use Add source to import a catalog.</p>')+
   '<p class="source">Sources refresh every five minutes. Changes to a catalog URL are tested before they publish.</p>'+
   (removed?'<details class="source"><summary>Deleted sources</summary>'+removed+'</details>':'');
  return;
 }
 if(sections.includes(tab)){panel();return;}
 if(tab==='activity'){
  $('results').innerHTML=data.activity.map(a=>'<section class="source"><b>'+esc(a.action)+' · '+esc(a.title)+'</b><p>'+date(a.at)+'</p></section>').join('')||'<p class="empty">No catalog changes yet.</p>';
  return;
 }
 const filter=$('status').value;
 const scope=data.rows.filter(r=>tab==='trash'?r.deleted:!r.deleted&&(current(r)||filter==='Finished'||filter==='Off feed')&&(tab==='featured'?r.featured:r.kind===tab));
 const categories=[...new Set(scope.map(r=>r.category).filter(Boolean))].sort();
 $('category').innerHTML=options([['','All categories'],...categories.map(c=>[c,c])],$('category').value);
 const term=$('search').value.trim().toLowerCase();
 const type=$('format').value;
 const rows=scope.filter(r=>
  (!term||[r.title,r.id,r.category].join(' ').toLowerCase().includes(term))&&
  (!type||type===r.format||r.format==='mixed'&&['mpd','hls'].includes(type))&&
  (!filter||(filter==='Featured'?r.featured:filter===status(r)))&&
  (!$('provider').value||r.feed===$('provider').value)&&
  (!$('category').value||r.category===$('category').value));
 rows.sort((a,b)=>(tab==='featured'?a.rank-b.rank:0)||(a.start||'z').localeCompare(b.start||'z')||a.title.localeCompare(b.title,'es',{numeric:true}));
 page=Math.max(0,Math.min(page,Math.ceil(rows.length/size)-1));
 const start=page*size;
 const body=rows.slice(start,start+size).map(r=>{
  const key=esc(r.key);
  const label=r.featured?'Unfeature':'Feature';
  const caption=[tab==='trash'||tab==='featured'?r.kind:'',r.category,date(r.start),r.mappedTo?'Linked to '+r.appTitle:r.appLeague&&r.appLeague!==r.category?'App league · '+r.appLeague:'',tab==='featured'?'Priority '+r.rank:''].filter(Boolean).join(' · ');
  return '<tr><td>'+(r.deleted?'':'<button class="star '+(r.featured?'on':'')+'" data-star="'+key+'" aria-label="'+label+' '+esc(r.title)+'" title="'+label+'">'+(r.featured?'★':'☆')+'</button>')+
   '</td><td><div class="title">'+esc(r.title)+'</div><p>'+esc(caption)+'</p></td><td>'+esc(providers[r.feed])+'</td><td><span class="tag">'+format(r.format)+'</span></td><td><span class="tag '+(status(r)==='Published'?'published':'warn')+'">'+status(r)+'</span></td><td><button '+(r.deleted?'data-restore':'data-edit')+'="'+key+'">'+(r.deleted?'Restore':'Edit')+'</button>'+(r.kind==='event'&&eligible(r)?' <button data-notify="'+key+'">Notify</button> <button data-map-event="'+key+'">Map</button>':'')+'</td></tr>';
 }).join('');
 $('results').innerHTML=body?'<div class="scroll"><table><thead><tr><th>Pick</th><th>Title</th><th>Source</th><th>Format</th><th>Status</th><th>Manage</th></tr></thead><tbody>'+body+'</tbody></table></div><footer>'+(start+1)+'–'+Math.min(start+size,rows.length)+' of '+rows.length+'<div class="actions"><button data-page="-1" '+(page?'':'disabled')+'>Previous</button><button data-page="1" '+(start+size>=rows.length?'disabled':'')+'>Next</button></div></footer>':'<p class="empty">No matching listings.</p>';
}
for(const id of ['search','provider','format','status','category'])$(id).oninput=()=>{page=0;render()};
let navigation=0;
async function changeTab(next,key=''){
 if(dirty&&!confirm('Discard unsaved changes?'))return;
 const ticket=++navigation;
 if(sections.includes(next)||next==='activity'||next==='mapping'){
  try{
   const fresh=await api('data');
   if(ticket!==navigation)return;
   data=fresh;
   providers={manual:'Manual',...Object.fromEntries(data.feeds.map(f=>[f.feed,f.name.split(' · ')[0]]))};
   if(key&&!eligible(data.rows.find(r=>r.key===key)))return toast('This match is no longer available.');
  }catch(e){toast(e.message);return;}
 }
 dirty=false;draftKey=key;$('toast').hidden=true;go(next);window.scrollTo(0,0);
}
$('nav').onclick=e=>{const b=e.target.closest('button');if(b)changeTab(b.dataset.nav)};
function editFeed(source){
 const form=$('form');
 const submitText=source?'Save changes':'Test & add source';
 form.innerHTML='<div class="row"><h2>'+(source?'Edit source':'Add source')+'</h2><button type="button" id="close">Cancel</button></div>'+
 '<label>Source name<input name="name" maxlength="70" placeholder="Sports network" required value="'+esc(source?.name)+'"></label>'+
 '<label>Feed format<select name="adapter" '+(source?'disabled':'')+'>'+options(adapters,source?.adapter)+'</select></label>'+
 '<label>Catalog URL<input name="url" type="url" placeholder="https://example.com/catalog.json" required value="'+esc(source?.url)+'"></label>'+
 '<p id="hint"></p><p>'+(source?
  'Use a public HTTPS URL with the same catalog format. A new URL replaces the current feed only after a successful test.':
  'Use a public HTTPS feed without credentials. A successful test publishes the imported listings. Add individual HLS or MPD links in Channels or Events.')+'</p>'+
 '<p id="formError" role="alert"></p><button class="primary">'+esc(submitText)+'</button>';
 const select=form.elements.adapter;
 select.onchange=()=>{
  const type=select.value;
  $('hint').textContent=type==='json'?'Use channels and events arrays. Each entry needs an id, name or title, and a public url or streams array.':
   type.startsWith('json')?'Use an array or an items object. Example: [{"id":"1","name":"Sports","url":"https://example.com/live.mpd"}]':
   type==='strong'?'Expects matches with sources containing iframe_url.':type==='eva'?'Expects channels and events with playback by ID on the same host.':'Expects items and a playback lookup using ?id= on the same URL.';
 };
 select.onchange();
 $('close').onclick=()=>$('dialog').close();
 form.onsubmit=async e=>{
  e.preventDefault();
  const button=form.querySelector('.primary');
  const payload=Object.fromEntries(new FormData(form));
  if(source)payload.feed=source.feed;
  button.disabled=true;button.textContent='Checking feed…';
  try{
   const result=await api(source?'edit-feed':'add-feed',payload);
   if(button.isConnected)$('dialog').close();
   await load();toast(source?'Source updated':'Source added · '+result.total+' imported');
  }catch(error){if(button.isConnected)$('formError').textContent=error.message}
  finally{button.disabled=false;button.textContent=submitText}
 };
 $('dialog').showModal();
}
function streamRow(s={},before=null){
 const line=document.createElement('div');line.className='stream';
 line.innerHTML='<input placeholder="Source name" aria-label="Source name" maxlength="160" value="'+esc(s.label)+'"><select aria-label="Stream type">'+options(routeTypes,s.format)+'</select><button type="button" aria-label="Remove stream">×</button><input aria-label="Stream URL" type="url" required placeholder="http:// or https://…" value="'+esc(s.url)+'">'+
 '<div class="row order"><button type="button" aria-label="Move earlier">↑</button><button type="button" aria-label="Move later">↓</button><small></small><button type="button" class="preview">View live options</button></div><div class="variants" hidden></div>';
 line.querySelector('button').onclick=()=>line.remove();
 const [up,down,preview]=line.querySelectorAll('.order button');
 up.onclick=()=>{if(line.previousElementSibling)line.parentNode.insertBefore(line,line.previousElementSibling)};
 down.onclick=()=>{if(line.nextElementSibling)line.nextElementSibling.after(line)};
 const type=line.querySelector('select'),url=line.querySelector('[type=url]'),variants=line.querySelector('.variants');
 if(s.slot!=null)line.dataset.slot=s.slot;
 const headerFields=document.createElement('details');
 headerFields.innerHTML='<summary>Playback headers</summary>'+['Referer','Origin','User-Agent'].map(name=>
  '<label>'+name+'<input data-header="'+name+'" maxlength="1024" value="'+esc(s.headers?.[name])+'"></label>').join('');
 line.append(headerFields);
 function describe(){
  const resolver=['dx','eva'].includes(type.value);
  headerFields.hidden=!['hls','mpd'].includes(type.value);
  if(!resolver)delete line.dataset.slot;
  preview.hidden=!resolver;
  line.querySelector('small').textContent=resolver?(line.dataset.slot==null?'All options':'Option '+(Number(line.dataset.slot)+1)):type.value==='strong'?'Provider reference':'Direct URL';
  variants.hidden=true;
 }
 describe();type.onchange=describe;
 url.oninput=()=>{if(/\.mpd(\?|$)/i.test(url.value))type.value='mpd';else if(/\.m3u8(\?|$)/i.test(url.value))type.value='hls';describe()};
 preview.onclick=async()=>{
  if(!variants.hidden){variants.hidden=true;return}
  variants.hidden=false;variants.textContent='Checking provider…';
  try{
   const rows=await api('inspect',{key:$('form').dataset.key,url:url.value,format:type.value});
   variants.innerHTML='<p>Live preview only. Temporary URLs are refreshed during playback.</p>';
   for(const row of rows){
    const label=document.createElement('label');label.textContent=(row.slot+1)+' · '+row.label+' · '+row.kind;
    const ref=document.createElement('input');ref.readOnly=true;ref.value=row.ref;ref.onclick=()=>ref.select();
    label.append(ref);variants.append(label);
   }
   const split=document.createElement('button');split.type='button';
   split.textContent='Edit options separately';
   split.onclick=()=>{
    for(const row of rows)streamRow({format:type.value,url:url.value,label:row.label,slot:row.slot},line);
    line.remove();
   };
   if(line.dataset.slot==null)variants.append(split);
  }catch(e){variants.textContent=e.message}
 };
 $('streams').insertBefore(line,before);
}
function localTime(s){
 if(!s)return '';
 const d=new Date(s);
 return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,19);
}
function edit(r={kind:tab,feed:'manual',rank:10,streams:[]}){
 const event=r.kind==='event',form=$('form');
 form.dataset.key=r.key||'';
 form.innerHTML='<div class="row"><h2>'+(r.key?'Edit':'Add')+' '+r.kind+'</h2><button type="button" id="close" aria-label="Close">×</button></div>'+
  '<p>'+esc(providers[r.feed])+(r.id?' · '+esc(r.id):'')+'</p>'+
  (event?'<label>End · local time (defaults to four hours after kickoff)<input type="datetime-local" name="end" step="1" value="'+localTime(r.end)+'"></label>':'')+
  (event?'<label>Live score override · home-away<input name="score" maxlength="7" placeholder="2-1" value="'+esc(r.score||'')+'"></label><p>Leave empty for automatic scores. Overrides last 30 minutes after saving and only appear after kickoff.</p>':'')+
  '<label>Broadcast language<input name="language" maxlength="40" value="'+esc(r.language)+'"></label>'+
  '<details><summary>Logo and Home artwork</summary>'+[['logo','Channel or league logo'],['portrait','Phone portrait'],['landscape','TV and tablet landscape']].map(([k,label])=>'<label>'+label+'<input type="url" name="'+k+'" placeholder="https://" value="'+esc(r[k])+'"></label>').join('')+'</details>'+
  '<label>Title<input name="title" required maxlength="240" value="'+esc(r.title)+'"></label>'+
  '<div class="duo"><label>'+(event?'League':'Category')+'<input name="category" maxlength="160" value="'+esc(r.category)+'"></label>'+
  (event?'<label>Start · local time<input type="datetime-local" step="1" name="start" value="'+localTime(r.start)+'"></label>':'<label>Format<select name="format">'+options([['unknown','Unknown'],['hls','HLS'],['mpd','MPD / DASH'],['mixed','HLS + MPD']],r.format)+'</select></label>')+'</div>'+
  '<div class="duo"><label class="check"><input type="checkbox" name="featured" '+(r.featured?'checked':'')+'>Featured on Home</label><label>Priority · 1 first<input name="rank" type="number" min="1" max="9999" required value="'+r.rank+'"></label></div>'+
  '<label class="check"><input type="checkbox" name="hidden" '+(r.hidden?'checked':'')+'>Hide from the app</label>'+
  '<div><div class="row"><b>Playback sources</b><button type="button" id="append">＋ Stream</button></div>'+
  '<p>Top source plays first. Edit the URL or type, or add a backup. Use app 0.3+ for mixed sources and individual options.</p><div id="streams"></div>'+
  (r.feed!=='manual'?'<button type="button" id="restoreSources">Use provider defaults</button>':'')+
  '<div id="website"></div><p>Only enter public HTTPS URLs. Do not enter credentials or DRM keys. Saving an empty list disables playback.</p></div>'+
  '<p id="formError" role="alert"></p><div class="row"><div class="actions">'+(r.key?'<button type="button" class="danger" id="delete">Delete</button>':'')+(r.feed!=='manual'?'<button type="button" id="reset">Reset edits</button>':'')+'</div><button class="primary" type="submit">Save '+r.kind+'</button></div>';
 const initial=r.active||r.streams;
 initial.forEach(s=>streamRow(s));
 let restoring=false;
 if($('restoreSources'))$('restoreSources').onclick=()=>{
   $('streams').replaceChildren();r.original.forEach(s=>streamRow(s));restoring=true;
 };
 if(r.feed==='dx-tv'){
  const box=$('website');
  api('website-sources',{key:r.key}).then(rows=>{
   if(!rows.length||!box.isConnected)return;
   box.innerHTML='<h3>Website source references</h3><p>These are website configuration URLs. Add a copy to edit it for the app. Encrypted MPD needs separate license support.</p>';
   for(const s of rows){
    const label=document.createElement('label');
    label.textContent=s.label+' · '+format(s.format)+(s.encrypted?' · Encrypted':'');
    const ref=document.createElement('input');ref.readOnly=true;ref.value=s.url;ref.onclick=()=>ref.select();
    const add=document.createElement('button');add.type='button';add.textContent='Add editable copy';
    add.onclick=()=>{streamRow(s);$('streams').lastElementChild.querySelector('[type=url]').focus()};
    label.append(ref);box.append(label,add);
   }
  }).catch(e=>box.textContent=e.message);
 }
 $('close').onclick=()=>$('dialog').close();
 $('append').onclick=()=>streamRow();
 const commit=async(body,msg)=>{
  try{await save({key:r.key,version:r.version,...body},msg);$('dialog').close()}
  catch(e){$('formError').textContent=e.message}
 };
 if($('delete'))$('delete').onclick=()=>{if(confirm('Move “'+r.title+'” to Trash? This removes it from the app until restored.'))commit({deleted:true},'Moved to Trash')};
 if($('reset'))$('reset').onclick=()=>{if(confirm('Restore title, category, time, format and streams from the provider?'))commit({reset:true},'Provider values restored')};
 form.onsubmit=async e=>{
  e.preventDefault();
  const f=new FormData(form);
  const routes=Array.from($('streams').children,(line,i)=>{
   const format=line.querySelector('select').value;
   const url=line.querySelector('[type=url]').value.trim();
   const route={label:line.firstElementChild.value.trim()||'Source '+(i+1),format,url};
   if(line.dataset.slot!=null)route.slot=Number(line.dataset.slot);
   if(['hls','mpd'].includes(format)){
    const headers=Object.fromEntries(Array.from(line.querySelectorAll('[data-header]'))
      .map(input=>[input.dataset.header,input.value.trim()]).filter(([,value])=>value));
    if(Object.keys(headers).length)route.headers=headers;
   }
   return route;
  });
  const same=items=>routes.length===items.length&&routes.every((s,i)=>['label','format','url','slot'].every(k=>s[k]===items[i][k])&&
    ['Referer','Origin','User-Agent'].every(k=>s.headers?.[k]===items[i].headers?.[k]));
  const types=new Set(routes.map(s=>s.format).filter(k=>['mpd','hls'].includes(k)));
  const value={kind:r.kind,title:f.get('title').trim(),category:f.get('category').trim(),featured:f.has('featured'),hidden:f.has('hidden'),rank:Number(f.get('rank'))};
  if(restoring&&same(r.original))value.resetRoutes=true;
  else if(!same(initial)){
   value.routes=routes;
   if(types.size)value.format=types.size>1?'mixed':Array.from(types)[0];
  }
  if(!event&&!value.resetRoutes&&(!value.format||f.get('format')!==(r.format||'unknown')))value.format=f.get('format');
  for(const key of ['language','logo','portrait','landscape']){
    const text=f.get(key).trim();
    if(text!==(r[key]||''))value[key]=text;
  }
  if(event)value.score=f.get('score').trim();
  if(event&&localTime(r.end)!==f.get('end'))value.end=f.get('end')?Date.parse(f.get('end')):null;
  if(event&&localTime(r.start)!==f.get('start'))value.start=f.get('start')?new Date(f.get('start')).toISOString():'';
  const submit=form.querySelector('[type=submit]');submit.disabled=true;
  await commit(value,r.key?'Changes saved':'Added '+r.kind);submit.disabled=false;
 };
 $('dialog').showModal();
}
async function save(body,msg){
 const item=await api('save',body);
 const i=data.rows.findIndex(r=>r.key===item.key);
 if(i===-1)data.rows.push(item);else data.rows[i]=item;
 if(data.mappings?.length)await load();
 if(!body.key){go(item.kind);$('search').value=item.title}
 render();toast(msg);
}
async function sync(button,feed,url){
 button.disabled=true;const before=button.textContent;button.textContent='Syncing…';
 try{
  const result=await api('sync',{feed,url});
  await load();
  toast(result.errors?.length?'Kept previous data for '+result.errors.join(', '):'Catalog synced');
 }catch(err){toast(err.message)}finally{button.disabled=false;button.textContent=before}
}
$('sync').onclick=()=>sync($('sync'));
$('add').onclick=()=>tab==='sources'?editFeed():edit();
$('results').onclick=async e=>{
 const b=e.target.closest('button');if(!b)return;
 const d=b.dataset;
 try{
  if(d.mapEvent)return changeTab('mapping',d.mapEvent);
  if(d.notify)return changeTab("notifications",d.notify);
  if(d.page){page+=Number(d.page);render();window.scrollTo(0,0);return}
  if(d.editFeed)return editFeed(data.feeds.find(f=>f.feed===d.editFeed));
  if(d.deleteFeed||d.restoreFeed){
   const deleting=Boolean(d.deleteFeed);
   const feed=d.deleteFeed||d.restoreFeed;
   if(deleting){
    const source=data.feeds.find(f=>f.feed===feed);
    if(!confirm('Delete '+source.name+'? Its listings will leave the app and automatic refresh will stop. You can restore it in Deleted sources.'))return;
   }
   b.disabled=true;
   try{
    await api(deleting?'delete-feed':'restore-feed',{feed});
    await load();toast(deleting?'Source deleted':'Source restored');
   }finally{b.disabled=false}
   return;
  }
  if(d.sync||d.rollback){
   const f=data.feeds.find(s=>s.feed===(d.sync||d.rollback));
   if(d.rollback&&!confirm('Restore the previous URL for '+f.name+'?'))return;
   return sync(b,f.feed,d.rollback?f.previous:undefined);
  }
  const r=data.rows.find(row=>row.key===(d.edit||d.restore||d.star));
  if(d.edit)return edit(r);
  if(d.star)await save({key:r.key,version:r.version,featured:!r.featured},r.featured?'Removed from Featured':'Added to Featured');
  if(d.restore)await save({key:r.key,version:r.version,deleted:false},'Restored');
 }catch(err){toast(err.message)}
};
const sections=['operations','analytics','notifications','advertising','releases'];
const placements={banner:'Home banner',watchBanner:'Watch page banner',playerEntry:'Player entry',eventsNative:'Events native',channelsNative:'Channels native',appOpen:'App open',playerReturn:'Player return',rewarded:'Rewarded video',rewardReturn:'Rewarded interstitial'};
const eligible=r=>r&&!r.hidden&&!r.missing&&!r.deleted&&!finished(r);
const number=n=>Number(n||0).toLocaleString();
let draftKey='',dirty=false;
function panel(){
 const o=data.operations,counts=data.counts;
 const field=(k,title,max=200)=>'<label>'+title+'<input name="'+k+'" maxlength="'+max+'" value="'+esc(o[k])+'"></label>';
 const toggle=(k,label,backup=false)=>'<label class="switch"><input type="checkbox" name="'+k+'" '+((o[k]??backup)?'checked':'')+'>'+label+'</label>';
 const num=(k,label,start,min,max)=>'<label>'+label+'<input required type="number" name="'+k+'" min="'+min+'" max="'+max+'" value="'+(o[k]??start)+'"></label>';
 const group=(title,body)=>'<section class="source"><h2>'+title+'</h2>'+body+'</section>';
 const duo=s=>'<div class="duo">'+s+'</div>';
 const submit=(title,extra='')=>'<footer><button class="primary" type="submit">'+title+'</button>'+extra+'</footer>';
 const wrap=body=>{$('results').innerHTML='<form id="ops">'+body+'</form>'};
 const selected=data.rows.find(r=>r.key===draftKey);
 if(tab==='releases'){
  $('summary').textContent='Registered builds, the update rule and manual update notices.';
  const rel=data.releases||[];
  const table='<table class="releases"><thead><tr><th>Code</th><th>Version</th><th>Size</th><th>SDK</th><th>Registered</th><th>SHA-256</th><th>Actions</th></tr></thead><tbody>'+
   (rel.map(r=>'<tr><td>'+r.version_code+'</td><td>'+esc(r.version_name)+'</td><td>'+(r.bytes/1048576).toFixed(1)+' MiB</td><td>'+r.min_sdk+'–'+r.target_sdk+'</td><td>'+date(new Date(r.registered*1000).toISOString())+'</td><td><code>'+esc(String(r.sha256).slice(0,12))+'</code></td><td><button type="button" class="quiet" data-use="'+r.version_code+'">Use for update</button> <a class="quiet" href="/admin/release-download?code='+r.version_code+'">Download</a></td></tr>').join('')||'<tr><td colspan="7">No releases registered yet. Builds appear here after assembleRelease.</td></tr>')+
   '</tbody></table>';
  wrap(group('Update rule',duo(num('code','Published version code',8,1,99999)+num('minimum','Minimum version for playback',0,0,99999))+
    '<label>Update mode<select name="updateMode">'+options([['store','Open Play Store'],['in_app','Update inside app']],o.updateMode||'store')+'</select></label>'+
    duo(toggle('forceUpdate','Force update below the minimum')+toggle('updates','Prompt viewers to update',true))+
    field('notes','Release notes')+
    '<p>The rule applies on the next config refresh. Pausing hides prompts without blocking playback.</p>')+
   group('Registered builds',table)+
   group('Manual update notice',field('pushTitle','Notification title',100)+field('pushBody','Notification message',240)+
    '<p>Firebase notification to all devices; tapping opens the Play listing. Last push: '+esc(data.releasePush?date(data.releasePush.at)+' · '+data.releasePush.result:'never')+'</p>')+
   submit('Save update rule','<button id="pauseUpdates" type="button" class="secondary">Pause prompts</button><button id="pushUpdate" type="button" class="primary">Push update notice</button>'));
  const rf=$('ops').elements;
  if(!rf.pushTitle.value)rf.pushTitle.value='Pirlo TV '+(rel[0]?.version_name||'')+' available';
  if(!rf.pushBody.value)rf.pushBody.value=rel[0]?.notes||'A new version is available on Google Play.';
  $('pauseUpdates').onclick=async()=>{
   if(!confirm('Pause update prompts for all viewers?'))return;
   try{data.operations=await api('operations',{section:'operations',updates:false,code:o.code??8,cap:o.cap??2});render();toast('Update prompts paused')}catch(err){toast(err.message)}
  };
  $('pushUpdate').onclick=async()=>{
   const title=rf.pushTitle.value.trim(),body=rf.pushBody.value.trim();
   if(!title||!body)return toast('Enter a title and a message.');
   if(!confirm('Send this update notice to all devices now?\n\n'+title+'\n'+body))return;
   try{const r=await api('release-push',{title,body});data.releasePush={at:r.sent,title,body,result:'Accepted by Firebase'};render();toast('Update notice sent')}catch(err){toast(err.message)}
  };
  document.querySelectorAll('[data-use]').forEach(button=>button.onclick=()=>{
   const row=rel.find(r=>r.version_code===Number(button.dataset.use));
   rf.code.value=row.version_code;rf.minimum.value=0;rf.notes.value=row.notes||'';rf.updateMode.value='store';
   toast('Rule prefilled from '+row.version_name+'. Save to apply.');
  });
  return;
 }
 if(tab==='operations'){
  $('summary').textContent='Manage version updates and playback availability.';
  wrap(group('Updates',toggle('updates','Show update notice')+
   duo(num('code','Published version code',8,1,99999)+num('minimum','Minimum version for playback',0,0,99999))+
   field('notes','Release notes')+num('rollout','Update notice rollout (%)',100,0,100)+
   '<p>Set minimum to 0 for optional updates. Rollout applies to version 0.7 and later.</p>')+
   group('Maintenance',toggle('paused','Pause new playback sessions')+field('maintenance','Message for viewers',150)+
    '<p>Current playback continues. Changes apply when the app refreshes.</p>')+
   group('Home hero artwork',
    '<div class="duo"><label>Portrait · phones<input type="file" id="heroPortraitFile" accept="image/png,image/jpeg,image/webp"></label>'+
    '<label>Landscape · tablet/TV<input type="file" id="heroLandscapeFile" accept="image/png,image/jpeg,image/webp"></label></div>'+
    '<div class="duo"><img id="heroPortraitPreview" class="hero-preview" alt="Portrait hero preview" hidden><img id="heroLandscapePreview" class="hero-preview" alt="Landscape hero preview" hidden></div>'+
    '<p>Uploaded images override the featured listing artwork on the home hero. JPG, PNG or WebP up to 6 MB.</p>'+
    '<button type="button" id="heroClear" class="secondary">Remove uploaded hero</button>')+
   submit('Save app controls'));
  const heroPreview=(kind,url)=>{const img=$(kind==='portrait'?'heroPortraitPreview':'heroLandscapePreview');img.hidden=!url;if(url)img.src=url;};
  heroPreview('portrait',data.hero?.portrait);heroPreview('landscape',data.hero?.landscape);
  const uploadHero=kind=>e=>{
   const file=e.target.files[0];e.target.value='';
   if(!file)return;
   if(file.size>6_000_000)return toast('Image must be under 6 MB.');
   const reader=new FileReader();
   reader.onload=async()=>{
    try{
     const base64=String(reader.result).split(',')[1];
     const r=await api('hero-upload',{kind,image:base64,mime:file.type});
     data.hero={...data.hero,[kind]:r.url};
     heroPreview(kind,r.url);toast('Hero '+kind+' uploaded');
    }catch(err){toast(err.message)}
   };
   reader.readAsDataURL(file);
  };
  $('heroPortraitFile').onchange=uploadHero('portrait');
  $('heroLandscapeFile').onchange=uploadHero('landscape');
  $('heroClear').onclick=async()=>{
   if(!confirm('Remove the uploaded hero images and fall back to featured artwork?'))return;
   try{await api('hero-clear',{});data.hero={portrait:null,landscape:null};heroPreview('portrait',null);heroPreview('landscape',null);toast('Uploaded hero removed')}catch(err){toast(err.message)}
  };
 }
 if(tab==='advertising'){
  $('summary').textContent='Manage ad placements, frequency and sponsorships.';
  wrap(group('Ad networks',toggle('admob','AdMob network ads')+toggle('appodeal','Appodeal mediation')+
    '<p>AdMob for Google Play phones and tablets; Appodeal mediation as the backup network. Neither selected serves the current mix. Debug builds use test ads.</p>'+
    duo(Object.entries(placements).map(([k,name])=>toggle(k,name,true)).join('')))+
    group('Banner sizes',duo(toggle('largeAnchor','Large adaptive banners',true)+toggle('collapsible','Collapsible Home banner',true))+
    '<p>Requires the next Android release. Only Home requests expansion, at most once every three minutes.</p>')+
    group('Limits per device',duo(num('adCap','Home banners per day',3,1,20)+num('nativeCap','Native ads per day',10,1,100)+num('fullCap','Full-screen ads per day',5,1,30)+num('adGap','Seconds between full-screen ads',180,60,3600)))+
    group('Home sponsor',toggle('ads','Show sponsor message')+field('sponsor','Sponsor message',80)+num('cap','Daily displays',2,1,20))+submit('Save advertising'));
 }
 if(tab==='analytics'){
  $('summary').textContent='Last 7 days · UTC · Repeat activity included';
  const tiles=metrics=>'<div class="stats">'+Object.entries(metrics).map(([key,title])=>summary(number(counts[key]),title)).join('')+'</div>';
  const days=Array.from({length:7},(_,i)=>new Date(Date.now()-(6-i)*86400000).toISOString().slice(0,10));
  const bars=days.map(day=>data.daily?.find(d=>d.day===day&&d.metric==='frame')?.total||0);
  const chart='<div class="chart">'+days.map((day,i)=>'<div title="'+day+'"><b>'+number(bars[i])+'</b><div class="bar"><i class="level'+Math.round(10*bars[i]/Math.max(1,...bars))+'"></i></div><span>'+day.slice(5).replace('-','/')+'</span></div>').join('')+'</div>';
  const ratio=(n,d)=>d?((n||0)*100/d).toFixed(1)+'%':'—';
  const money=n=>n?'$'+(n/1e6).toFixed(4):'—';
  const revenue=Object.keys(placements).reduce((n,k)=>n+(counts['usd.'+k]||0),0);
  const rows=Object.entries(placements).map(([k,title])=>'<tr><td>'+title+'</td><td>'+number(counts['req.'+k])+'</td><td>'+ratio(counts['fill.'+k],counts['req.'+k])+'</td><td>'+number(counts[k])+'</td><td>'+money(counts['usd.'+k])+'</td></tr>').join('');
  const performance='<div class="ad-report"><table><thead><tr><th>Placement</th><th>Requests</th><th>Loaded</th><th>Impressions</th><th>Est. USD</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
  wrap(group('Viewing quality','<div class="stats">'+summary(((counts.watchSec||0)/3600).toFixed(2),'Hours watched')+summary(ratio(counts.fastStart,counts.frame),'Started within 3s')+summary(ratio(counts.entryFrame,counts.entryPlay),'Started after entry ad')+summary(number(counts.stall),'Buffering events')+'</div>'+tiles({dashStart:'DASH starts',hlsStart:'HLS starts'})+'<p>Startup excludes ads. Watch time excludes pauses and buffering.</p>')+
    group('Ad performance','<div class="stats">'+summary(money(revenue),'Estimated USD')+summary(money(counts.watchSec?revenue*3600/counts.watchSec:0),'USD / watch hour')+'</div>'+performance+'<p>Opt-in devices only. Loaded counts successful SDK loads per app request, including banner refreshes. Estimates use USD paid events. A dash means insufficient data. Verify earnings in AdMob.</p>')+
    group('Playback',tiles({open:'App opens',select:'Play requests',frame:'First frames',failure:'Stream errors'}))+
    group('First frames by day',chart+'<p>Each first frame marks a playback start. Retries and repeat views can increase this count.</p>')+
    group('Ad impressions',tiles({...placements,sponsor:'Sponsor displays'})+'<p>Registered test devices may contribute impressions.</p>')+
    group('Engagement',tiles({alert:'Alerts posted',earned:'Rewards earned'}))+
    group('Data collection',toggle('analytics','Collect opt-in analytics')+'<p>Only devices that opt in contribute counts. No viewer IDs are collected.</p>')+submit('Save analytics'));
 }
 if(tab==='notifications'){
  $('summary').textContent='Send to opted-in subscribers. Choose what opens when they tap the notification.';
  const key=selected?.key||o.alertKey||'';
  const state=data.sent?'Accepted by Firebase · '+date(data.sent):data.queued?'Push scheduled · '+date(o.publishAt):
   !o.alerts?'No active alert':o.expireAt&&o.expireAt<=Date.now()?'Expired':o.publishAt>Date.now()?'Publishes '+date(o.publishAt):'Published for periodic checks';
  const timing=(k,label)=>'<label>'+label+'<input name="'+k+'" type="datetime-local" step="1" value="'+(selected?'':localTime(o[k]))+'"></label>';
  wrap('<div class="composer"><div>'+
   group('1. Choose a destination','<input id="matchQuery" type="search" placeholder="Search teams, league or channel" aria-label="Search matches and channels">'+
    '<div id="suggestions" hidden></div><label>Open on tap<select name="alertKey" id="target"></select></label><p id="fixtureInfo"></p>')+
   group('2. Compose',field('notice','Spanish message')+field('noticeEn','English message (optional)')+
    '<p>Spanish is used when the English message is blank.</p>')+
   group('3. Delivery',duo(timing('publishAt','Publish at · local time')+timing('expireAt','Expire at · local time'))+
    '<p>Leave the start empty for immediate publication. Match alerts stop when the event ends.</p>'+
    toggle('alerts','Publish alert for opted-in devices')+toggle('push','Enable Firebase push')+
    '<p>Publishing makes the alert available to periodic checks. Firebase requires a separate confirmation.</p>')+
   '</div><div class="review">'+group('Preview','<div class="sample"><small>PIRLO TV</small><strong id="sampleText"></strong><p id="sampleEn"></p></div><p id="destination"></p>')+
   group('Current campaign','<span class="tag">'+esc(state)+'</span><p>'+esc(o.notice||'No saved message')+'</p><p>Only one campaign can be active. Replacing it cancels its pending push.</p>')+
   '</div></div>'+submit('Save notification','<button id="pushNow" type="button"></button>'));
  const form=$('ops'),f=form.elements,search=$('matchQuery'),target=$('target');
  const norm=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const choices=data.rows.filter(eligible).sort((a,b)=>(a.start||'z').localeCompare(b.start||'z')||a.title.localeCompare(b.title));
  const byKey=k=>data.rows.find(r=>r.key===k);
  const caption=r=>[r.appTitle||r.title,date(r.appStart||r.start),r.appLeague||r.category,providers[r.feed]||r.feed].filter(Boolean).join(' · ');
  function fill(key){
   const term=norm(search.value.trim());
   const matches=choices.filter(r=>norm(caption(r)+' '+r.title).includes(term));
   const group=(kind,label)=>'<optgroup label="'+label+'">'+options(matches.filter(r=>r.kind===kind).map(r=>[r.key,caption(r)]),key)+'</optgroup>';
   const keep=key&&!matches.some(r=>r.key===key)?options([[key,(eligible(byKey(key))?'Selected · ':'Unavailable · ')+(byKey(key)?.title||key)]],key):'';
   target.innerHTML=options([['','Home · General announcement']],key)+keep+group('event','Matches')+group('channel','Channels');
   target.value=key;
   const list=$('suggestions');
   list.hidden=!term||!matches.length;
   list.innerHTML=term?matches.slice(0,5).map(r=>'<button type="button" data-target="'+esc(r.key)+'"><b>'+esc(r.title)+'</b><span>'+esc([date(r.start),r.category,providers[r.feed]].filter(Boolean).join(' · '))+'</span></button>').join(''):'';
   $('fixtureInfo').textContent=term?matches.length+' '+(matches.length===1?'result':'results')+(matches.length>5?' · See all in Open on tap.':''):'Choose a match or channel, or leave Home selected for a general alert.';
  }
  function preview(){
   const r=byKey(target.value);
   $('sampleText').textContent=f.notice.value||'Your message will appear here';
   $('sampleEn').textContent=f.noticeEn.value;
   $('destination').textContent='Opens '+(target.value?(r?caption(r):'an unavailable listing'):'Home');
   target.setCustomValidity(f.alerts.checked&&target.value&&!eligible(r)?'Select a published listing.':'');
  }
  function choose(){
   const r=byKey(target.value);
   if(r){
    const upcoming=Date.parse(r.appStart||r.start)>Date.now();
    f.notice.value=((upcoming?'Próximamente · ':'Ver ahora · ')+(r.appTitle||r.title)).slice(0,200);
    f.noticeEn.value=((upcoming?'Coming up · ':'Watch now · ')+(r.appTitle||r.title)).slice(0,200);
    f.expireAt.value=localTime(r.appExpiresAt??r.expiresAt);
    f.publishAt.value='';
    f.alerts.checked=true;f.push.checked=data.pushReady;
   }else{f.notice.value='';f.noticeEn.value='';f.expireAt.value='';f.publishAt.value='';}
   preview();
  }
  fill(key);
  search.oninput=()=>fill(target.value);
  $('suggestions').onclick=e=>{
   const button=e.target.closest('[data-target]');if(!button)return;
   search.value='';fill(button.dataset.target);choose();dirty=true;$('pushNow').disabled=true;
  };
  target.onchange=()=>{const key=target.value;search.value='';fill(key);choose();dirty=true;$('pushNow').disabled=true;};
  if(selected)choose();
  preview();
  const action=$('pushNow'),cancel=!!data.queued,schedule=o.publishAt>Date.now();
  action.disabled=!!selected||!data.pushReady||!o.push||!!data.sent||(!cancel&&!!o.alertKey&&!eligible(byKey(o.alertKey)))||(!cancel&&!!o.expireAt&&o.expireAt<=Date.now());
  action.textContent=!data.pushReady?'Firebase unavailable':data.sent?'Sent to Firebase':cancel?'Cancel scheduled push':schedule?'Schedule Firebase push':'Send Firebase push';
  form.oninput=e=>{if(e.target!==search){preview();action.disabled=true;}};
  action.onclick=async()=>{
   const message=cancel?'Cancel the scheduled push? Periodic alerts remain enabled.':(schedule?'Schedule for '+date(o.publishAt):'Send now')+' to all opted-in Firebase subscribers?\n\n'+o.notice+'\nOpens '+(byKey(o.alertKey)?.title||'Home');
   if(!confirm(message))return;
   action.disabled=true;
   try{
    const result=await api('push',{campaign:o.campaign,cancel,schedule});
    data.sent=result.sent;data.queued=result.queued;
    if(tab==='notifications')render();
    toast(cancel?'Scheduled push cancelled':schedule?'Push scheduled':'Accepted by Firebase');
   }catch(err){toast(err.message);action.disabled=false;}
  };
 }
 const form=$('ops'),section=tab==='releases'?'operations':tab,started=tab;
 dirty=!!selected;
 form.addEventListener('input',e=>{if(e.target.id!=='matchQuery')dirty=true;});
 form.onsubmit=async e=>{
  e.preventDefault();
  const body={section,previous:o.campaign};
  for(const el of form.elements){
   if(!el.name)continue;
   body[el.name]=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.type==='datetime-local'?(el.value?Date.parse(el.value):0):el.value;
  }
  if(section==='notifications'){
   if(!body.alerts)body.push=false;
   if(body.alerts&&!body.notice.trim())return toast('Enter a Spanish message before publishing.');
   if(!confirm((body.alerts?'Publish this alert for periodic checks'+(body.publishAt?' from '+date(body.publishAt):' now')+'?':'Save without publishing?')+(data.queued?' This may replace your queued push.':'')+'\n\n'+body.notice))return;
  }
  const save=form.querySelector('.primary');save.disabled=true;
  try{
   const saved=await api('operations',body);
   if(tab!==started)return;
   data.operations=saved;
   if(o.campaign!==saved.campaign)data.sent=null;
   if(!saved.push||data.queued!==saved.campaign)data.queued=null;
   dirty=false;draftKey='';render();toast(names[started]+' saved');
  }catch(err){toast(err.message);save.disabled=false;}
 };
}

load().catch(e=>{if($('login').hidden)toast(e.message)});

function mappingPanel(){
 const rules=data.mappings||[],events=data.rows.filter(r=>r.kind==='event'&&eligible(r));
 const get=key=>data.rows.find(r=>r.key===key);
 const label=r=>[r.title,providers[r.feed]||r.feed,r.category,date(r.start)||'Time TBD',r.id].filter(Boolean).join(' · ');
 const linked=key=>rules.some(m=>m.kind==='match'&&m.src===key);
 const primary=key=>rules.some(m=>m.kind==='match'&&m.target===key);
 const leagues=[...new Set(events.map(r=>r.category).filter(Boolean))].sort();
 const select=(id,title)=>'<label>'+title+'<input type="search" id="'+id+'Search" placeholder="Search teams, league or source"><select required id="'+id+'"></select></label>';
 const ruleRow=m=>{
  const r=get(m.src),live=m.kind==='league'?events.some(x=>x.category===m.src):eligible(r)&&r.mappedTo===m.target;
  const info=m.kind==='league'?'All sources · current and future events':[providers[m.meta.sourceFeed],providers[m.meta.targetFeed],date(m.meta.start)].join(' · ');
  return '<div class="mapping-row"><div><small>'+esc(m.kind==='league'?'LEAGUE':'MATCH')+' · '+(live?'ACTIVE':'INACTIVE')+'</small><h3>'+esc(m.meta.from)+' → '+esc(m.meta.to)+'</h3><p>'+esc(info)+'</p></div><button data-unmap="'+esc(m.id)+'">Remove</button></div>';
 };
 $('summary').innerHTML=summary(rules.filter(m=>m.kind==='match').length,'match links')+summary(rules.filter(m=>m.kind==='league').length,'league aliases');
 $('results').innerHTML='<div id="mappingPanel"><form id="matchMap" class="source"><h2>Link two broadcasts</h2>'+
  '<p>The app already groups matching teams with compatible leagues and kickoffs within five minutes. Link a missed match here. Each provider keeps its own streams.</p>'+
  '<div class="duo">'+select('secondary','Additional broadcast')+select('primaryMatch','Primary match shown in the app')+'</div>'+
  '<div class="mapPreview" id="matchPreview" aria-live="polite"></div><div><button class="primary" id="linkMatch">Link match</button></div></form>'+
  '<form id="leagueMap" class="source"><h2>Standardize a league name</h2><p>Apply one spelling to this league across all feeds. The rule also applies to future imports.</p>'+
  '<div class="duo"><label>League in feed<select id="alias" required>'+options([['','Choose a league'],...leagues.map(l=>[l,l])])+'</select></label>'+
  '<label>League name in app<input id="canonical" required maxlength="160" list="leagueNames" placeholder="Choose or type a league"><datalist id="leagueNames">'+options(leagues.map(l=>[l,l]))+'</datalist></label></div>'+
  '<p id="leaguePreview" aria-live="polite"></p><div><button class="primary">Save league alias</button></div></form>'+
  '<section class="source"><h2>Saved mappings</h2><p>Remove a rule to restore the original feed details. Automatic grouping still applies.</p>'+
  (rules.map(ruleRow).join('')||'<p>No manual mappings yet.</p>')+'</section></div>';
 const preview=()=>{
  const a=get($('secondary').value),b=get($('primaryMatch').value);
  const valid=a&&b&&a.key!==b.key;
  $('linkMatch').disabled=!valid;
  $('matchPreview').textContent=valid?label(a)+' → '+label(b)+' · Uses the primary kickoff, expiry and league.': 'Choose both listings to preview the change.';
 };
 function fill(id,chosen){
  const term=$(id+'Search').value.trim().toLowerCase();
  const matches=events.filter(r=>!linked(r.key)&&(id==='secondary'?!primary(r.key):r.start&&r.key!==$('secondary').value)&&label(r).toLowerCase().includes(term));
  $(id).innerHTML=options([['','Choose a match ('+matches.length+')'],...matches.map(r=>[r.key,label(r)])],chosen);
  preview();
 }
 for(const id of ['secondary','primaryMatch']){
  $(id+'Search').oninput=()=>{fill(id,'');if(id==='secondary')fill('primaryMatch','')};
  $(id).onchange=()=>{if(id==='secondary')fill('primaryMatch',$('primaryMatch').value);preview()};
 }
 fill('secondary',draftKey);fill('primaryMatch',primary(draftKey)?draftKey:'');
 if(linked(draftKey))$('matchPreview').textContent='Already linked. Remove the saved link below to change it.';
 $('alias').onchange=()=>{$('leaguePreview').textContent=$('alias').value?events.filter(r=>r.category===$('alias').value).length+' current listings use this name.':''};
 async function publish(body,button){
  button.disabled=true;
  try{await api('mapping',body);draftKey='';await load();toast(body.remove?'Mapping removed':'Mapping published')}
  catch(err){toast(err.message)}finally{button.disabled=false}
 }
 $('matchMap').onsubmit=e=>{
  e.preventDefault();
  const a=get($('secondary').value),b=get($('primaryMatch').value);
  if(!a||!b)return;
  publish({kind:'match',src:a.key,target:b.key,srcVersion:a.version,targetVersion:b.version},$('linkMatch'));
 };
 $('leagueMap').onsubmit=e=>{
  e.preventDefault();
  publish({kind:'league',src:$('alias').value,target:$('canonical').value.trim()},$('leagueMap').querySelector('button'));
 };
 $('mappingPanel').onclick=e=>{
  const id=e.target.dataset.unmap;
  if(id&&confirm('Remove this mapping and restore feed details?'))publish({remove:id},e.target);
 };
}
