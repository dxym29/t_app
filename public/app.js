let outputStatusRows=[];
async function loadEpisodeSummary(){
  if(!currentNovel)return;
  const summary=await api(`/api/episodes/${currentNovel.id}/summary`);
  const host=$('episodeSummary');
  if(host)host.textContent=`Raw chapters: ${Number(summary.raw||0).toLocaleString()} • Translated: ${Number(summary.translated||0).toLocaleString()} • Remaining: ${Number(summary.untranslated||0).toLocaleString()}`;
}
async function loadOutputStatus(){
  if(!currentNovel)return;
  outputStatusRows=await api(`/api/episodes/${currentNovel.id}/output-status`);
  renderOutputStatus();
}
function renderOutputStatus(){
  const host=$('outputStatusTable');if(!host)return;
  const field=$('outputStatusField')?.value||'raw';
  const state=$('outputStatusState')?.value||'missing';
  const label=field==='raw'?'Raw':'Translation';
  const rows=outputStatusRows.filter(x=>Boolean(x[field])===(state==='exists'));
  host.innerHTML=`<p class="muted">${label} ${state==='exists'?'ရှိ':'မရှိ'}တဲ့ Chapter ${rows.length} ခု</p>`+
    (rows.length?rows.map(x=>`<button type="button" class="ep outputStatusItem" data-output-episode="${esc(String(x.id))}" style="display:block;width:100%;text-align:left;margin:6px 0;cursor:pointer"><b>#${esc(String(x.number))} ${esc(x.title||'')}</b><small style="display:block">ဖွင့်ရန် နှိပ်ပါ</small></button>`).join(''):'<p class="muted">ကိုက်ညီတဲ့ Chapter မရှိပါ။</p>');
}
document.addEventListener('change',e=>{if(e.target?.id==='outputStatusField'||e.target?.id==='outputStatusState')renderOutputStatus()});
document.addEventListener('click',async e=>{
  const item=e.target.closest('[data-output-episode]');if(!item)return;
  const episode=episodes.find(x=>String(x.id)===item.dataset.outputEpisode);if(!episode)return;
  try{
    $('episodeSelect').value=episode.id;
    await loadEpisode(episode);
    $('episodeEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(err){setStatus(err.message||'Could not open chapter')}
});
const $=id=>document.getElementById(id);
let novels=[],episodes=[],glossary=null,currentNovel=null,currentEpisode=null,extractedCandidates=[],glossaryReviewItems=[];
async function api(url,opts={}){const r=await fetch(url,{headers:{'Content-Type':'application/json',...(opts.headers||{})},...opts});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Request failed');return j}
function askInputDialog({title,label,placeholder='',value='',numeric=false}){
 return new Promise(resolve=>{
  const overlay=document.createElement('div');
  overlay.style.cssText='position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(0,0,0,.48)';
  const panel=document.createElement('form');
  panel.style.cssText='width:min(420px,100%);padding:20px;background:#fff;color:#18202a;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.28)';
  const heading=document.createElement('h2');heading.textContent=title;heading.style.margin='0 0 12px';
  const caption=document.createElement('label');caption.textContent=label;caption.style.cssText='display:block;font-size:14px;font-weight:600';
  const field=document.createElement('input');field.type='text';field.value=value;field.placeholder=placeholder;field.autocomplete='off';field.required=true;
  if(numeric){field.inputMode='numeric';field.pattern='[0-9]*';}
  field.style.cssText='display:block;width:100%;margin:8px 0 16px;padding:11px;border:1px solid #ccd3da;border-radius:8px;font:inherit;box-sizing:border-box';
  const actions=document.createElement('div');actions.style.cssText='display:flex;justify-content:flex-end;gap:8px';
  const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel';
  const submit=document.createElement('button');submit.type='submit';submit.textContent='Continue';submit.style.cssText='background:#1769e0;color:#fff';
  actions.append(cancel,submit);panel.append(heading,caption,field,actions);overlay.append(panel);document.body.append(overlay);
  let finished=false;
  const close=result=>{if(finished)return;finished=true;document.removeEventListener('keydown',onKey);overlay.remove();resolve(result)};
  const onKey=e=>{if(e.key==='Escape'){e.preventDefault();close(null)}};
  panel.addEventListener('submit',e=>{e.preventDefault();const result=field.value.trim();if(!result){field.focus();return}close(result)});
  cancel.addEventListener('click',()=>close(null));
  overlay.addEventListener('click',e=>{if(e.target===overlay)close(null)});
  document.addEventListener('keydown',onKey);
  requestAnimationFrame(()=>{field.focus();field.select()});
 });
}
function esc(s=''){return s.replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]))}
function setStatus(t,ok=false){$('status').textContent=t;$('status').className=ok?'ok':'err'}
function saveNotice(message='Saved successfully'){let n=$('saveNotice');if(!n){n=document.createElement('div');n.id='saveNotice';n.style.cssText='position:fixed;right:20px;top:20px;z-index:9999;padding:12px 18px;border-radius:8px;background:#198754;color:#fff;font-size:14px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.18);transition:opacity .25s';document.body.appendChild(n)}n.textContent='✓ '+message;n.style.opacity='1';clearTimeout(n._timer);n._timer=setTimeout(()=>n.style.opacity='0',2200)}
function charCount(text=''){return Array.from(String(text)).length}
function cleanTermText(text=''){return String(text??'').replace(/\s+/g,' ').trim()}
function updateStats(){const s=$('source').value,p1=$('translation').value,p2=$('polishedTranslation').value;$('sourceStats').textContent=`Source characters: ${charCount(s).toLocaleString()}`;$('pass1Stats').textContent=`Pass 1 characters: ${charCount(p1).toLocaleString()}`;$('pass2Stats').textContent=p2.trim()?`Pass 2 characters: ${charCount(p2).toLocaleString()} • Difference vs Pass 1: ${charCount(p2)-charCount(p1)>=0?'+':''}${(charCount(p2)-charCount(p1)).toLocaleString()}`:'Pass 2 not generated yet.'}
function clearNovel(){$('novelName').value='';$('novelStyle').value='';$('episodeSelect').innerHTML='';$('episodes').innerHTML='';$('glossary').innerHTML='';$('extractedGlossary').textContent='No extraction yet.';extractedCandidates=[]}
async function loadNovels(){novels=await api('/api/novels');$('novelSelect').innerHTML=novels.map(n=>`<option value="${n.id}">${esc(n.name)}</option>`).join('');if(!novels.length){currentNovel=null;clearNovel();return}const saved=sessionStorage.getItem('novelId');currentNovel=novels.find(n=>n.id===saved)||novels[0];$('novelSelect').value=currentNovel.id;await loadNovel()}
async function loadNovel(){currentNovel=novels.find(n=>n.id===$('novelSelect').value)||currentNovel;if(!currentNovel)return;sessionStorage.setItem('novelId',currentNovel.id);$('novelName').value=currentNovel.name;$('novelStyle').value=currentNovel.style||'';const[g,list]=await Promise.all([api(`/api/glossary/${currentNovel.id}`),api(`/api/episodes/${currentNovel.id}/list`)]);glossary=g;renderGlossary();await loadGlossaryReview().catch(e=>{console.warn('Glossary review queue unavailable:',e);});episodes=list;renderEpisodes();loadEpisodeSummary().catch(e=>console.warn('Episode summary unavailable:',e));loadOutputStatus().catch(e=>console.warn('Output status unavailable:',e));$('episodeSelect').innerHTML=episodes.map(e=>`<option value="${e.id}">#${e.number} ${esc(e.title||'')}</option>`).join('');const saved=sessionStorage.getItem('episodeId');const selected=episodes.find(e=>e.id===saved)||episodes[0];if(selected){$('episodeSelect').value=selected.id;await loadEpisode(selected)}else clearEpisode()}
function clearEpisode(){$('episodeNumber').value='';$('episodeTitle').value='';$('source').value='';$('translation').value='';$('polishedTranslation').value='';$('extractedGlossary').textContent='No extraction yet.';extractedCandidates=[];updateStats();currentEpisode=null}
async function loadEpisode(e){if(!e)return;const full=(e.source!==undefined&&e.translation!==undefined)?e:await api(`/api/episodes/${currentNovel.id}/${e.id}`);currentEpisode=full;$('episodeNumber').value=full.number;$('episodeTitle').value=full.title||'';$('source').value=full.source||'';$('translation').value=full.translation||'';$('polishedTranslation').value='';sessionStorage.setItem('episodeId',full.id);updateStats()}
function renderEpisodes(){ $('episodes').innerHTML=episodes.map(e=>`<div class="ep"><b>#${e.number} ${esc(e.title||'')}</b><br><small>${esc(e.status||'')}</small></div>`).join('') }
function renderGlossary(){const all=[];for(const type of Object.keys(glossary||{}))for(const x of glossary[type]||[])all.push({type,...x});$('glossary').innerHTML=all.map(x=>`<div class="term"><button onclick="delTerm('${x.type}','${x.id}')">Delete</button><b>${esc(x.original)} → ${esc(x.translation)}</b><small>${esc(x.type)} ${x.voice?`• ${esc(x.voice)}`:''}<br>${esc(x.note||'')}</small></div>`).join('')}

async function loadGlossaryReview(){
 if(!currentNovel){glossaryReviewItems=[];renderGlossaryReview();return}
 const result=await api('/api/glossary-review/'+encodeURIComponent(currentNovel.id));
 glossaryReviewItems=Array.isArray(result.items)?result.items:[];
 renderGlossaryReview();
}
function renderGlossaryReview(){
 const host=$('glossaryReview'),count=$('glossaryReviewCount');if(!host)return;
 if(count)count.textContent=String(glossaryReviewItems.length)+' pending';
 host.innerHTML=glossaryReviewItems.length?glossaryReviewItems.map(item=>{
  const meta=item.review||{},reason=String(meta.reason||'Needs review').replace(/_/g,' ');
  const classification='Entity: '+String(meta.entityType||'legacy / unknown').replace(/_/g,' ')+' • Strategy: '+String(meta.translationStrategy||'unknown').replace(/_/g,' ')+(meta.identitySensitive?' • Identity-sensitive':'')+(meta.classificationReason?' • '+meta.classificationReason:'');
  return '<div class="term"><b>'+esc(item.original)+' →</b><input data-review-translation="'+esc(item.id)+'" value="'+esc(item.translation||'')+'" aria-label="Myanmar translation for '+esc(item.original)+'"><small>'+esc(item.type)+' • '+esc(reason)+' • confidence '+Math.round(Number(meta.confidence||0)*100)+'%<br>'+esc(classification)+(meta.context?'<br>Context: '+esc(meta.context):'')+(meta.aliasOf?'<br>Possible alias of: '+esc(meta.aliasOf):'')+'<br>Chapter '+esc(String(meta.chapterNo||'?'))+'</small><div class="row"><button type="button" data-glossary-review="approve" data-review-id="'+esc(item.id)+'">Approve</button><button type="button" class="danger" data-glossary-review="reject" data-review-id="'+esc(item.id)+'">Reject</button></div></div>';
 }).join(''):'<p class="muted">Review လုပ်ရန် Glossary အသစ် မရှိသေးပါ။</p>';
}
async function handleGlossaryReview(action,id){
 if(!currentNovel||!id)return;
 if(action==='approve'){
  const field=document.querySelector('[data-review-translation="'+CSS.escape(id)+'"]');
  const translation=String(field?.value||'').trim();
  await api('/api/glossary-review/'+encodeURIComponent(currentNovel.id)+'/'+encodeURIComponent(id)+'/approve',{method:'POST',body:JSON.stringify({translation})});
 }else{
  if(!confirm('ဒီ Glossary candidate ကို ပယ်ဖျက်မှာ သေချာပါသလား။'))return;
  await api('/api/glossary-review/'+encodeURIComponent(currentNovel.id)+'/'+encodeURIComponent(id),{method:'DELETE'});
 }
 glossary=await api('/api/glossary/'+currentNovel.id);renderGlossary();await loadGlossaryReview();saveNotice(action==='approve'?'Glossary approved':'Glossary rejected');
}
window.refreshGlossaryReview=loadGlossaryReview;
document.addEventListener('click',e=>{
 const button=e.target.closest('[data-glossary-review]');if(!button)return;
 handleGlossaryReview(button.dataset.glossaryReview,button.dataset.reviewId).catch(error=>setStatus(error.message||'Glossary review failed'));
});

function renderExtracted(g){extractedCandidates=[];const rows=[];for(const type of ['characters','items','organizations','locations'])for(const x of g[type]||[]){const index=extractedCandidates.length;const original=cleanTermText(x.original),suggested=cleanTermText(x.suggested);if(!original)continue;extractedCandidates.push({type,original,suggested});rows.push(`<div class="term"><button type="button" onclick="addExtractedGlossary(${index})">Add</button><b>${esc(original)} → ${esc(suggested)}</b><small>${esc(type)}</small></div>`)}$('extractedGlossary').innerHTML=rows.length?rows.join(''):'No important recurring entities found.'}
function addExtractedGlossary(index){const x=extractedCandidates[index];if(!x)return;$('termType').value=x.type;$('termOriginal').value=cleanTermText(x.original);$('termTranslation').value=cleanTermText(x.suggested);$('termNote').value='';$('termVoice').value='';$('termOriginal').focus();setStatus(`Added to Glossary editor • ${x.original}`,true)}
async function fetchChapter(){const url=$('chapterUrl').value.trim();if(!url)return alert('Paste a NovelPing chapter URL first.');$('fetchChapterBtn').disabled=true;$('fetchStatus').textContent='Fetching chapter...';setStatus('Fetching chapter from NovelPing...',true);try{const j=await api('/api/fetch-chapter',{method:'POST',body:JSON.stringify({url})});$('source').value=j.source||'';if(j.number)$('episodeNumber').value=j.number;if(j.title)$('episodeTitle').value=j.title;updateStats();$('fetchStatus').textContent=`Fetched ${j.number?`Chapter ${j.number} • `:''}${j.sourceChars.toLocaleString()} characters` ;setStatus('Chapter fetched into Original. Nothing was saved to the database yet.',true)}catch(e){$('fetchStatus').textContent='Fetch failed.';setStatus(e.message)}finally{$('fetchChapterBtn').disabled=false}}
async function createNovel(){const name=await askInputDialog({title:'New Novel',label:'Novel name',placeholder:'Enter novel name'});if(name===null)return;try{const n=await api('/api/novels',{method:'POST',body:JSON.stringify({name,style:''})});sessionStorage.setItem('novelId',n.id);await loadNovels();$('novelSelect').value=n.id;await loadNovel();setStatus('Novel created successfully.',true)}catch(e){setStatus('Could not create novel: '+(e.message||e))}}
async function createEpisode(){if(!currentNovel)return alert('Create/select a novel first.');const raw=await askInputDialog({title:'New Episode',label:'Episode number',placeholder:'Enter a positive whole number',numeric:true});if(raw===null)return;if(!/^\d+$/.test(raw)||Number(raw)<1||!Number.isSafeInteger(Number(raw)))return setStatus('Episode number must be a positive whole number.');const num=Number(raw);try{const e=await api(`/api/episodes/${currentNovel.id}`,{method:'POST',body:JSON.stringify({number:num,title:'',source:'',translation:''})});episodes.push({id:e.id,novel_id:e.novel_id,number:e.number,title:e.title||'',status:e.status||'draft',model:e.model||'',updated_at:e.updated_at||''});episodes.sort((a,b)=>Number(a.number)-Number(b.number));renderEpisodes();$('episodeSelect').innerHTML=episodes.map(x=>`<option value="${x.id}">#${x.number} ${esc(x.title||'')}</option>`).join('');$('episodeSelect').value=e.id;await loadEpisode(e);setStatus('Episode created successfully.',true)}catch(err){setStatus('Could not create episode: '+(err.message||err))}}
async function translate(mode='gemini'){if(!currentNovel)return alert('Select a novel first.');if(!$('source').value.trim())return alert('Paste source text first.');const isNsfw=mode==='local-fallback',button=$(isNsfw?'nsfwTranslateBtn':'translateBtn');setStatus(isNsfw?'Translating with Gemini first; local HY-MT3 is used only if this task is blocked...':'Translating with Gemini...',true);button.disabled=true;try{const j=await api('/api/translate',{method:'POST',body:JSON.stringify({novelId:currentNovel.id,episodeId:currentEpisode?.id||null,source:$('source').value,provider:'gemini'})});let text=String(j.translation??'').trim();if(!text&&currentEpisode?.id){try{const saved=await api(`/api/episodes/${currentNovel.id}/${currentEpisode.id}`);text=String(saved.translation??'').trim();if(text){currentEpisode=saved}}catch{}}if(!text)throw new Error('Pass 1 completed but no translation text was returned. The result was not placed in the box. Please retry this same chapter.');$('translation').value=text;$('polishedTranslation').value='';if(currentEpisode){currentEpisode.translation=text;}updateStats();if(currentEpisode?.id){loadOutputStatus().catch(()=>{});loadEpisodeSummary().catch(()=>{});}const localIds=j.nsfwScan?.localParagraphIds||[];const routeNote=j.nsfwScan?.reason?` • Full chapter Local (${j.nsfwScan.reason})`:localIds.length?` • Local paragraphs: ${localIds.join(', ')}`:j.fallback?' • Full chapter Local':'';setStatus(`Pass 1 done • ${j.model||'Gemini'}${routeNote}`,true)}catch(e){setStatus(e.message)}finally{button.disabled=false}}
async function extractGlossary(){if(!$('source').value.trim())return alert('Paste source text first.');$('extractGlossaryBtn').disabled=true;setStatus('Extracting glossary...',true);try{const j=await api('/api/extract-glossary',{method:'POST',body:JSON.stringify({source:$('source').value})});renderExtracted(j.glossary);setStatus(`Glossary extracted • ${j.model}`,true)}catch(e){setStatus(e.message)}finally{$('extractGlossaryBtn').disabled=false}}
async function polish(){if(!currentNovel)return alert('Select a novel first.');if(!$('translation').value.trim())return alert('Translate first.');$('polishBtn').disabled=true;setStatus('Polishing Myanmar...',true);try{const j=await api('/api/polish',{method:'POST',body:JSON.stringify({novelId:currentNovel.id,translation:$('translation').value,episodeId:currentEpisode?.id||null})});$('polishedTranslation').value=j.translation;if(currentEpisode){currentEpisode.translation=j.translation;}updateStats();loadOutputStatus().catch(()=>{});loadEpisodeSummary().catch(()=>{});if(j.phase2OutputAccepted===true){setStatus('Pass 2 output accepted • corrective passes: '+(j.correctivePasses??0)+(j.validationWarnings?.length?' • remaining warnings accepted':'')+' • '+(j.model||'model'),true)}else if(j.polishFallback||j.validated===false){setStatus('Pass 2 validation failed. '+(j.validationWarnings||[]).join('; '),false)}else{setStatus('Pass 2 polished successfully • '+(j.model||'model'),true)}}catch(e){setStatus(e.message)}finally{$('polishBtn').disabled=false}}
async function saveNovel(){if(!currentNovel)return;const n=await api(`/api/novels/${currentNovel.id}`,{method:'PUT',body:JSON.stringify({name:$('novelName').value,style:$('novelStyle').value})});currentNovel=n;const i=novels.findIndex(x=>x.id===n.id);if(i>=0)novels[i]=n;saveNotice('Novel saved successfully')}
async function saveEpisode(){if(!currentEpisode)return alert('Create/select an episode first.');const finalText=$('polishedTranslation').value.trim()||$('translation').value;if(!finalText.trim())return alert('Translate first.');const e=await api(`/api/episodes/${currentNovel.id}/${currentEpisode.id}`,{method:'PUT',body:JSON.stringify({number:Number($('episodeNumber').value),title:$('episodeTitle').value,source:$('source').value,translation:finalText,status:'translated'})});currentEpisode=e;const i=episodes.findIndex(x=>x.id===e.id);const meta={id:e.id,novel_id:e.novel_id,number:e.number,title:e.title||'',status:e.status||'translated',model:e.model||'',updated_at:e.updated_at||''};if(i>=0)episodes[i]=meta;else episodes.push(meta);episodes.sort((a,b)=>Number(a.number)-Number(b.number));renderEpisodes();$('episodeSelect').innerHTML=episodes.map(x=>`<option value="${x.id}">#${x.number} ${esc(x.title||'')}</option>`).join('');$('episodeSelect').value=e.id;loadEpisodeSummary().catch(()=>{});saveNotice($('polishedTranslation').value.trim()?'Final Pass 2 saved successfully':'Pass 1 saved successfully')}
async function addTerm(){if(!currentNovel)return;const original=cleanTermText($('termOriginal').value),translation=cleanTermText($('termTranslation').value);if(!original||!translation)return alert('Original and Myanmar name are required.');await api(`/api/glossary/${currentNovel.id}`,{method:'POST',body:JSON.stringify({type:$('termType').value,original,translation,note:$('termNote').value.trim(),voice:$('termVoice').value.trim()})});glossary=await api(`/api/glossary/${currentNovel.id}`);renderGlossary();['termOriginal','termTranslation','termNote','termVoice'].forEach(id=>$(id).value='')}
async function delTerm(type,id){await api(`/api/glossary/${currentNovel.id}/${type}/${id}`,{method:'DELETE'});glossary=await api(`/api/glossary/${currentNovel.id}`);renderGlossary()}
async function exportTemplate(){if(!currentNovel)return alert('Select a novel first.');try{const r=await fetch(`/api/export/template/${currentNovel.id}?_=${Date.now()}`,{cache:'no-store'});if(!r.ok){const j=await r.json().catch(()=>({}));throw new Error(j.error||'Excel export failed')}const blob=await r.blob();const cd=r.headers.get('Content-Disposition')||'';const m=cd.match(/filename="?([^";]+)"?/i);const filename=m?m[1]:`novel-${currentNovel.id}-mm-novel.xlsx`;const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);saveNotice('Website Excel exported successfully')}catch(e){alert(e.message)}}
async function exportData(novelOnly=false){const url=novelOnly?`/api/export/novel/${currentNovel.id}`:'/api/export/all';const r=await fetch(url);const blob=await r.blob();const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=novelOnly?`novel-${currentNovel.id}.json`:'webnovel-backup.json';a.click();URL.revokeObjectURL(a.href)}
async function importBackup(file){const text=await file.text();const data=JSON.parse(text);const r=await api('/api/import',{method:'POST',body:JSON.stringify(data)});alert(`Imported ${r.novels} novel(s), ${r.episodes} episode(s).`);await loadNovels()}
$('novelSelect').onchange=loadNovel;$('newNovelBtn').onclick=createNovel;$('saveNovelBtn').onclick=saveNovel;$('newEpisodeBtn').onclick=createEpisode;$('episodeSelect').onchange=()=>loadEpisode(episodes.find(e=>e.id===$('episodeSelect').value));$('fetchChapterBtn').onclick=fetchChapter;$('translateBtn').onclick=()=>translate('gemini');$('nsfwTranslateBtn').onclick=()=>translate('local-fallback');$('extractGlossaryBtn').onclick=extractGlossary;$('polishBtn').onclick=polish;$('copyPass1Btn').onclick=()=>navigator.clipboard.writeText($('translation').value);$('copyBtn').onclick=()=>navigator.clipboard.writeText($('polishedTranslation').value||$('translation').value);$('saveEpisodeBtn').onclick=saveEpisode;$('addTermBtn').onclick=addTerm;$('exportTemplateBtn').onclick=exportTemplate;$('exportNovelBtn').onclick=()=>exportData(true);$('exportAllBtn').onclick=()=>exportData(false);$('importFile').onchange=e=>e.target.files[0]&&importBackup(e.target.files[0]);$('source').oninput=updateStats;$('translation').oninput=updateStats;$('polishedTranslation').oninput=updateStats;$('deleteNovelBtn').onclick=async()=>{if(currentNovel&&confirm('Delete this novel?')){await api(`/api/novels/${currentNovel.id}`,{method:'DELETE'});sessionStorage.removeItem('novelId');await loadNovels()}};$('deleteEpisodeBtn').onclick=async()=>{if(currentEpisode&&confirm('Delete this episode?')){await api(`/api/episodes/${currentNovel.id}/${currentEpisode.id}`,{method:'DELETE'});episodes=episodes.filter(e=>e.id!==currentEpisode.id);renderEpisodes();$('episodeSelect').innerHTML=episodes.map(x=>`<option value="${x.id}">#${x.number} ${esc(x.title||'')}</option>`).join('');loadEpisodeSummary().catch(()=>{});const next=episodes[0];if(next){$('episodeSelect').value=next.id;await loadEpisode(next)}else clearEpisode()}};loadNovels().catch(e=>setStatus(e.message));