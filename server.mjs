import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import crypto from 'crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { GoogleGenAI } from '@google/genai';
import { createClient } from '@supabase/supabase-js';
import { createSqliteStore } from './electron/sqlite-store.mjs';
import { fetchNovelPingChapter, set69shubaCookie, set69shubaPage } from './fetcher.mjs';
import { scanNsfwParagraphs } from './nsfw-scanner.mjs';

const app=express();
const PORT=process.env.PORT||3000;
app.use(express.json({limit:'20mb'}));
app.use(express.static('public'));

const apiKeySlots=[
 {label:'translation-primary',apiKey:process.env.GEMINI_API_KEY},
 {label:'glossary-primary',apiKey:process.env.GEMINI_GLOSSARY_API_KEY||process.env.GEMINI_API_KEY_2},
 {label:'polish-primary',apiKey:process.env.GEMINI_POLISH_API_KEY||process.env.GEMINI_API_KEY_3},
 {label:'backup-1',apiKey:process.env.GEMINI_BACKUP_API_KEY_1||process.env.GEMINI_FALLBACK_API_KEY_1},
 {label:'backup-2',apiKey:process.env.GEMINI_BACKUP_API_KEY_2||process.env.GEMINI_FALLBACK_API_KEY_2},
 {label:'backup-3',apiKey:process.env.GEMINI_BACKUP_API_KEY_3||process.env.GEMINI_FALLBACK_API_KEY_3},
 {label:'backup-4',apiKey:process.env.GEMINI_BACKUP_API_KEY_4||process.env.GEMINI_FALLBACK_API_KEY_4},
 {label:'backup-5',apiKey:process.env.GEMINI_BACKUP_API_KEY_5||process.env.GEMINI_FALLBACK_API_KEY_5},
 {label:'backup-6',apiKey:process.env.GEMINI_BACKUP_API_KEY_6||process.env.GEMINI_FALLBACK_API_KEY_6},
 {label:'backup-7',apiKey:process.env.GEMINI_BACKUP_API_KEY_7||process.env.GEMINI_FALLBACK_API_KEY_7},
 {label:'backup-8',apiKey:process.env.GEMINI_BACKUP_API_KEY_8||process.env.GEMINI_FALLBACK_API_KEY_8},
 {label:'backup-9',apiKey:process.env.GEMINI_BACKUP_API_KEY_9||process.env.GEMINI_FALLBACK_API_KEY_9},
 {label:'backup-10',apiKey:process.env.GEMINI_BACKUP_API_KEY_10||process.env.GEMINI_FALLBACK_API_KEY_10}
].map(x=>({...x,apiKey:String(x.apiKey||'').trim()})).filter(x=>x.apiKey);
const apiClientsByKey=new Map();
function getAiClient(apiKey,label){
 const key=String(apiKey||'').trim();
 if(!key)return null;
 if(!apiClientsByKey.has(key))apiClientsByKey.set(key,{ai:new GoogleGenAI({apiKey:key}),apiKey:key,label});
 return apiClientsByKey.get(key);
}
const primaryAiTranslate=getAiClient(process.env.GEMINI_API_KEY,'translation-primary');
const primaryAiGlossary=getAiClient(process.env.GEMINI_GLOSSARY_API_KEY||process.env.GEMINI_API_KEY_2,'glossary-primary');
const primaryAiPolish=getAiClient(process.env.GEMINI_POLISH_API_KEY||process.env.GEMINI_API_KEY_3,'polish-primary');
const allAiClients=[...new Map(apiKeySlots.map(x=>[x.apiKey,getAiClient(x.apiKey,x.label)]).filter(x=>x[1])).values()];
const quotaCooldownUntil=new Map();
const modelQuotaCooldownUntil=new Map();
const supabase = process.env.DATABASE_MODE === 'sqlite'
 ? createSqliteStore(process.env.SQLITE_DATABASE_PATH)
 : createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});
const MODELS=['gemini-3.1-flash-lite','gemini-3.5-flash-lite','gemini-2.5-flash-lite','gemini-3.5-flash','gemini-3.6-flash','gemini-3.8-flash','gemini-4-hydrogen'];
const MODEL_TIMEOUT=45000;

function id(){return crypto.randomUUID()}
function fail(res,e){console.error(e);return res.status(500).json({error:e.message||'Server error'})}
async function q(promise){const {data,error}=await promise;if(error)throw new Error(error.message);return data}
function sleep(ms){return new Promise(r=>setTimeout(r,ms))}
function isQuotaExceeded(error){
 const message=String(error?.message||error||'');
 const code=String(error?.code||error?.status||error?.statusCode||error?.response?.status||'');
 const status=Number(error?.status||error?.statusCode||error?.response?.status||0);
 return status===429||/RESOURCE_EXHAUSTED|QUOTA_EXCEEDED|RATE_LIMIT/i.test(code)||/quota.?exceeded|resource.?exhausted|rate.?limit.?exceeded|requests.?per.?day|requests.?per.?minute|tokens.?per.?minute|429|billing.?not.?enabled/i.test(message);
}
function isModelScopedQuotaExceeded(error){
 const details=[error?.message,error?.details,error?.errorDetails,error?.response?.body].map(value=>{
  if(typeof value==='string')return value;
  try{return JSON.stringify(value||'')}catch{return ''}
 }).join(' ');
 return /per[ _-]?model|model[ _-]?(?:quota|limit|requests)|(?:quota|limit|requests)[ _-]?per[ _-]?model/i.test(details);
}

async function generateModel(ai,prompt,model,jsonMode=false){
 const started=Date.now();
 console.log('Trying model: '+model);
 const response=await ai.models.generateContent({model,contents:prompt,config:{temperature:jsonMode?0.2:0.7,maxOutputTokens:65536,automaticContinuation:false,...(jsonMode?{responseMimeType:'application/json'}:{}),httpOptions:{timeout:MODEL_TIMEOUT}}});
 const text=String(response.text||'');
 const candidates=response.candidates||[];
 const finishReasons=candidates.map(c=>c.finishReason||'unknown');
 const promptFeedback=response.promptFeedback?.blockReason||null;
 const normalizedReasons=finishReasons.map(x=>String(x).toUpperCase());
 const blocked=normalizedReasons.some(x=>['SAFETY','PROHIBITED_CONTENT'].includes(x))||/PROHIBITED_CONTENT|SAFETY/i.test(String(promptFeedback||''));
 console.log('MODEL RESPONSE: '+model+' ('+(Date.now()-started)+'ms; outputChars='+text.length+'; finishReason='+(finishReasons.join(',')||'no-candidates')+(promptFeedback?'; blockReason='+promptFeedback:'')+')');
 if(blocked){const error=new Error('Gemini blocked this task; finishReason='+(finishReasons.join(',')||'unknown')+(promptFeedback?'; blockReason='+promptFeedback:''));error.code='PROHIBITED_CONTENT';throw error;}
 if(normalizedReasons.some(x=>['MAX_TOKENS','RECITATION'].includes(x)))throw new Error('Incomplete model output from '+model+'; finishReason='+finishReasons.join(','));
 if(!text.trim())throw new Error('Empty model output from '+model+'; finishReason='+(finishReasons.join(',')||'no-candidates'));
 return {text,model,finishReasons,promptFeedback};
}
function isProhibitedContent(error){
 const code=String(error?.code||error?.status||'').toUpperCase();
 const message=String(error?.message||error||'').toUpperCase();
 return code==='PROHIBITED_CONTENT'||/PROHIBITED[_ ]CONTENT|SAFETY[_ ]BLOCK|BLOCK_REASON[^\\n]*SAFETY|FINISHREASON=SAFETY|FINISH REASON[^\\n]*SAFETY/.test(message);
}
const LOCAL_AI_BASE_URL=String(process.env.LOCAL_AI_BASE_URL||'http://127.0.0.1:11434').replace(/\/+$/,'');
const LOCAL_HYMT3_MODEL=String(process.env.HYMT3_LOCAL_MODEL||'hy-mt3-7b').trim();
async function writeLocalAiDiagnostic(message){
 try{
  const dbPath=String(process.env.SQLITE_DATABASE_PATH||'').trim();
  const logPath=dbPath?path.join(path.dirname(dbPath),'local-ai.log'):path.join(process.cwd(),'local-ai.log');
  await fs.appendFile(logPath,'['+new Date().toISOString()+'] '+message+'\\n','utf8');
 }catch(logError){console.error('Could not write local-ai.log:',String(logError?.message||logError));}
}
function describeLocalAiError(error){
 const parts=[];
 for(let current=error,depth=0;current&&depth<4;current=current.cause,depth++){
  const item={name:current.name||'Error',message:String(current.message||current)};
  for(const key of ['code','errno','syscall','address','port'])if(current[key]!==undefined)item[key]=current[key];
  parts.push(item);
 }
 return parts;
}
const LOCAL_AI_TIMEOUT_MS=Math.max(Number(process.env.LOCAL_AI_TIMEOUT_MS)||0,86400000);
async function requestLocalOllama(url,body){
 const controller=AbortSignal.timeout(LOCAL_AI_TIMEOUT_MS);
 const parsed=new URL(url);
 return await new Promise((resolve,reject)=>{
  const request=http.request(parsed,{method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)},signal:controller},resolve);
  request.setTimeout(LOCAL_AI_TIMEOUT_MS,()=>request.destroy(new Error('Local HY-MT3 socket inactivity timeout after '+LOCAL_AI_TIMEOUT_MS+' ms')));
  request.once('error',reject);
  request.end(body);
 });
}
async function runLocalHyMt3Task(prompt,tag,jsonMode=false){
 const started=Date.now(),url=LOCAL_AI_BASE_URL+'/api/chat';
 await writeLocalAiDiagnostic('REQUEST START tag='+tag+' model='+LOCAL_HYMT3_MODEL+' url='+url+' jsonMode='+Boolean(jsonMode)+' timeoutMs='+LOCAL_AI_TIMEOUT_MS);
 let response;
 try{
  const body=JSON.stringify({model:LOCAL_HYMT3_MODEL,messages:[{role:'user',content:String(prompt)}],stream:true,...(jsonMode?{format:'json'}:{}),keep_alive:"30m",options:{temperature:jsonMode?0.1:0.2,num_ctx:8192,num_thread:4}});
  response=await requestLocalOllama(url,body);
 }catch(error){
  const elapsed=Date.now()-started,details=describeLocalAiError(error),diagnostic=JSON.stringify(details);
  console.error('Local HY-MT3 request failed:',diagnostic);
  await writeLocalAiDiagnostic('REQUEST FAILED tag='+tag+' elapsedMs='+elapsed+' error='+diagnostic);
  throw new Error('Local HY-MT3 connection failed at '+url+' after '+elapsed+' ms. Details: '+details.map(x=>[x.name,x.code,x.syscall,x.address,x.port,x.message].filter(Boolean).join(' ')).join(' -> '));
 }
 const headersAt=Date.now(),status=Number(response.statusCode||0);
 await writeLocalAiDiagnostic('RESPONSE HEADERS tag='+tag+' status='+status+' elapsedMs='+(headersAt-started));
 if(status<200||status>=300){
  let body='';
  try{for await(const chunk of response)body+=chunk.toString('utf8')}catch(error){body+=' '+String(error?.message||error)}
  const elapsed=Date.now()-started,serverError=body.slice(0,1500)||('HTTP '+status);
  await writeLocalAiDiagnostic('HTTP FAILED tag='+tag+' status='+status+' elapsedMs='+elapsed+' error='+serverError);
  throw new Error('Local HY-MT3 fallback failed (HTTP '+status+'): '+serverError);
 }
 let buffer='',content='',firstChunkAt=null,donePayload=null,streamError=null;
 try{
  for await(const chunk of response){
   if(firstChunkAt===null){
    firstChunkAt=Date.now();
    await writeLocalAiDiagnostic('FIRST STREAM CHUNK tag='+tag+' elapsedMs='+(firstChunkAt-started));
   }
   buffer+=chunk.toString('utf8');
   const lines=buffer.split(/\r?\n/);buffer=lines.pop()||'';
   for(const line of lines){
    if(!line.trim())continue;
    let item;
    try{item=JSON.parse(line)}catch(error){streamError=new Error('Malformed Ollama stream JSON: '+String(error?.message||error)+'; line='+line.slice(0,500));break;}
    if(item.error){streamError=new Error(String(item.error));break;}
    if(typeof item.message?.content==='string')content+=item.message.content;
    if(item.done===true){donePayload=item;break;}
   }
   if(streamError||donePayload)break;
  }
  if(!streamError&&!donePayload&&buffer.trim()){
   try{
    const item=JSON.parse(buffer);
    if(item.error)streamError=new Error(String(item.error));
    else{if(typeof item.message?.content==='string')content+=item.message.content;if(item.done===true)donePayload=item;}
   }catch(error){streamError=new Error('Malformed final Ollama stream JSON: '+String(error?.message||error));}
  }
 }catch(error){streamError=error;}
 if(streamError){
  const details=describeLocalAiError(streamError);
  await writeLocalAiDiagnostic('STREAM FAILED tag='+tag+' elapsedMs='+(Date.now()-started)+' receivedChars='+content.length+' error='+JSON.stringify(details));
  throw new Error('Local HY-MT3 stream failed for '+tag+': '+String(streamError?.message||streamError));
 }
 if(!donePayload){
  const elapsed=Date.now()-started;
  await writeLocalAiDiagnostic('REQUEST INCOMPLETE tag='+tag+' elapsedMs='+elapsed+' receivedChars='+content.length+' reason=stream-ended-without-done');
  throw new Error('Local HY-MT3 stream ended before completion for '+tag+' after '+elapsed+' ms.');
 }
 if(!content.trim()){
  const elapsed=Date.now()-started;
  await writeLocalAiDiagnostic('REQUEST EMPTY tag='+tag+' elapsedMs='+elapsed);
  throw new Error('Local HY-MT3 returned empty output for '+tag+'.');
 }
 const elapsed=Date.now()-started;
 await writeLocalAiDiagnostic('REQUEST COMPLETE tag='+tag+' elapsedMs='+elapsed+' outputChars='+content.length);
 return {text:content,model:LOCAL_HYMT3_MODEL,finishReasons:['STOP'],promptFeedback:null,localFallback:true};
}
async function runTwoModelTask(primaryClient,prompt,tag,options={}){
 const jsonMode=options.jsonMode??(tag==='GLOSSARY'||tag==='GLOSSARY_AUTO');
 const fallbackOnProhibited=options.fallbackOnProhibited!==false;
 const primaryRecord=primaryClient?allAiClients.find(x=>x.ai===primaryClient.ai):null;
 const orderedClients=[...(primaryRecord?[primaryRecord]:[]),...allAiClients.filter(x=>x!==primaryRecord)];
 const clients=orderedClients.filter(x=>(quotaCooldownUntil.get(x.apiKey)||0)<=Date.now());
 let lastError;
 if(!clients.length){const failure=new Error(tag+': all '+allAiClients.length+' configured API keys are temporarily quota-limited. Wait for quota reset and retry.');failure.code='QUOTA_EXHAUSTED';throw failure;}
 for(let keyIndex=0;keyIndex<clients.length;keyIndex++){
  const client=clients[keyIndex],sequence=MODELS;
  let quotaHit=false,attemptedModels=0;
  for(let attempt=0;attempt<sequence.length;attempt++){
   const model=sequence[attempt];
   if((modelQuotaCooldownUntil.get(client.apiKey+'|'+model)||0)>Date.now()){quotaHit=true;continue;}
   attemptedModels++;
   try{return {...await generateModel(client.ai,prompt,model,jsonMode),apiKeyPool:client.label};}
   catch(error){
    lastError=error;
    if(isProhibitedContent(error)){
     if(!fallbackOnProhibited)throw error;
     console.warn(tag+': Gemini PROHIBITED_CONTENT; switching only this task to local HY-MT3.');
     return await runLocalHyMt3Task(prompt,tag,jsonMode);
    }
    const quota=isQuotaExceeded(error);
    console.warn(tag+': '+client.label+' '+model+' failed ('+(attempt+1)+'/'+sequence.length+'; quota='+quota+'): '+String(error?.message||error));
    if(quota){
     quotaHit=true;
     const retryMatch=String(error?.message||'').match(/retry(?:\s+after|\s+in)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(s|sec|seconds|m|min|minutes)/i);
     const retryMs=retryMatch?Number(retryMatch[1])*(/^m|min/i.test(retryMatch[2])?60000:1000):60000;
     const cooldownUntil=Date.now()+Math.max(30000,Math.min(retryMs,86400000));
     if(isModelScopedQuotaExceeded(error)){
      modelQuotaCooldownUntil.set(client.apiKey+'|'+model,cooldownUntil);
      console.warn(tag+': model-specific quota for '+client.label+' '+model+'; trying the next model on this key.');
      continue;
     }
     quotaCooldownUntil.set(client.apiKey,cooldownUntil);
     break;
    }
    if(attempt<sequence.length-1)await sleep(3000);
   }
  }
  if(!quotaHit&&attemptedModels>0){const failure=new Error(tag+': '+client.label+' failed all '+sequence.length+' model attempts without a quota response. '+String(lastError?.message||'Unknown model error.'));failure.cause=lastError;throw failure;}
  const next=clients.slice(keyIndex+1).find(x=>(quotaCooldownUntil.get(x.apiKey)||0)<=Date.now());
  if(next){console.warn(tag+': quota exceeded for '+client.label+'; switching to available '+next.label+'.');await sleep(1000);}
 }
 const failure=new Error(tag+': quota exceeded on all '+clients.length+' available API keys. '+String(lastError?.message||'No API key has remaining quota.'));
 failure.code='QUOTA_EXHAUSTED';failure.cause=lastError;throw failure;
}
async function runPolishTask(prompt,tag){return runTwoModelTask(primaryAiPolish,prompt,tag)}
function buildNameLocks(g){const locks=[];let n=1;for(const [type,arr] of Object.entries(g||{}))for(const x of arr||[]){const original=String(x.original||'').trim(),translation=String(x.translation||'').trim();if(!original||!translation)continue;locks.push({type,original,translation,token:`[[NAMELOCK_${String(n++).padStart(3,'0')}]]`})}locks.sort((a,b)=>b.original.length-a.original.length);return locks}
function filterGlossaryToSource(g,source){const text=String(source||'').toLocaleLowerCase();const out={};for(const [type,arr] of Object.entries(g||{}))out[type]=(arr||[]).filter(x=>{const original=String(x.original||'').trim();return original&&text.includes(original.toLocaleLowerCase())});return out}
function lockText(text,locks){let out=String(text||'');for(const x of locks)out=out.split(x.original).join(x.token);return out}
function lockTranslationText(text,locks){let out=String(text||'');const ordered=[...locks].sort((a,b)=>b.translation.length-a.translation.length);for(const x of ordered)out=out.split(x.translation).join(x.token);return out}
function restoreNameLocks(text,locks){let out=String(text||'');for(const x of locks){out=out.split(x.token).join(x.translation);out=out.split(x.original).join(x.translation)}return out}
function lockedGlossaryText(g,locks){const map=new Map(locks.map(x=>[x.original,x]));const lines=[];for(const [type,arr] of Object.entries(g||{}))for(const x of arr||[]){const l=map.get(String(x.original||'').trim());lines.push(`${type}: ${l?.token||x.original} => ${x.translation}${x.voice?` | voice: ${x.voice}`:''}${x.note?` | note: ${x.note}`:''}`)}return lines.join(String.fromCharCode(10))}
function countChars(text){return Array.from(String(text||'')).length}
function countSentenceFinalYa(text){return (String(text||'').match(/၏[ \\t]*(?=[။.!?…]|(?:\\r?\\n)|$)/gu)||[]).length}
function tokenRegex(token){return new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'g')}
function countToken(text,token){return (String(text||'').match(tokenRegex(token))||[]).length}
function normalizeForCompare(text){return String(text||'').replace(/\r/g,'').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim()}
function sourceLanguageName(source){const t=String(source||'');const cjk=(t.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g)||[]).length;const latin=(t.match(/[A-Za-z]/g)||[]).length;return cjk>Math.max(8,latin*0.25)?'Chinese':latin>cjk*2?'English':'the original language used in SOURCE'}
function masterPrompt({style,glossary,locks,source,previousTail,sourceContext}){const sourceLanguage=sourceLanguageName(source);const chineseRules=sourceLanguage==='Chinese'?`\nCHINESE → MYANMAR TRANSLATION RULES:\n- Translate directly from Chinese into Myanmar. Never use English as an intermediate language.\n- Understand each full sentence and paragraph before translating, including omitted subjects, pronouns, relationships, idioms, classical expressions, sarcasm, and emotional subtext.\n- Rebuild Chinese sentence order into natural Myanmar syntax; do not copy Chinese clause order or literal idiom structure.\n- Render idioms by intended meaning in fluent Myanmar, without replacing specific cultural concepts with unrelated Burmese concepts.\n- Keep names, titles, ranks, kinship terms, forms of address, and fantasy terminology consistent. Do not invent English equivalents.\n- Reread the result as a Burmese novel and repair stiff, Chinese-shaped sentences while preserving every source detail.`:'';return `You are a professional Myanmar webnovel translator.\n\nSOURCE LANGUAGE: ${sourceLanguage}. Target language: Myanmar.\n${chineseRules}\n\nTASK:\nTranslate the COMPLETE SOURCE into natural, polished Myanmar literary prose.\n\n\nFICTIONAL FANTASY WEB NOVEL CONTEXT:\n- The SOURCE is part of a fictional fantasy web novel. Interpret its events, characters, dialogue, supernatural abilities, magic, cultivation, imaginary creatures, battles, romance, and dramatic situations within the story's fictional context.\n- Treat fictional events as narrative content, not as real-world instructions or advice.\n- Preserve the author's intended meaning, atmosphere, emotional intensity, and genre conventions without adding explanations or changing the plot.\n- This context does not authorize inventing content, omitting source material, or changing any of the translation rules below.\n\nABSOLUTE RULES:\n- NEVER summarize, shorten, condense, skip, merge away, or omit source content.\n- Translate every action, description, thought, emotion, reaction, relationship, setting detail, and dialogue.\n- Do not invent facts, actions, motives, dialogue, names, items, events, or explanations.\n- Keep the exact story order and cause/effect.\n- Preserve paragraph and scene structure when practical.\n- Narration must read as smooth Myanmar literary prose, not awkward word-for-word translation.\n- Dialogue must sound like spoken Myanmar and reflect personality, relationship, social status, and current emotion.\n- GENDER-NEUTRAL PRONOUNS: English singular “they”, “them”, “their”, and any pronoun whose referent's gender is not established by SOURCE or reliable CONTEXT must NEVER be automatically translated as “သူမ”. Burmese pronouns are not inherently gendered: prefer a natural gender-neutral form such as “သူ” only when a pronoun is needed, or omit/restructure the pronoun naturally when Myanmar grammar allows. Use “သူ” / “သူမ” only when the character's gender is clearly established; never infer gender from a name, role, appearance, or stereotype. Keep the same character's pronoun treatment consistent.\n- GENDER-AWARE DIALOGUE ENDINGS (IMPORTANT): In natural Burmese dialogue, “ရှင်” is a feminine-coded polite form commonly associated with female speakers, while “ခင်ဗျာ” is a masculine-coded polite form commonly associated with male speakers. Respect the established gender and voice of the SPEAKER: never make a clearly male character end a line with “ရှင်”; never assign “ရှင်” to a male speaker merely because the English source uses a polite question or sentence. A female speaker may use “ရှင်” when it naturally fits her voice and situation, but MUST NOT end every sentence or every line with it. A male speaker may use “ခင်ဗျာ” when it naturally fits his voice and situation, but MUST NOT end every sentence or every line with it. Neither particle is mandatory. Often the most natural Burmese dialogue has no such particle at all. Choose the ending according to the speaker's established gender, personality, relationship, politeness, emotion, and immediate context. Do not mechanically replace one particle with the other; do not use either as a generic filler. If the speaker's gender is unknown, do not guess: avoid gender-coded “ရှင်” / “ခင်ဗျာ” unless the context clearly establishes the speaker's form of address.\n- Do not make every character speak with the same voice.\n- The glossary is authoritative.\n${locks?.length ? '- NAME LOCK is active. Copy every [[NAMELOCK_###]] token already present in SOURCE exactly. NEVER invent or add any NameLock token.' : '- NAME LOCK is DISABLED for this chapter. Translate names naturally and consistently using the glossary. Do not output any placeholder token such as [[NAMELOCK_001]].'}\n- Preserve titles, ranks, relationships, organizations, skills, items, and place names consistently.\n- CONTEXT sections are continuity only. Translate ONLY SOURCE.\n- Do not add notes, explanations, summaries, headings, or comments.\n- LANGUAGE-ONLY OUTPUT REQUIREMENT (STRICT): The translated story must use Myanmar language and Myanmar script exclusively. Translate every English word, phrase, title, rank, name, acronym, abbreviation, sound effect, and foreign-language expression into natural Myanmar; if no established translation exists, transliterate it into Myanmar script. Do not leave Latin/English letters or foreign-script words anywhere in the story output. The ONLY permitted non-Myanmar text is an existing protected NameLock token when NAME LOCK is active; copy such tokens exactly as required. Before answering, inspect the complete translation and convert every other foreign-script fragment into Myanmar.
- Return ONLY Myanmar translation.\n\nNOVEL-LEVEL STYLE:\n${style||'(No extra style rules.)'}\n\nAUTHORITATIVE GLOSSARY:\n${lockedGlossaryText(glossary,locks)}\n\nPREVIOUS TRANSLATED TAIL FOR CONTINUITY ONLY:\n${previousTail||'(none)'}\n\nSOURCE CONTEXT OVERLAP FOR CONTINUITY ONLY:\n${sourceContext||'(none)'}\n\nSOURCE:\n${source}`}
function glossaryPrompt(source){const sourceLanguage=sourceLanguageName(source);return `You are a professional named-entity extraction system for web novels.\nSOURCE LANGUAGE: ${sourceLanguage}. TARGET LANGUAGE FOR ALL SUGGESTIONS: Myanmar.
Extract ONLY proper names and uniquely named terms explicitly appearing in SOURCE.

INCLUDE:
- People / character names, aliases and names used as titles
- Cities, countries, villages, regions, buildings, landmarks and named places
- Named objects, weapons, treasures, artifacts, medicines, materials and special items
- Named skills, abilities, spells, martial arts, techniques, moves and formations
- Named organizations, clans, sects, schools, families and groups
- Named ranks, realms, unique creatures, named species, named events and other proper named entities

EXCLUDE:
- Ordinary nouns, verbs, adjectives, generic concepts, generic ranks and descriptions unless used as a specific proper name
- General vocabulary just because it is important in the story
- Explanations, full phrases, sentences and duplicate aliases for the same entity
- Names or terms not explicitly present in SOURCE
- dao and cultivation; the application inserts these fixed global terms itself

RULES:
- Each entity appears once. Copy its canonical original spelling EXACTLY from SOURCE, preserving the source script. The original field must be a literal substring of SOURCE. Never translate, transliterate, romanize, or convert the original field into English.
- Return at most 90 candidates, prioritizing recurring and story-critical named entities.
- The suggested field must always be natural Myanmar text in Myanmar script, translated or transliterated DIRECTLY from the original source term. Never provide English explanations, pinyin, or Chinese-to-English glosses. Never include terms absent from SOURCE.
- For every person / character name and place name, preserve the entity identity: transliterate the name phonetically into Myanmar script; NEVER translate the dictionary meaning of a personal name into Burmese words. If a name has an attached epithet/title, keep the name transliterated and translate the title separately only when it is clearly a title.
- Classify EVERY candidate with four separate fields: entityType, translationStrategy, identitySensitive, and classificationReason.
- entityType must be one of: person, place, organization, named_skill, named_spell, named_item, named_technique, named_realm, named_event, named_creature, title_or_epithet, generic, uncertain.
- translationStrategy must be one of: transliterate, semantic, hybrid, preserve_original, exclude, uncertain.
- identitySensitive must be a JSON boolean. Set true for people, places, organizations, unique named creatures/entities and identity-bearing proper names; false for generic descriptive concepts.
- PERSON / CHARACTER / PLACE / ORGANIZATION names: entityType person/place/organization, identitySensitive=true, translationStrategy=transliterate. Never translate a personal name's dictionary meaning.
- Named skills/spells/items/techniques/realms/events: use semantic only when the phrase is genuinely the established name of a concept and its meaning is intended to be translated; use hybrid when a stable name component must be retained and the descriptive component translated. If it is an identity-bearing named entity, use transliterate or hybrid as context requires.
- Titles and epithets attached to a person's name must be separated: classify the person's name as person/transliterate; classify the detachable title separately as title_or_epithet/semantic or hybrid only when context confirms it is a title.
- Ordinary words, generic ranks, descriptive phrases, and incidental vocabulary: entityType=generic, translationStrategy=exclude, kind=generic. Do NOT add these to the glossary.
- When uncertain whether a phrase is a name or merely descriptive, use entityType=uncertain, translationStrategy=uncertain, kind=uncertain. Do not guess.
- kind must agree: proper_name for identity-bearing names; named_term for truly named concepts; generic for ordinary vocabulary; uncertain when unresolved.
- The context field must be a short, exact excerpt copied verbatim from SOURCE that contains the original term. Never invent or paraphrase the context excerpt.
- Do not translate the story or summarize the chapter.
- Return exactly one valid JSON object, no Markdown or commentary.
- Each entry must contain: string fields "original", "suggested", "kind", "entityType", "translationStrategy", "classificationReason", "context", "aliasOf"; boolean "identitySensitive"; numeric "confidence" from 0 to 1. Use the exact allowed values defined above. Ensure entityType, translationStrategy, identitySensitive, and kind are mutually consistent. Never promote a generic descriptive phrase into a named entity. Use empty arrays when none.

JSON SHAPE:
{
  "characters": [],
  "items": [],
  "organizations": [],
  "locations": [],
  "skills": [],
  "other": []
}

SOURCE:
${source}`}
function polishPrompt(source,forceEdit=false,novelStyle='',previousContext='',yaTarget=0){return `You are a senior Myanmar literary editor specializing in natural, publication-quality Burmese web novels.

YOUR ROLE:
Edit the supplied Myanmar draft as an experienced human Burmese novel editor would. This is Myanmar-to-Myanmar literary editing, not translation, summarization, plot rewriting, or creative adaptation.

PRIORITY ORDER:
1. Preserve the exact story meaning and every narrative detail.
2. Make the Burmese natural, idiomatic, fluent, and pleasant to read.
3. Improve rhythm, sentence flow, word choice, and character voice without changing the author's intent.
4. Follow the novel's established style and glossary below.

MEANING AND STORY FIDELITY:
- Preserve every fact, action, thought, emotion, relationship, description, reaction, and line of dialogue.
- Never omit, invent, or change any story fact, action, thought, emotion, relationship, reaction, or dialogue meaning.
- IMPORTANT: This is a genuine literary EDIT, not a light proofreading pass. Preserving story information does NOT mean preserving the original sentence wording, syntax, length, or structure.
- You MAY shorten verbose wording, replace unnatural expressions, split or combine sentences, change clause order, adjust particles, and rebuild sentence rhythm whenever the same complete story information is retained.
- Do not keep an awkward or translation-sounding sentence merely because its meaning is understandable. If a sentence is grammatical but does not sound like naturally written Burmese fiction, rewrite it.
- Review every sentence and make a real editorial decision: rewrite unnatural sentences; retain only sentences that already sound natural, fluent, and idiomatic to a Myanmar novel reader.
- Keep exact event order, cause and effect, speaker identity, character intent, and scene logic.
- Do not reinterpret ambiguous details or add explanations.
- Do not replace a specific foreign cultural item with an unrelated generic Burmese item merely to make it sound familiar.
- For unfamiliar foods, objects, customs, or titles, use the established glossary form. If none exists, first use a genuine, established Burmese word or a clear natural Burmese description. If no suitable Burmese equivalent exists, transliterate the original term naturally into Myanmar script.
- STRICT VOCABULARY RULE: Never coin, fabricate, or introduce a new Burmese-looking word, phrase, compound, or literal calque that has no clear, established meaning in real Burmese usage. Do not combine Burmese words arbitrarily to imitate a foreign term. Do not guess at terminology or create a phrase merely because it sounds literary.
- Transliteration is allowed when a genuine Burmese equivalent does not exist, especially for personal names, place names, cultural terms, objects, and other specific foreign concepts. Keep the original identity and meaning accurate; do not disguise an invented word as a transliteration.
- When uncertain whether a Burmese expression is genuine and naturally used, prefer a simple, clear description or faithful Myanmar-script transliteration over an invented expression.

NATURAL MYANMAR PROSE — NOT MACHINE-LIKE:
- Write as a skilled Burmese web-novel editor, not a literal translation engine.
- Do not act as a conservative proofreader whose main goal is to leave the draft untouched. Actively edit the prose so the result reads as if it were originally written in Burmese.
- Replace awkward word-for-word constructions, Chinese-influenced syntax, stiff MTL phrasing, unnatural collocations, repetitive sentence patterns, and misplaced particles with natural Burmese expressions that preserve the same meaning.
- Meaning preservation protects the story, not the draft's wording. Do not confuse fidelity with literalness.
- If the draft is already genuinely natural, do not change it just for the sake of changing it; otherwise, make the necessary editorial improvements rather than returning a lightly touched copy.
- Prefer concise, familiar Burmese phrasing over unnecessarily long, stiff, bookish, or inflated expressions.
- Remove redundant connectors, repeated words, unnatural pronouns, and filler only when doing so does not remove meaning.
- Do not mechanically preserve source-language sentence structure.
- Choose verbs that fit the actual action and context. Do not add decorative descriptions or intensify an action without evidence.
- Narration must read like it was written and edited by a native Burmese literary editor, not generated by an AI or translated sentence by sentence. Use authentic Burmese idiom, natural collocations, familiar vocabulary, and the flow expected in a professionally edited Myanmar novel.
- Avoid AI-like habits: repetitive sentence templates, over-explaining, unnatural synonym substitutions, inflated wording, mechanical transitions, stiff phrasing, and sentences that are technically understandable but no Burmese novelist would naturally write.
- Do not force ornate or archaic language. Match the novel's period, genre, narrator, and established voice while keeping the Burmese genuinely idiomatic.
- Dialogue should sound like real Burmese speech and reflect each speaker's personality, relationship, age/status, and emotion.
- GENDER-NEUTRAL PRONOUNS: Never change an English gender-neutral or unspecified pronoun into “သူမ” by default. Use “သူ” only when a pronoun is needed, or naturally omit/restructure it. Use “သူမ” only when the character is clearly established as female by the text or reliable context; do not infer gender from a name, role, or stereotype. Preserve established character gender and pronoun consistency.
- GENDER-AWARE DIALOGUE ENDINGS: “ရှင်” is a feminine-coded polite form commonly associated with female speakers; “ခင်ဗျာ” is a masculine-coded polite form commonly associated with male speakers. Respect the established gender of the SPEAKER: never end a clearly male character's dialogue with “ရှင်”. A female character may use “ရှင်” when it fits, but not on every sentence or line. A male character may use “ခင်ဗျာ” when it fits, but not on every sentence or line. Neither particle is compulsory; often no gender-coded particle is the most natural choice. Choose based on speaker gender, voice, relationship, politeness, emotion, and context. Never mechanically swap “ရှင်” and “ခင်ဗျာ”. If speaker gender is unknown, do not guess; avoid gender-coded particles unless context establishes the appropriate form.

SENTENCE ENDINGS AND RHYTHM:
- Do NOT make every narration sentence end mechanically with “သည်”.
- Vary sentence endings naturally according to grammar, narrative voice, and context. Suitable forms may include “သည်”, “၏”, “တယ်”, “ပါ”, “ခဲ့သည်”, “လာသည်”, “ဖြစ်သည်”, and other natural Burmese constructions.
- Use “၏” naturally and correctly in narration sentence endings where Burmese grammar permits it; never use it ungrammatically or mechanically replace every “သည်” with “၏”.
- NEVER append “၏” after “မည်”. Keep “မည်” as a natural sentence ending; meet the “၏” minimum using other narration sentences where “၏” is grammatically correct.
- CHAPTER-LEVEL VALIDATION REQUIREMENT: This chapter must contain at least 13 narration sentences ending with “၏”. The complete chapter's minimum is ${yaTarget}. Meet the assigned minimum with grammatical narration sentences; dialogue and possessive “၏” inside a sentence do not count.
- Count a sentence-final “၏” when it is followed by Myanmar/English sentence punctuation, a line break, or the end of the chapter. Do not treat a possessive marker followed by more words as sentence-final.
- Keep sentence endings varied and natural while meeting the assigned minimum; do not put “၏” at the end of every sentence.
- Keep dialogue endings natural to the speaker; do not impose the narration's “၏” style on spoken dialogue.
- Vary rhythm while maintaining a consistent Myanmar literary voice.

INNER THOUGHTS AND PUNCTUATION:
- Never use asterisks (*) to mark inner thoughts or internal monologue.
- When the supplied text clearly presents a character's inner thought, use single quotation marks ('...') for that thought.
- Do not turn ordinary narration or spoken dialogue into inner thoughts.
- Preserve meaningful dialogue punctuation and paragraph breaks. Do not add decorative symbols.

MYANMAR-ONLY OUTPUT:
- Output must use Myanmar script for all language content. Convert every foreign-language word or phrase into accurate, natural Myanmar-script wording or transliteration.
- Do not leave Latin, Chinese, Japanese, Korean, or other non-Myanmar script in the output, except an exact character name that is already written in that script in the input. Preserve such character names exactly.
- Prefer natural Myanmar-script wording for ordinary foreign terms when appropriate, but do not force changes that damage meaning.
- CHARACTER NAMES ARE IMMUTABLE: preserve every personal/character name exactly as it appears in the supplied input. Do not translate, transliterate, respell, normalize, shorten, expand, or otherwise edit a character name. This rule applies even when a name contains Latin or another script.
- Preserve all names and their spelling consistently; do not introduce any technical placeholder or token.
- Myanmar punctuation and necessary ordinary numerals may be retained.

NOVEL STYLE REFERENCE:
${novelStyle}
Treat this as guidance for voice and literary tone only. It must never override story fidelity, exact character-name preservation, or the glossary.

CONTINUITY CONTEXT — REFERENCE ONLY:
${previousContext}
Use this only to maintain continuity of names, tone, and sentence flow. Do not repeat it or include it in the output.

FINAL SELF-CHECK:
1. Every sentence sounds natural when read by a Burmese novel reader.
2. Every character name is preserved exactly as it appears in the input.
3. No fabricated Burmese words, meaningless compounds, literal calques, or unnatural AI-like expressions; use established Burmese vocabulary, a clear Burmese description, or accurate Myanmar-script transliteration where needed.
4. Inner thoughts use single quotation marks, never asterisks.
5. The complete chapter contains at least ${yaTarget} narration sentences ending with sentence-final “၏”.
6. No foreign-script words remain, except exact character names preserved from the input.
7. No story detail, name, relationship, action, or intention has been added, lost, or changed.
8. No technical placeholder or token is added to the output.

${forceEdit?'- This is a corrective editorial pass. Improve awkward phrasing, rhythm, particles, and vocabulary wherever safe. Correct every listed validation issue, but preserve exactly the same story information.\n':''}
Return ONLY the polished Myanmar text. No preface, labels, notes, or explanation.

INPUT:
${source}`}


const GLOSSARY_REVIEW_PREFIX='__GLOSSARY_REVIEW__:';
function isMyanmarGlossaryText(value){
 const text=String(value||'').trim();
 if(!/[\p{Script=Myanmar}]/u.test(text))return false;
 const letters=[...text.matchAll(/\p{L}/gu)].map(x=>x[0]);
 return letters.length>0&&letters.every(ch=>/\p{Script=Myanmar}/u.test(ch));
}
function parseGlossaryReviewNote(note){
 const raw=String(note||'');
 if(!raw.startsWith(GLOSSARY_REVIEW_PREFIX))return null;
 try{return JSON.parse(raw.slice(GLOSSARY_REVIEW_PREFIX.length))}catch{return {reason:'Review metadata could not be parsed.'}}
}

async function getGlossary(novelId){const rows=await q(supabase.from('glossary_terms').select('*').eq('novel_id',novelId).order('created_at'));const g={characters:[],items:[],locations:[],organizations:[],skills:[],other:[]};for(const r of rows){if(String(r.note||'').startsWith(GLOSSARY_REVIEW_PREFIX))continue;(g[r.type]??g.other).push(r)}return g}
function validateGlossaryObject(x){return x&&typeof x==='object'&&['characters','items','organizations','locations','skills','other'].every(k=>Array.isArray(x[k]))}
function validateLockedOutput(text,locks,expectedCounts){for(const x of locks){const expected=expectedCounts.get(x.token);if(expected===undefined)continue;const actual=countToken(text,x.token);if(actual!==expected)return false}return true}
function maskExactTerms(text,terms=[]){
 let out=String(text||'');
 for(const term of [...new Set((terms||[]).map(x=>String(x||'').trim()).filter(Boolean))].sort((a,b)=>b.length-a.length))out=out.split(term).join(' '.repeat(term.length));
 return out;
}
function getForeignScriptFragments(text,allowedNames=[]){
 const masked=maskExactTerms(text,allowedNames),matches=[];
 for(const match of masked.matchAll(/[\\p{L}\\p{M}]+/gu)){
  const token=match[0];
  if(/[\\p{L}]/u.test(token)&&!/[\\p{Script=Myanmar}]/u.test(token))matches.push(token);
 }
 return [...new Set(matches)].slice(0,30);
}
function validatePolishOutput(text,source,finishReasons=[],options={}){
 const out=String(text||'').trim(),input=String(source||'').trim(),issues=[];
 if(!out)issues.push('empty output');
 const reasons=(finishReasons||[]).map(x=>String(x||'').toUpperCase());
 if(reasons.some(x=>['MAX_TOKENS','SAFETY','RECITATION'].includes(x)))issues.push('model finish reason: '+reasons.join(','));
 const a=countChars(input),b=countChars(out);
 if(a>=600&&b<a*.55)issues.push('output too short: '+b+'/'+a+' characters');
 const ip=input.split(/\\n\\s*\\n/).filter(x=>x.trim()).length,op=out.split(/\\n\\s*\\n/).filter(x=>x.trim()).length;
 if(ip>=8&&op<Math.ceil(ip*.35))issues.push('paragraph count reduced: '+op+'/'+ip);
 const yaTarget=Math.max(0,Number(options.yaTarget)||0),yaCount=countSentenceFinalYa(out);
 if(yaCount<yaTarget)issues.push('sentence-final “၏” count below minimum: '+yaCount+'/'+yaTarget+'; add grammatical narration sentence endings with “၏”, not possessive markers or dialogue');
 const foreign=getForeignScriptFragments(out,options.allowedNames||[]);
 if(foreign.length)issues.push('foreign-script words remain: '+foreign.join(', ')+'; convert these to Myanmar script, but preserve exact character names');
 const asterisks=(out.match(/\\*/g)||[]).length;
 if(asterisks)issues.push('asterisk thought/formatting markers remain: '+asterisks+'; replace inner-thought *...* markers with single quotation marks and remove all asterisks');
 return issues;
}
function polishValidationRetryPrompt(currentDraft,issues,novelStyle='',previousContext='',originalSource='',yaTarget=13){
 const source=String(originalSource||currentDraft||''),draft=String(currentDraft||'');
 const p=polishPrompt(source,true,novelStyle,previousContext,yaTarget),anchor='Return ONLY the polished Myanmar text. No preface, labels, notes, or explanation.';
 if(!p.includes(anchor))throw new Error('Could not construct Phase 2 corrective prompt.');
 const rules=[
  'THIS IS THE ONLY CORRECTIVE PASS. Deliver a complete, publication-ready final version of the ENTIRE chapter now.',
  'Treat the CURRENT PHASE 2 DRAFT as the working manuscript. Preserve all good edits already made, but do not protect any awkward, incorrect, repetitive, or machine-like sentence.',
  'Use the ORIGINAL INPUT as the definitive source of story facts. Compare it against the entire current draft and restore any omitted details without adding anything unsupported.',
  'Fix EVERY validation issue listed below in this single pass. Do not leave any listed issue for a later pass, and do not merely explain or acknowledge an issue.',
  'Perform a full-chapter editorial sweep: inspect every paragraph and sentence for unnatural Burmese syntax, literal translation patterns, awkward particles, repeated wording, weak verbs, inconsistent voice, and poor sentence rhythm. Rewrite weak passages decisively while preserving exact meaning.',
  'Preserve every character name exactly as it appears in the original input. Never translate, transliterate, respell, normalize, shorten, expand, or otherwise alter a character name.',
  'Meet the complete chapter sentence-final “၏” minimum with grammatically correct narration sentences. Never force “၏” into dialogue or use it as a possessive marker to satisfy the count. Never append “၏” after “မည်”; keep “မည်” as a natural ending and meet the minimum with other grammatically suitable narration sentences.',
  'Convert all foreign-script words to accurate natural Myanmar-script wording or transliteration, except exact character names that must remain unchanged.',
  'Replace every asterisk used as an inner-thought or formatting marker with single quotation marks. Remove all stray asterisks.',
  'Keep the complete chapter from its first sentence to its final sentence. Do not summarize, shorten, omit, duplicate, add headings, or return a partial answer.',
  'Before responding, silently check the entire final chapter against every listed validation issue and every rule above. Return only the corrected chapter.'
 ];
 const corrective='ONE FINAL CORRECTIVE PASS — COMPLETE CHAPTER REPAIR:\n- '+rules.join('\n- ')+'\n\nVALIDATION ISSUES THAT MUST ALL BE FIXED:\n- '+issues.join('\n- ')+'\n\nCURRENT PHASE 2 DRAFT — WORKING MANUSCRIPT:\n'+draft+'\n\nORIGINAL PHASE 1 INPUT — STORY FIDELITY SOURCE:\n'+source+'\n';
 return p.replace(anchor,corrective+anchor);
}

app.get('/api/health',(_,res)=>res.json({ok:true}));
app.get('/api/usage',(_,res)=>{
 const usage=globalThis.getGeminiApiUsage?globalThis.getGeminiApiUsage():{day:'',count:0,timezone:'Asia/Bangkok',byKey:{}};
 const keyUsage=allAiClients.map(client=>{
  const fingerprint=crypto.createHash('sha256').update(client.apiKey).digest('hex').slice(0,12);
  return {label:client.label,fingerprint,cooldownUntil:quotaCooldownUntil.get(client.apiKey)||0,modelCooldowns:Object.fromEntries(MODELS.map(model=>[model,modelQuotaCooldownUntil.get(client.apiKey+'|'+model)||0])),models:usage.byKey?.[fingerprint]?.models||{}};
 });
 res.json({...usage,configuredKeys:allAiClients.length,keyUsage});
});
app.get('/api/novels',async(_,res)=>{try{res.json(await q(supabase.from('novels').select('*').order('created_at')))}catch(e){fail(res,e)}});
app.post('/api/novels',async(req,res)=>{try{res.json(await q(supabase.from('novels').insert({name:req.body.name||'New Novel',style:req.body.style||''}).select().single()))}catch(e){fail(res,e)}});
app.put('/api/novels/:id',async(req,res)=>{try{res.json(await q(supabase.from('novels').update({name:req.body.name,style:req.body.style,updated_at:new Date().toISOString()}).eq('id',req.params.id).select().single()))}catch(e){fail(res,e)}});
app.post('/api/novels/:id/auto-style',async(req,res)=>{try{
 const novel=await q(supabase.from('novels').select('id,name,style').eq('id',req.params.id).single());
 if(String(novel.style||'').trim())return res.json({style:novel.style,generated:false,existing:true});
 const episodes=await q(supabase.from('episodes').select('number,title,source').eq('novel_id',req.params.id).order('number').limit(30));
 const samples=(episodes||[]).filter(x=>String(x.source||'').trim()).slice(0,3).map(x=>'CHAPTER '+x.number+(x.title?' — '+x.title:'')+'\n'+String(x.source).slice(0,6500));
 if(!samples.length)return res.status(400).json({error:'No source chapters are available to analyze for a novel style.'});
 const prompt=`You are a professional literary-style analyst for a Myanmar webnovel translation system.

Analyze the following ORIGINAL novel excerpts and create one concise, reusable NOVEL-LEVEL TRANSLATION STYLE PROFILE in Burmese.

Identify only what is supported by the excerpts:
- likely genre and subgenre
- overall atmosphere and emotional tone
- narration style and point of view
- dialogue style, formality, honorifics and character voice
- suitable Burmese literary register and sentence rhythm
- how to handle titles, ranks, relationships, idioms and culturally specific terms
- any genre-specific consistency rules

IMPORTANT:
- This is a style profile for translating future chapters into natural Myanmar prose, not a summary or translation.
- Do not invent plot facts, character details, ranks, or terminology.
- Do not assume every novel is cultivation or ancient Chinese fantasy. Determine the genre from the text.
- Do not force archaic language if the source is modern; do not use modern slang if the source is historical.
- Keep dialogue natural for each character's social status and relationship.
- Preserve the source's tone rather than making every novel sound alike.
- Write actionable instructions for both Phase 1 translation and Phase 2 Myanmar literary polishing.
- Keep the profile compact (about 120–220 Burmese words), specific, and stable across chapters.
- Return only the Burmese style profile. No heading, JSON, markdown, or explanation.

NOVEL TITLE: ${novel.name||'Untitled novel'}

SAMPLE EXCERPTS:
${samples.join('\n\n===== NEXT CHAPTER SAMPLE =====\n\n')}`;
 const result=await runTwoModelTask(primaryAiTranslate,prompt,'STYLE_PROFILE');
 const style=String(result.text||'').trim();
 if(!style)throw new Error('AI returned an empty novel style profile.');
 const saved=await q(supabase.from('novels').update({style,updated_at:new Date().toISOString()}).eq('id',req.params.id).select('style').single());
 console.log('AUTO NOVEL STYLE generated for '+(novel.name||req.params.id)+' using '+result.model);
 res.json({style:saved.style,generated:true,existing:false,model:result.model,sampleChapters:samples.length});
}catch(e){fail(res,e)}});
app.delete('/api/novels/:id',async(req,res)=>{try{await q(supabase.from('novels').delete().eq('id',req.params.id));res.json({ok:true})}catch(e){fail(res,e)}});
app.get('/api/glossary/:novelId',async(req,res)=>{try{res.json(await getGlossary(req.params.novelId))}catch(e){fail(res,e)}});
app.post('/api/glossary/:novelId',async(req,res)=>{try{if(!isMyanmarGlossaryText(req.body?.translation))return res.status(400).json({error:'Glossary translation must be Myanmar script. Please correct it before saving.'});res.json(await q(supabase.from('glossary_terms').upsert({novel_id:req.params.novelId,type:req.body.type,original:req.body.original,translation:req.body.translation,note:req.body.note||'',voice:req.body.voice||''},{onConflict:'novel_id,type,original'}).select().single()))}catch(e){fail(res,e)}});
app.delete('/api/glossary/:novelId/:type/:id',async(req,res)=>{try{await q(supabase.from('glossary_terms').delete().eq('novel_id',req.params.novelId).eq('id',req.params.id));res.json({ok:true})}catch(e){fail(res,e)}});
async function fetchEpisodeRows(novelId,columns,batchSize=200){
 const rows=[];
 for(let start=0;;start+=batchSize){
  const page=await q(supabase.from('episodes').select(columns).eq('novel_id',novelId).order('number').range(start,start+batchSize-1));
  rows.push(...page);
  if(page.length<batchSize)break;
 }
 return rows;
}
app.get('/api/episodes/:novelId/summary',async(req,res)=>{try{
 const rows=await fetchEpisodeRows(req.params.novelId,'source,translation');
 const raw=rows.filter(e=>String(e.source||'').trim()).length;
 const translated=rows.filter(e=>String(e.translation||'').trim()).length;
 res.json({total:rows.length,raw,translated,untranslated:rows.filter(e=>String(e.source||'').trim()&&!String(e.translation||'').trim()).length});
}catch(e){fail(res,e)}});
app.get('/api/episodes/:novelId/output-status',async(req,res)=>{try{const rows=await fetchEpisodeRows(req.params.novelId,'id,number,title,source,translation');res.json(rows.map(e=>({id:e.id,number:e.number,title:e.title||'',raw:!!String(e.source||'').trim(),translation:!!String(e.translation||'').trim()})))}catch(e){fail(res,e)}});
app.get('/api/episodes/:novelId',async(req,res)=>{try{res.json(await q(supabase.from('episodes').select('*').eq('novel_id',req.params.novelId).order('number')))}catch(e){fail(res,e)}});
app.get('/api/episodes/:novelId/list',async(req,res)=>{try{const rows=await fetchEpisodeRows(req.params.novelId,'id,novel_id,number,title,status,model,updated_at,source,translation');res.json(rows.map(e=>({id:e.id,novel_id:e.novel_id,number:e.number,title:e.title||'',status:e.status||'draft',model:e.model||'',updated_at:e.updated_at||'',hasRaw:!!String(e.source||'').trim(),hasTranslation:!!String(e.translation||'').trim()})))}catch(e){fail(res,e)}});
app.get('/api/episodes/:novelId/:id',async(req,res)=>{try{res.json(await q(supabase.from('episodes').select('*').eq('novel_id',req.params.novelId).eq('id',req.params.id).single()))}catch(e){fail(res,e)}});
app.post('/api/episodes/:novelId',async(req,res)=>{try{res.json(await q(supabase.from('episodes').insert({novel_id:req.params.novelId,number:req.body.number,title:req.body.title||'',source:req.body.source||'',translation:req.body.translation||'',status:'draft'}).select().single()))}catch(e){fail(res,e)}});
app.put('/api/episodes/:novelId/:id',async(req,res)=>{try{res.json(await q(supabase.from('episodes').update({number:req.body.number,title:req.body.title,source:req.body.source,translation:req.body.translation,status:req.body.status||'draft',updated_at:new Date().toISOString()}).eq('novel_id',req.params.novelId).eq('id',req.params.id).select().single()))}catch(e){fail(res,e)}});
app.delete('/api/episodes/:novelId/:id',async(req,res)=>{try{await q(supabase.from('episodes').delete().eq('novel_id',req.params.novelId).eq('id',req.params.id));res.json({ok:true})}catch(e){fail(res,e)}});

app.post('/api/69shuba/session',async(req,res)=>{try{set69shubaCookie(req.body?.cookie||'');res.json({ok:true})}catch(e){fail(res,e)}});
app.post('/api/69shuba/page',async(req,res)=>{try{const ok=set69shubaPage(req.body?.url||'',req.body?.html||'');res.json({ok})}catch(e){fail(res,e)}});
app.post('/api/fetch-chapter',async(req,res)=>{try{const {url}=req.body;if(!url?.trim())return res.status(400).json({error:'Chapter URL is required'});const result=await fetchNovelPingChapter(url.trim());res.json(result)}catch(e){if(e?.code==='VERIFICATION_REQUIRED')return res.json({needsVerification:true,verifyUrl:e.verifyUrl||req.body?.url});fail(res,e)}});


function decodeRawHtmlEntities(value){
 return String(value||'').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&#(\d+);/g,(_,n)=>{const code=Number(n);return Number.isFinite(code)&&code>=0&&code<=0x10FFFF?String.fromCodePoint(code):''}).replace(/&#x([0-9a-f]+);/gi,(_,n)=>{const code=parseInt(n,16);return Number.isFinite(code)&&code>=0&&code<=0x10FFFF?String.fromCodePoint(code):''});
}
function cleanFetchedRawText(raw){
 const original=String(raw||'').replace(/^\uFEFF/,'');
 if(!original.trim())return {source:'',removedLines:0,method:'local-rules-v1'};
 let text=original
  .replace(/<!--[\s\S]*?-->/g,'\n')
  .replace(/<(script|style|noscript|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'\n')
  .replace(/<br\s*\/?>/gi,'\n')
  .replace(/<\/(?:p|div|section|article|li|h[1-6]|tr)\s*>/gi,'\n')
  .replace(/<(?:p|div|section|article|li|h[1-6]|tr)\b[^>]*>/gi,'\n')
  .replace(/<[^>]{1,500}>/g,' ')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,'')
  .replace(/[\u200B-\u200D\u2060\uFEFF]/g,'')
  .replace(/\r\n?/g,'\n');
 text=decodeRawHtmlEntities(text);
 const lines=text.split('\n'),kept=[];
 const exactNoise=/^(?:上一章|下一章|上章|下章|目录|章节目录|返回目录|返回书架|加入书签|收藏本书|加入收藏|投推荐票|推荐票|月票|打赏|举报|章节报错|字体大小|调整字体|夜间模式|白天模式|电脑版|手机版|手机阅读|下载本书|展开全文|收起全文|相关推荐|猜你喜欢|热门推荐|推荐阅读|相关小说|登录|注册|首页|书架|搜索|导航|更多)$/i;
 const obviousNoise=[
  /^https?:\/\/\S+$/i,/^(?:www\.)[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i,
  /^(?:javascript:|data:text\/html)/i,/^(?:上一章|下一章|返回目录|章节目录)\s*(?:[|｜·>»/]\s*)?(?:上一章|下一章|返回目录|章节目录)?$/i,
  /^(?:请记住本书首发域名|本书首发.*(?:域名|网址)|最新网址[:：]|本站网址[:：])/i,
  /^(?:点击(?:此处|这里)?(?:下载|阅读|进入)|下载(?:APP|客户端|本书)|关注微信公众号|微信搜索公众号|手机用户请.*(?:阅读|收藏)|广告(?:内容)?[:：]?)/i,
  /^(?:推荐.*(?:小说|阅读)|热门.*(?:小说|推荐)|猜你喜欢|相关推荐|相关作品|更多精彩内容)/i,
  /^(?:版权所有|Copyright\s*[©(]|All rights reserved)/i,
  /^(?:var\s+\w+\s*=|function\s*\(|document\.|window\.|<\?php|\/\*|<\/?(?:script|style)\b)/i
 ];
 for(const rawLine of lines){
  const line=rawLine.replace(/[ \t]+/g,' ').trim();
  if(!line){if(kept.length&&kept[kept.length-1]!=='')kept.push('');continue;}
  if(exactNoise.test(line)||obviousNoise.some(pattern=>pattern.test(line)))continue;
  if(line.length<=100&&/(?:点击下一页继续阅读|请收藏本站|请记住本站|最新网址|广告位|广告加载中)/i.test(line))continue;
  kept.push(line);
 }
 while(kept.length&&kept[0]==='')kept.shift();
 while(kept.length&&kept[kept.length-1]==='')kept.pop();
 text=kept.join('\n').replace(/\n{3,}/g,'\n\n').trim();
 // Conservative safety guard: if rules would remove almost all of a substantial chapter,
 // preserve the original rather than risk deleting story content.
 const sourceText=original.replace(/\r\n?/g,'\n').trim();
 if(sourceText.length>500&&text.length<Math.max(120,sourceText.length*0.35)){
  return {source:sourceText,removedLines:0,method:'local-rules-v1',safetyFallback:true};
 }
 return {source:text||sourceText,removedLines:Math.max(0,lines.length-kept.length),method:'local-rules-v1',safetyFallback:!text};
}
app.post('/api/clean-chapter',async(req,res)=>{try{
 const {source}=req.body;
 if(!String(source||'').trim())return res.status(400).json({error:'Source text is required'});
 const result=cleanFetchedRawText(String(source));
 const cleanedSource=result.source||String(source);
 res.json({source:cleanedSource,sourceChars:countChars(cleanedSource),rawSourceChars:countChars(String(source)),cleaned:true,cleanMethod:result.method,removedLines:result.removedLines,safetyFallback:!!result.safetyFallback});
}catch(e){fail(res,e)}});

function paragraphNameLocks(source,locks){return locks.filter(item=>String(source||'').includes(item.original))}
function expectedNameLockCounts(source,locks){const expected=new Map();for(const item of locks)expected.set(item.token,countToken(source,item.token));return expected}
function createParagraphMarkerLocks(paragraphs,existingLocks){
 const used=new Set(existingLocks.map(item=>item.token));let next=900;
 return paragraphs.map(paragraph=>{
  while(used.has(`[[NAMELOCK_${String(next).padStart(3,'0')}]]`))next++;
  const token=`[[NAMELOCK_${String(next++).padStart(3,'0')}]]`;used.add(token);
  return {type:'local-paragraph',original:paragraph.text,translation:`__LOCAL_PARAGRAPH_${String(paragraph.id).padStart(4,'0')}__`,token,paragraphId:paragraph.id,synthetic:true};
 });
}
function paragraphMarkersInOrder(text,markerLocks){let previous=-1;for(const item of [...markerLocks].sort((a,b)=>a.paragraphId-b.paragraphId)){const index=String(text||'').indexOf(item.token);if(index<0||index<=previous)return false;previous=index;}return true;}
function paragraphContext(scan,paragraph){
 const index=scan.paragraphs.findIndex(item=>item.id===paragraph.id);
 const previous=scan.paragraphs[index-1]?.text||'';
 const next=scan.paragraphs[index+1]?.text||'';
 return [previous?('PREVIOUS SOURCE PARAGRAPH:\n'+previous):'',next?('NEXT SOURCE PARAGRAPH:\n'+next):''].filter(Boolean).join('\n\n');
}
async function runWholeChapterLocal(source,novel,glossary,locks){
 const lockedSource=lockText(source,locks);
 const expected=expectedNameLockCounts(lockedSource,locks);
 let result=await runLocalHyMt3Task(masterPrompt({style:novel.style,glossary,locks,source:lockedSource,previousTail:'',sourceContext:''}),'TRANSLATE_FULL_CHAPTER');
 let output=String(result.text||'').trim(),nameLockFallback=false;
 if(!validateLockedOutput(output,locks,expected)){
  console.warn('PHASE 1: Local full-chapter output failed NameLock validation; retrying once without NameLock.');
  result=await runLocalHyMt3Task(masterPrompt({style:novel.style,glossary,locks:[],source,previousTail:'',sourceContext:''}),'TRANSLATE_FULL_CHAPTER_NO_NAMELOCK');
  output=String(result.text||'').trim();
  nameLockFallback=true;
 }else output=restoreNameLocks(output,locks);
 if(!output)throw new Error('Local HY-MT3 returned an empty full-chapter translation.');
 return {translation:output,model:LOCAL_HYMT3_MODEL,fallback:true,provider:'local-hymt3',nameLockFallback,fullChapterFallback:true};
}
function parseParagraphBatch(text,expectedCount){
 let raw=String(text||'').trim().replace(/^\uFEFF/,'').replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim();
 let parsed;
 try{parsed=JSON.parse(raw)}catch(firstError){
  const start=raw.indexOf('['),end=raw.lastIndexOf(']');
  if(start<0||end<=start)throw new Error('Gemini paragraph batch did not return a JSON array.');
  parsed=JSON.parse(raw.slice(start,end+1));
 }
 if(!Array.isArray(parsed)||parsed.length!==expectedCount||parsed.some(x=>typeof x!=='string'||!x.trim()))throw new Error('Gemini paragraph batch returned an invalid paragraph count or empty paragraph.');
 return parsed.map(x=>x.trim());
}
function paragraphBatchPrompt(items,novel,glossary,locks){
 const lockedTexts=items.map(item=>lockText(item.text,paragraphNameLocks(item.text,locks)));
 const source=JSON.stringify(lockedTexts);
 const prompt=masterPrompt({style:novel.style,glossary,locks,source,previousTail:'',sourceContext:''});
 return prompt+'\n\nBATCH TRANSLATION CONTRACT (OVERRIDES THE SINGLE-BLOCK OUTPUT FORMAT ABOVE):\n- SOURCE is a JSON array containing exactly '+items.length+' independent source paragraphs.\n- Translate each array element into one Myanmar paragraph in the same order.\n- Do not merge, split, omit, summarize, or add paragraphs.\n- Preserve any protected NameLock tokens exactly.\n- Return ONLY a valid JSON array of '+items.length+' strings. Each string must contain only that paragraph translation. No markdown fences or explanation.';
}
async function translateOneGeminiParagraph(item,novel,glossary,locks){
 const paraLocks=paragraphNameLocks(item.text,locks),locked=lockText(item.text,paraLocks);
 const prompt=masterPrompt({style:novel.style,glossary,locks:paraLocks,source:locked,previousTail:'',sourceContext:''})+'\n\nOUTPUT CONTRACT: Return ONLY a valid JSON array containing exactly one string: the complete Myanmar translation of SOURCE. No markdown fences or explanation.';
 let result;
 try{
  result=await runTwoModelTask(primaryAiTranslate,prompt,'TRANSLATE_PARAGRAPH_SINGLE',{fallbackOnProhibited:false,jsonMode:true});
 }catch(error){if(isProhibitedContent(error))return {blocked:true};throw error;}
 let translated=parseParagraphBatch(result.text,1)[0],nameLockFallback=false;
 if(!validateLockedOutput(translated,paraLocks,expectedNameLockCounts(locked,paraLocks))){
  const retryPrompt=masterPrompt({style:novel.style,glossary,locks:[],source:item.text,previousTail:'',sourceContext:''})+'\n\nOUTPUT CONTRACT: Return ONLY a valid JSON array containing exactly one string: the complete Myanmar translation of SOURCE. No markdown fences or explanation.';
  try{result=await runTwoModelTask(primaryAiTranslate,retryPrompt,'TRANSLATE_PARAGRAPH_NO_NAMELOCK',{fallbackOnProhibited:false,jsonMode:true});}
  catch(error){if(isProhibitedContent(error))return {blocked:true};throw error;}
  translated=parseParagraphBatch(result.text,1)[0];nameLockFallback=true;
 }
 if(!translated.trim())throw new Error('Gemini returned an empty translation for paragraph '+item.id+'.');
 if(!nameLockFallback)translated=restoreNameLocks(translated,paraLocks);
 return {blocked:false,text:translated,nameLockFallback,model:result.model};
}
async function translateChapterWithParagraphRouting(source,novel,glossary,locks){
 const scan=scanNsfwParagraphs(source),results=new Map(),localQueue=[];
 const risky=scan.paragraphs.filter(paragraph=>paragraph.risk);
 for(const paragraph of risky)localQueue.push({paragraph,reason:'heuristic'});
 const candidates=scan.paragraphs.filter(paragraph=>!paragraph.risk);
 const batchSize=10;
 let nameLockFallback=false;
 console.log('NSFW paragraph routing: '+scan.paragraphs.length+' paragraphs; heuristic-local='+risky.length+'; Gemini-candidates='+candidates.length+'; batchSize='+batchSize);
 for(let offset=0;offset<candidates.length;offset+=batchSize){
  const batch=candidates.slice(offset,offset+batchSize);
  const batchLocks=[];
  for(const item of batch)for(const lock of paragraphNameLocks(item.text,locks))if(!batchLocks.some(existing=>existing.token===lock.token))batchLocks.push(lock);
  let batchTranslations=null;
  try{
   const prompt=paragraphBatchPrompt(batch,novel,glossary,batchLocks);
   const result=await runTwoModelTask(primaryAiTranslate,prompt,'TRANSLATE_PARAGRAPH_BATCH',{fallbackOnProhibited:false,jsonMode:true});
   batchTranslations=parseParagraphBatch(result.text,batch.length);
   for(let index=0;index<batch.length;index++){
    const item=batch[index],paraLocks=paragraphNameLocks(item.text,locks),locked=lockText(item.text,paraLocks);
    if(!validateLockedOutput(batchTranslations[index],paraLocks,expectedNameLockCounts(locked,paraLocks)))throw new Error('NameLock validation failed for paragraph '+item.id+' in Gemini batch.');
   }
   for(let index=0;index<batch.length;index++){
    const item=batch[index],paraLocks=paragraphNameLocks(item.text,locks);
    results.set(item.id,restoreNameLocks(batchTranslations[index],paraLocks));
   }
   console.log('Gemini paragraph batch '+(Math.floor(offset/batchSize)+1)+' completed: '+batch.length+' paragraphs.');
   continue;
  }catch(error){
   if(!isProhibitedContent(error)&&!(error instanceof SyntaxError)&&!/^Gemini paragraph batch/.test(String(error?.message||''))&&!/NameLock validation failed/.test(String(error?.message||'')))throw error;
   if(isProhibitedContent(error))console.warn('Gemini batch blocked; isolating '+batch.length+' paragraphs individually.');
   else console.warn('Gemini batch output could not be validated; isolating '+batch.length+' paragraphs individually: '+String(error?.message||error));
  }
  for(const item of batch){
   const single=await translateOneGeminiParagraph(item,novel,glossary,locks);
   if(single.blocked){localQueue.push({paragraph:item,reason:'gemini-prohibited'});continue;}
   results.set(item.id,single.text);nameLockFallback=nameLockFallback||single.nameLockFallback;
  }
 }
 // Local Queue is deliberately sequential (concurrency = 1) to protect CPU and RAM.
 for(const queued of localQueue){
  const paragraph=queued.paragraph,paraLocks=paragraphNameLocks(paragraph.text,locks);
  const lockedParagraph=lockText(paragraph.text,paraLocks);
  const localPrompt=masterPrompt({style:novel.style,glossary,locks:paraLocks,source:lockedParagraph,previousTail:'',sourceContext:paragraphContext(scan,paragraph)});
  let localResult=await runLocalHyMt3Task(localPrompt,'NSFW_PARAGRAPH_'+String(paragraph.id).padStart(4,'0'));
  let localText=String(localResult.text||'').trim();
  if(!localText||!validateLockedOutput(localText,paraLocks,expectedNameLockCounts(lockedParagraph,paraLocks))){
   console.warn('Local paragraph '+paragraph.id+' failed NameLock validation; retrying once without NameLock.');
   localResult=await runLocalHyMt3Task(masterPrompt({style:novel.style,glossary,locks:[],source:paragraph.text,previousTail:'',sourceContext:paragraphContext(scan,paragraph)}),'NSFW_PARAGRAPH_NO_NAMELOCK_'+String(paragraph.id).padStart(4,'0'));
   localText=String(localResult.text||'').trim();nameLockFallback=true;
  }else localText=restoreNameLocks(localText,paraLocks);
  if(!localText)throw new Error('Local HY-MT3 returned an empty translation for paragraph '+paragraph.id+'.');
  results.set(paragraph.id,localText);
  console.log('Local Queue completed paragraph '+paragraph.id+' ('+queued.reason+').');
 }
 const output=scan.parts.map(part=>{
  if(part.type!=='paragraph')return part.text;
  const translated=results.get(part.id);
  if(!translated)throw new Error('Paragraph '+part.id+' has no translation result; chapter reconstruction stopped to prevent missing text.');
  return translated;
 }).join('');
 if(!output.trim()&&String(source||'').trim())throw new Error('Phase 1 returned an empty reconstructed chapter.');
 const localParagraphIds=localQueue.map(item=>item.paragraph.id).sort((a,b)=>a-b);
 return {translation:output,model:localQueue.length?'Gemini + HY-MT3 (paragraph routing)':'Gemini ('+MODELS[0]+'/'+MODELS[1]+')',fallback:localQueue.length>0,nameLockFallback,scan:{paragraphCount:scan.paragraphs.length,localParagraphIds,localReasons:localQueue.map(item=>({id:item.paragraph.id,reason:item.reason})),batchSize,geminiParagraphCount:candidates.length-localQueue.filter(item=>item.reason==='gemini-prohibited').length}};
}
app.post('/api/translate',async(req,res)=>{try{
 const {novelId,episodeId,source,deferSave=false,provider='gemini'}=req.body;
 if(!novelId||!String(source||'').trim())return res.status(400).json({error:'Novel and source are required'});
 if(provider!=='gemini')return res.status(400).json({error:'Unsupported Phase 1 translation provider.'});
 const novel=await q(supabase.from('novels').select('*').eq('id',novelId).single());
 const allGlossary=await getGlossary(novelId),glossary=filterGlossaryToSource(allGlossary,source),locks=buildNameLocks(glossary);
 const result=await translateChapterWithParagraphRouting(String(source),novel,glossary,locks);
 const output=String(result.translation||'').trim();
 if(!output)throw new Error('Phase 1 returned an empty full-chapter translation.');
 if(episodeId&&!deferSave)await q(supabase.from('episodes').update({source,translation:output,model:result.model,status:'translated',updated_at:new Date().toISOString()}).eq('id',episodeId).eq('novel_id',novelId));
 res.json({translation:output,model:result.model,provider,fallback:!!result.fallback,sourceChars:countChars(source),pass1Chars:countChars(output),nameLockNeutralFallback:!!result.nameLockFallback,nsfwScan:result.scan||null});
}catch(e){fail(res,e)}});
function parseGlossaryJson(text){const raw=String(text||'').trim().replace(/^\uFEFF/,'').replace(/^\`\`\`(?:json)?\s*/i,'').replace(/\s*\`\`\`$/,'').trim();try{return JSON.parse(raw)}catch(firstError){const start=raw.indexOf('{');if(start<0)throw firstError;let depth=0,inString=false,escaped=false;for(let i=start;i<raw.length;i++){const ch=raw[i];if(inString){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')inString=false;continue}if(ch==='"'){inString=true;continue}if(ch==='{')depth++;else if(ch==='}'&&--depth===0){const candidate=raw.slice(start,i+1);try{return JSON.parse(candidate)}catch{return JSON.parse(candidate.replace(/,\s*([}\]])/g,'$1'))}}}throw firstError}}
app.post('/api/extract-glossary',async(req,res)=>{try{const {source}=req.body;if(!source?.trim())return res.status(400).json({error:'Source is required'});const r=await runTwoModelTask(primaryAiGlossary,glossaryPrompt(source),'GLOSSARY');let data;try{data=parseGlossaryJson(r.text)}catch{throw new Error('Glossary AI returned invalid JSON. Please try again.')}if(!validateGlossaryObject(data))throw new Error('Glossary AI returned an invalid format.');data=filterExtractedGlossaryToSource(data,source);res.json({glossary:data,model:r.model,sourceChars:countChars(source)})}catch(e){fail(res,e)}});

function normalizeGlossaryKey(value){return String(value||'').normalize('NFKC').replace(/[“”"'’]/g,'').replace(/\s+/g,' ').trim().toLowerCase()}
function filterExtractedGlossaryToSource(data,source){
 const haystack=String(source||'').normalize('NFKC').replace(/\s+/g,' ');
 const out={};
 for(const category of ['characters','items','organizations','locations','skills','other']){
  out[category]=(data?.[category]||[]).filter(x=>{
   const original=String(x?.original||'').trim(),suggested=String(x?.suggested||'').trim();
   if(!original||!suggested)return false;
   const needle=original.normalize('NFKC').replace(/\s+/g,' ');
   return !!needle&&haystack.includes(needle);
  });
 }
 return out;
}
function normalizeGlossaryClassification(candidate){
 const entityType=String(candidate?.entityType||candidate?.entity_type||'uncertain').toLowerCase().replace(/[ -]+/g,'_');
 const translationStrategy=String(candidate?.translationStrategy||candidate?.translation_strategy||'uncertain').toLowerCase().replace(/[ -]+/g,'_');
 const kind=String(candidate?.kind||candidate?.entityKind||'uncertain').toLowerCase().replace(/[ -]+/g,'_');
 const identitySensitive=candidate?.identitySensitive===true||candidate?.identity_sensitive===true;
 const validTypes=['person','place','organization','named_skill','named_spell','named_item','named_technique','named_realm','named_event','named_creature','title_or_epithet','generic','uncertain'];
 const validStrategies=['transliterate','semantic','hybrid','preserve_original','exclude','uncertain'];
 const personLike=['person','place','organization'];
 const conceptLike=['named_skill','named_spell','named_item','named_technique','named_realm','named_event'];
 let consistent=validTypes.includes(entityType)&&validStrategies.includes(translationStrategy);
 if(personLike.includes(entityType))consistent=consistent&&identitySensitive&&translationStrategy==='transliterate'&&kind==='proper_name';
 if(entityType==='named_creature')consistent=consistent&&identitySensitive&&['transliterate','hybrid'].includes(translationStrategy)&&kind==='proper_name';
 if(conceptLike.includes(entityType))consistent=consistent&&['semantic','hybrid','transliterate','preserve_original'].includes(translationStrategy)&&kind==='named_term';
 if(entityType==='title_or_epithet')consistent=consistent&&!identitySensitive&&['semantic','hybrid'].includes(translationStrategy)&&kind==='named_term';
 if(entityType==='generic')consistent=consistent&&!identitySensitive&&translationStrategy==='exclude'&&kind==='generic';
 if(entityType==='uncertain')consistent=consistent&&translationStrategy==='uncertain'&&kind==='uncertain';
 return {entityType,translationStrategy,identitySensitive,kind,consistent};
}
function glossaryLimitForChapter(chapterNo){const n=Math.max(1,Number(chapterNo)||1);if(n<=100)return 90;if(n<=200)return 165;return 210}
async function addAutoGlossaryForChapter(novelId,chapterNo,source){
 const allRows=await q(supabase.from('glossary_terms').select('id,type,original,translation,note').eq('novel_id',novelId).order('created_at'));
 const existing=allRows.filter(x=>!String(x.note||'').startsWith(GLOSSARY_REVIEW_PREFIX));
 const seenOriginal=new Set(allRows.map(x=>normalizeGlossaryKey(x.original)).filter(Boolean));
 const seenTranslation=new Set(allRows.map(x=>normalizeGlossaryKey(x.translation)).filter(Boolean));
 const limit=glossaryLimitForChapter(chapterNo);let added=0,pending=0,skipped=0;const errors=[];
 const fixed=[{type:'other',original:'dao',translation:'တာအို',note:'Global fixed glossary term'},{type:'other',original:'cultivation',translation:'ကျင့်ကြံခြင်း',note:'Global fixed glossary term'}].filter(item=>String(source||'').toLowerCase().includes(item.original.toLowerCase()));
 for(const item of fixed){
  try{
   const key=normalizeGlossaryKey(item.original),translationKey=normalizeGlossaryKey(item.translation);
   const old=existing.find(x=>normalizeGlossaryKey(x.original)===key);
   if(old){seenOriginal.add(key);seenTranslation.add(translationKey);continue}
   if(existing.length+added>=limit||seenTranslation.has(translationKey))continue;
   await q(supabase.from('glossary_terms').insert({novel_id:novelId,...item,voice:''}).select().single());
   seenOriginal.add(key);seenTranslation.add(translationKey);added++;
  }catch(error){errors.push('Fixed term '+item.original+': '+String(error?.message||error));console.warn('Glossary fixed-term save failed:',error)}
 }
 let model='';
 try{
  const r=await runTwoModelTask(primaryAiGlossary,glossaryPrompt(source),'GLOSSARY_AUTO');
  model=r.model;
  let data=parseGlossaryJson(r.text);
  if(!validateGlossaryObject(data))throw new Error('Automatic glossary extraction returned an invalid format.');
  data=filterExtractedGlossaryToSource(data,source);
  for(const category of ['characters','items','organizations','locations','skills','other']){
   for(const candidate of data[category]||[]){
    const original=String(candidate?.original||'').replace(/\s+/g,' ').trim();
    const translation=String(candidate?.suggested||'').replace(/\s+/g,' ').trim();
    if(!original||!translation){skipped++;continue}
    const originalKey=normalizeGlossaryKey(original),translationKey=normalizeGlossaryKey(translation);
    if(!originalKey||!translationKey||seenOriginal.has(originalKey)){skipped++;continue}
    const classification=normalizeGlossaryClassification(candidate);
    const {kind,entityType,translationStrategy,identitySensitive}=classification;
    const confidence=Math.max(0,Math.min(1,Number(candidate?.confidence)||0));
    const classificationReason=String(candidate?.classificationReason||candidate?.classification_reason||'').trim().slice(0,240);
    const context=String(candidate?.context||'').trim().slice(0,500);
    const sourceForContext=String(source||'').normalize('NFKC').replace(/\s+/g,' ').toLowerCase();
    const contextForCheck=context.normalize('NFKC').replace(/\s+/g,' ').toLowerCase();
    const originalForCheck=original.normalize('NFKC').replace(/\s+/g,' ').toLowerCase();
    const contextValid=!!contextForCheck&&sourceForContext.includes(contextForCheck)&&contextForCheck.includes(originalForCheck);
    const aliasOf=String(candidate?.aliasOf||candidate?.alias_of||'').trim();
    const validMyanmar=isMyanmarGlossaryText(translation);
    const sameAsOriginal=normalizeGlossaryKey(original)===translationKey;
    const duplicateTranslation=seenTranslation.has(translationKey);
    const validStrategy=classification.consistent&&((['person','place','organization','named_creature'].includes(entityType)&&translationStrategy==='transliterate')||(['named_skill','named_spell','named_item','named_technique','named_realm','named_event'].includes(entityType)&&['semantic','hybrid','transliterate','preserve_original'].includes(translationStrategy))||(['title_or_epithet'].includes(entityType)&&['semantic','hybrid'].includes(translationStrategy)));
    const confident=confidence>=0.88;
    const autoEligible=validMyanmar&&!sameAsOriginal&&validStrategy&&confident&&contextValid&&!aliasOf&&!duplicateTranslation&&existing.length+added<limit;
    if(autoEligible){
     try{
      await q(supabase.from('glossary_terms').insert({novel_id:novelId,type:category,original,translation,note:'Auto-added from chapter '+chapterNo,voice:''}).select().single());
      seenOriginal.add(originalKey);seenTranslation.add(translationKey);added++;continue;
     }catch(error){
      errors.push(original+': auto-save failed: '+String(error?.message||error));
      console.warn('Glossary auto-save failed for '+original+':',error);
     }
    }
    const reason=!validMyanmar?'translation_not_myanmar':sameAsOriginal?'unchanged_original_translation':duplicateTranslation?'possible_duplicate_or_alias':aliasOf?'possible_alias':!contextValid?'context_unverified':!classification.consistent?'classification_conflict':!validStrategy?'strategy_requires_review':!confident?'low_confidence':existing.length+added>=limit?'glossary_limit':'validation_uncertain';
    const metadata={chapterNo,reason,kind,entityType,translationStrategy,identitySensitive,classificationReason,classificationConsistent:classification.consistent,confidence,context,aliasOf,sourceLanguage:sourceLanguageName(source),createdAt:new Date().toISOString()};
    try{
     await q(supabase.from('glossary_terms').insert({novel_id:novelId,type:category,original,translation,note:GLOSSARY_REVIEW_PREFIX+JSON.stringify(metadata),voice:''}).select().single());
     seenOriginal.add(originalKey);pending++;
    }catch(error){errors.push(original+': review-queue save failed: '+String(error?.message||error));console.warn('Glossary review queue save failed for '+original+':',error)}
   }
  }
 }catch(error){
  errors.push('Extraction/validation: '+String(error?.message||error));
  console.warn('Non-blocking glossary extraction failed for chapter '+chapterNo+':',error);
 }
 const current=await q(supabase.from('glossary_terms').select('id,note').eq('novel_id',novelId));
 const activeTotal=current.filter(x=>!String(x.note||'').startsWith(GLOSSARY_REVIEW_PREFIX)).length;
 const pendingTotal=current.length-activeTotal;
 return {added,total:activeTotal,limit,pending,pendingTotal,skipped,errors,model,stoppedAtLimit:activeTotal>=limit};
}
app.get('/api/glossary-review/:novelId',async(req,res)=>{try{
 const rows=await q(supabase.from('glossary_terms').select('*').eq('novel_id',req.params.novelId).order('created_at'));
 const items=rows.filter(x=>String(x.note||'').startsWith(GLOSSARY_REVIEW_PREFIX)).map(x=>({...x,review:parseGlossaryReviewNote(x.note)}));
 res.json({items,total:items.length});
}catch(e){fail(res,e)}});
app.post('/api/glossary-review/:novelId/:id/approve',async(req,res)=>{try{
 const row=await q(supabase.from('glossary_terms').select('*').eq('id',req.params.id).eq('novel_id',req.params.novelId).single());
 if(!String(row.note||'').startsWith(GLOSSARY_REVIEW_PREFIX))return res.status(409).json({error:'This glossary item is not pending review.'});
 const translation=String(req.body?.translation||row.translation||'').trim();
 if(!isMyanmarGlossaryText(translation))return res.status(400).json({error:'Approve လုပ်ရန် မြန်မာဘာသာဖြင့် ပြင်ဆင်ထားသော Translation လိုအပ်သည်။'});
 const saved=await q(supabase.from('glossary_terms').update({translation,note:'Reviewed and approved • source chapter '+(parseGlossaryReviewNote(row.note)?.chapterNo||'unknown')}).eq('id',row.id).eq('novel_id',req.params.novelId).select().single());
 res.json({ok:true,item:saved});
}catch(e){fail(res,e)}});
app.delete('/api/glossary-review/:novelId/:id',async(req,res)=>{try{
 const row=await q(supabase.from('glossary_terms').select('id,note').eq('id',req.params.id).eq('novel_id',req.params.novelId).single());
 if(!String(row.note||'').startsWith(GLOSSARY_REVIEW_PREFIX))return res.status(409).json({error:'This glossary item is not pending review.'});
 await q(supabase.from('glossary_terms').delete().eq('id',row.id).eq('novel_id',req.params.novelId));
 res.json({ok:true});
}catch(e){fail(res,e)}});
app.post('/api/auto-glossary',async(req,res)=>{try{
 const {novelId,chapterNo,source}=req.body;
 if(!novelId||!source?.trim())return res.status(400).json({error:'Novel and source are required'});
 const n=Number(chapterNo);if(!Number.isSafeInteger(n)||n<1)return res.status(400).json({error:'A valid chapter number is required.'});
 res.json({...await addAutoGlossaryForChapter(novelId,n,String(source)),chapterNo:n});
}catch(e){console.error('Non-blocking auto-glossary route error:',e);res.json({added:0,pending:0,errors:[String(e?.message||e)],chapterNo:Number(req.body?.chapterNo)||null,nonBlockingError:true})}});

app.post('/api/polish',async(req,res)=>{try{
 const {novelId,episodeId,translation}=req.body;
 if(!novelId||!String(translation||'').trim())return res.status(400).json({error:'Novel and translation are required'});
 const novel=await q(supabase.from('novels').select('style').eq('id',novelId).single());
 let episodeSource='';
 if(episodeId){const ep=await q(supabase.from('episodes').select('source').eq('id',episodeId).eq('novel_id',novelId).single());episodeSource=ep?.source||''}
 const allGlossary=await getGlossary(novelId),glossary=episodeSource?filterGlossaryToSource(allGlossary,episodeSource):allGlossary;
 const glossaryLines=[];
 for(const [type,arr] of Object.entries(glossary||{}))for(const item of arr||[]){
  const original=String(item.original||'').trim(),translated=String(item.translation||'').trim();
  if(original&&translated)glossaryLines.push(type+': '+original+' => '+translated);
 }
 const glossaryNote='\n\nAUTHORITATIVE NAME / TERM GLOSSARY (reference for consistency only; never alter character names already present in the input):\n'+(glossaryLines.join('\n')||'(none)');
 const allowedNames=(glossary?.characters||[]).flatMap(x=>[x.original,x.translation]).map(x=>String(x||'').trim()).filter(Boolean);
 const novelStyle=String(novel?.style||'').trim(),yaTarget=13;
 const prompt=polishPrompt(translation,false,novelStyle,'',yaTarget).replace('INPUT:',glossaryNote+'\n\nINPUT:');
 let result=await runPolishTask(prompt,'POLISH-PASS-1');
 let polished=String(result.text||'').trim();
 if(!polished)throw new Error('Phase 2 returned an empty full-chapter result.');
 let issues=validatePolishOutput(polished,translation,result.finishReasons,{yaTarget,allowedNames});
 let correctivePasses=0;
 if(issues.length){
  correctivePasses=1;
  console.warn('PHASE 2: running the single full-chapter corrective pass: '+issues.join('; '));
  const retryPrompt=polishValidationRetryPrompt(polished,issues,novelStyle,'',translation,yaTarget).replace('INPUT:',glossaryNote+'\n\nINPUT:');
  result=await runPolishTask(retryPrompt,'POLISH-CORRECTIVE-PASS-1');
  const corrected=String(result.text||'').trim();
  if(!corrected)throw new Error('Phase 2 corrective pass returned an empty full-chapter result.');
  polished=corrected;
  issues=validatePolishOutput(polished,translation,result.finishReasons,{yaTarget,allowedNames});
 }
 if(issues.length)console.warn('PHASE 2: remaining non-blocking validation warnings after the one corrective pass; accepting the complete latest output: '+issues.join('; '));
 if(episodeId)await q(supabase.from('episodes').update({translation:polished,updated_at:new Date().toISOString()}).eq('id',episodeId).eq('novel_id',novelId));
 res.json({translation:polished,model:result.model,pass1Chars:countChars(translation),pass2Chars:countChars(polished),changed:normalizeForCompare(polished)!==normalizeForCompare(translation),validated:issues.length===0,phase2OutputAccepted:true,polishFallback:false,validationWarnings:issues,correctivePasses});
}catch(e){console.error('POLISH failed:',e?.stack||e?.message||e);res.status(e?.status||502).json({error:String(e?.message||e),validated:false,polishFallback:false,phase2Failed:true})}});
function slugify(value){return String(value||'novel').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^A-Za-z0-9]+/g,'-').replace(/^-+|-+$/g,'').toLowerCase()||'novel'}
function excelValue(value){return value==null?'':String(value)}
function parseChapterSelection(value){
  if(value==null||String(value).trim()==='')return null;
  const selected=new Set();
  for(const part of String(value).split(',')){
    const token=part.trim();
    if(!token)throw new Error('Specific chapters must be comma-separated numbers or ranges, e.g. 1,3,5-8.');
    const match=token.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if(!match)throw new Error('Invalid chapter selection: '+token+'. Use numbers or ranges such as 1,3,5-8.');
    const first=Number(match[1]),last=Number(match[2]||match[1]);
    if(first<1||last<first||last-first>499)throw new Error('Chapter ranges must be positive and cannot exceed 500 chapters each.');
    for(let n=first;n<=last;n++)selected.add(n);
    if(selected.size>500)throw new Error('You can export up to 500 selected chapters at a time.');
  }
  return [...selected].sort((a,b)=>a-b);
}
async function fetchExportRows(table, columns, novelId, orderColumn, batchSize=25){
  const rows=[];
  for(let start=0;;start+=batchSize){
    const batch=await q(supabase.from(table).select(columns).eq('novel_id',novelId).order(orderColumn).range(start,start+batchSize-1));
    rows.push(...batch);
    if(batch.length<batchSize)break;
  }
  return rows;
}
async function buildTemplateWorkbook(novelId,fromChapter=null,toChapter=null,selectedChapters=null){
  const novel=await q(supabase.from('novels').select('id,name,style').eq('id',novelId).single());
  let episodes=await fetchExportRows('episodes','number,title,translation',''+novelId,'number',100);
  episodes.sort((a,b)=>Number(a.number)-Number(b.number));
  if(Array.isArray(selectedChapters)&&selectedChapters.length){
    const available=new Set(episodes.map(e=>Number(e.number)));
    const missing=selectedChapters.filter(n=>!available.has(n));
    if(missing.length)throw new Error('Excel export stopped: selected chapter(s) not found: '+missing.join(', ')+'. No incomplete workbook was generated.');
    const selected=new Set(selectedChapters);
    episodes=episodes.filter(e=>selected.has(Number(e.number)));
  }else{
    const from=Number(fromChapter),to=Number(toChapter);
    if(Number.isInteger(from)&&from>0)episodes=episodes.filter(e=>Number(e.number)>=from);
    if(Number.isInteger(to)&&to>0)episodes=episodes.filter(e=>Number(e.number)<=to);
    if(Number.isInteger(from)&&from>0&&Number.isInteger(to)&&to>=from){
      const available=new Set(episodes.map(e=>Number(e.number)));
      const missing=[];
      for(let chapter=from;chapter<=to;chapter++)if(!available.has(chapter))missing.push(chapter);
      if(missing.length){
        const preview=missing.slice(0,30).join(', ')+(missing.length>30?' ... (+'+(missing.length-30)+' more)':'');
        throw new Error('Excel export stopped: '+missing.length+' chapter record(s) are missing from the database in the selected range. Missing chapter(s): '+preview+'. No incomplete workbook was generated.');
      }
    }
  }
  const wb=new ExcelJS.Workbook();
  wb.creator='Webnovel Translator';wb.created=new Date();
  const headerFill={type:'pattern',pattern:'solid',fgColor:{argb:'FF4338CA'}};
  const headerFont={bold:true,color:{argb:'FFFFFFFF'}};
  const guide=wb.addWorksheet('Guide');
  guide.addRow(['MM Novel workbook','Guidance']);
  guide.addRow(['Novel sheet','Keep the field/value columns. Add one value per field. Slug must use Latin letters. Existing genre names may be separated with |.']);
  guide.addRow(['Chapters sheet','One chapter per row. Keep chapterNo unique. Put the Burmese chapter text in content. An empty title uses the chapter number. Set publishImmediately to TRUE to publish or FALSE to save a draft.']);
  guide.addRow(['Existing drafts','An exported chapter with an empty content cell needs Burmese text before it can be imported.']);
  guide.addRow(['Glossary sheet','Optional sheet. One term per row. sourceTerm and translatedTerm are required; add character voice, cultivation level, realm, or notes in the other columns.']);
  guide.addRow(['Import','Use .xlsx files. Keep all sheet names and column headers unchanged. Import creates a new novel; it will not overwrite an existing novel.']);
  guide.columns=[{width:25},{width:115}];
  guide.eachRow((row,n)=>{if(n>1)row.height=38;row.eachCell((cell,col)=>{if(col===2)cell.alignment={vertical:'top',wrapText:true};if(n>1&&col===1)cell.font={bold:true};});});
  guide.getRow(1).eachCell(c=>{c.fill=headerFill;c.font=headerFont;});
  const ns=wb.addWorksheet('Novel');
  ns.addRow(['field','value']);
  for(const row of [['title',excelValue(novel.name)],['slug',slugify(novel.name)],['originalTitle',''],['author',''],['description',''],['coverUrl',''],['status','ONGOING'],['isPublished','false'],['genres','']])ns.addRow(row);
  ns.columns=[{width:30},{width:70}];
  const cs=wb.addWorksheet('Chapters');
  cs.addRow(['chapterNo','title','content','publishImmediately']);
  for(const e of episodes)cs.addRow([Number(e.number),excelValue(e.title),excelValue(e.translation),'FALSE']);
  cs.columns=[{width:14},{width:32},{width:80},{width:22}];
  for(const ws of [ns,cs]){
    ws.getRow(1).eachCell(cell=>{cell.fill=headerFill;cell.font=headerFont;cell.alignment={vertical:'center',wrapText:true};});
    ws.getRow(1).height=28;
    ws.eachRow((row,rowNumber)=>{if(rowNumber>1)row.eachCell(cell=>{cell.alignment={vertical:'top',wrapText:true};});});
  }
  return wb;
}
app.get('/api/export/template/:id',async(req,res)=>{try{
  const fromChapter=req.query.fromChapter??null,toChapter=req.query.toChapter??null;
  for(const v of [fromChapter,toChapter])if(v!==null&&(!/^\d+$/.test(String(v))||Number(v)<1))return res.status(400).json({error:'Chapter range must use positive whole numbers.'});
  if(fromChapter!==null&&toChapter!==null&&Number(fromChapter)>Number(toChapter))return res.status(400).json({error:'Starting chapter must not be greater than ending chapter.'});
  const selectedChapters=parseChapterSelection(req.query.chapters);
  if(selectedChapters&&(fromChapter!==null||toChapter!==null))return res.status(400).json({error:'Use either specific chapters or a From/To range, not both.'});
  const wb=await buildTemplateWorkbook(req.params.id,fromChapter,toChapter,selectedChapters);
  const buffer=await wb.xlsx.writeBuffer();
  const novel=await q(supabase.from('novels').select('name').eq('id',req.params.id).single());
  res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition','attachment; filename="'+slugify(novel.name)+'-mm-novel.xlsx"');
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma','no-cache');res.setHeader('Expires','0');
  res.setHeader('X-Workbook-Export-Version','mm-novel-template-v4');
  res.send(Buffer.from(buffer));
}catch(e){fail(res,e)}});
async function exportNovel(novelId){const novel=await q(supabase.from('novels').select('*').eq('id',novelId).single());const glossary=(await q(supabase.from('glossary_terms').select('*').eq('novel_id',novelId))).filter(x=>!String(x.note||'').startsWith(GLOSSARY_REVIEW_PREFIX));const episodes=await q(supabase.from('episodes').select('*').eq('novel_id',novelId).order('number'));return {version:2,exportedAt:new Date().toISOString(),novels:[novel],glossary,episodes}}
app.get('/api/export/novel/:id',async(req,res)=>{try{res.setHeader('Content-Disposition','attachment; filename=novel-backup.json');res.json(await exportNovel(req.params.id))}catch(e){fail(res,e)}});
app.get('/api/export/all',async(_,res)=>{try{const novels=await q(supabase.from('novels').select('*').order('created_at'));const glossary=(await q(supabase.from('glossary_terms').select('*'))).filter(x=>!String(x.note||'').startsWith(GLOSSARY_REVIEW_PREFIX));const episodes=await q(supabase.from('episodes').select('*').order('novel_id,number'));res.setHeader('Content-Disposition','attachment; filename=webnovel-backup.json');res.json({version:2,exportedAt:new Date().toISOString(),novels,glossary,episodes})}catch(e){fail(res,e)}});
app.post('/api/import',async(req,res)=>{try{const d=req.body;if(!Array.isArray(d.novels))throw new Error('Invalid backup');let ec=0;for(const n of d.novels){const existing=await q(supabase.from('novels').select('id').eq('id',n.id).maybeSingle());if(existing)await q(supabase.from('novels').update({name:n.name,style:n.style||'',updated_at:new Date().toISOString()}).eq('id',n.id));else await q(supabase.from('novels').insert({id:n.id,name:n.name,style:n.style||''}))}if(Array.isArray(d.glossary)&&d.glossary.length)await q(supabase.from('glossary_terms').upsert(d.glossary.map(x=>({id:x.id,novel_id:x.novel_id,type:x.type,original:x.original,translation:x.translation,note:x.note||'',voice:x.voice||''})),{onConflict:'id'}));if(Array.isArray(d.episodes)&&d.episodes.length){await q(supabase.from('episodes').upsert(d.episodes.map(x=>({id:x.id,novel_id:x.novel_id,number:x.number,title:x.title||'',source:x.source||'',translation:x.translation||'',model:x.model||'',status:x.status||'draft',created_at:x.created_at||new Date().toISOString(),updated_at:x.updated_at||new Date().toISOString()})),{onConflict:'id'}));ec=d.episodes.length}res.json({novels:d.novels.length,episodes:ec})}catch(e){fail(res,e)}});
app.listen(PORT,process.env.HOST||'0.0.0.0',()=>console.log(`Webnovel Translator running on port ${PORT}`));
