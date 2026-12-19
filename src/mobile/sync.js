import { CapacitorHttp } from '@capacitor/core';
import { getSyncSettings, saveSyncSettings, applySyncPage, persistMobileMedia, mobileMediaUrl } from './storage.js';
let inFlight=null, timer=null, generation=0, state={paired:false,url:'',deviceName:'',status:'disconnected',error:null};
const changed=()=>window.dispatchEvent(new CustomEvent('elo-data-changed'));
const statusChanged=()=>window.dispatchEvent(new CustomEvent('elo-sync-state',{detail:{...state}}));
const cancelled=()=>Object.assign(Error('O vínculo mudou durante a sincronização. Tente novamente.'),{code:'ELO_SYNC_CANCELLED'});
function serviceUrl(value){let url;try{url=new URL(value);}catch{throw Error('Informe o endereço HTTPS do serviço vinculado.');}if(url.protocol!=='https:')throw Error('Use HTTPS para proteger suas mensagens e o vínculo com o serviço.');if(url.username||url.password||url.search||url.hash)throw Error('Use apenas o endereço HTTPS do serviço, sem senha ou parâmetros.');return url.href.replace(/\/$/,'');}
async function request(url,options={}){
 const method=options.method||'GET';let data=options.body;if(typeof data==='string')try{data=JSON.parse(data);}catch{}
 const response=await CapacitorHttp.request({url,method,headers:{'Content-Type':'application/json',...(options.headers||{})},...(data!==undefined?{data}:{}),responseType:options.responseType||'json',connectTimeout:15000,readTimeout:60000});
 if(response.status<200||response.status>=300)throw Error(response.data?.error||'Não foi possível acessar o serviço vinculado ('+response.status+').');return response.data;
}
async function active(session,epoch){
 if(epoch!==generation)throw cancelled();
 const current=await getSyncSettings();
 if(epoch!==generation||!current.token||current.token!==session.token||current.url!==session.url)throw cancelled();
 return current;
}
async function linkedRequest(session,epoch,path,options={}){
 await active(session,epoch);
 const result=await request(session.url+path,{...options,headers:{...(options.headers||{}),Authorization:'Bearer '+session.token}});
 await active(session,epoch);return result;
}
async function saveProgress(session,epoch,values){await active(session,epoch);await saveSyncSettings(values);await active(session,epoch);}
export async function getSyncState(){const s=await getSyncSettings();state={...state,paired:!!s.token,url:s.url||'',deviceName:s.deviceName||''};return {...state};}
export async function pairService(url,code,name='Meu celular'){
 const base=serviceUrl(url);if(!/^\d{8}$/.test(String(code).replace(/\s/g,'')))throw Error('Informe o código de oito dígitos gerado no computador.');
 const epoch=++generation;
 const result=await request(base+'/pair/exchange',{method:'POST',body:{code:String(code).replace(/\s/g,''),name:String(name).slice(0,80)}});
 if(epoch!==generation)throw cancelled();
 if(!result.token)throw Error('O serviço não retornou um vínculo válido.');
 await saveSyncSettings({url:base,token:result.token,deviceName:result.device?.name||name,cursor:null,mediaRetries:[]});
 if(epoch!==generation)throw cancelled();
 state={paired:true,url:base,deviceName:name,status:'paired',error:null};statusChanged();return {...state};
}
export async function disconnectService(){
 ++generation;
 await saveSyncSettings({url:'',token:'',deviceName:'',cursor:null,mediaRetries:[]});
 state={paired:false,url:'',deviceName:'',status:'disconnected',error:null};
 window.dispatchEvent(new CustomEvent('elo-whatsapp',{detail:{status:'disconnected',qr:null,error:null,job:null}}));statusChanged();changed();
}
export async function remoteApi(path,options={}){
 const epoch=generation,s=await getSyncSettings();if(!s.url||!s.token)throw Error('Vincule um serviço nas Configurações para conectar o WhatsApp.');
 const result=await linkedRequest(s,epoch,path,options);
 if(path==='/whatsapp/status')window.dispatchEvent(new CustomEvent('elo-whatsapp',{detail:result}));return result;
}
const validRetry=r=>r&&typeof r.id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(r.id)&&typeof r.chatId==='string'&&r.chatId.length<=500;
export async function syncNow(){
 if(inFlight)return inFlight;
 const epoch=generation;
 inFlight=(async()=>{
  const settings=await getSyncSettings();if(!settings.token)return {added:0,paired:false};
  await active(settings,epoch);
  state={...state,status:'syncing',error:null};statusChanged();
  let pages=0,added=0,cursor=settings.cursor||null,hasMore=true,retryBudget=5;
  let retries=(Array.isArray(settings.mediaRetries)?settings.mediaRetries:[]).filter(validRetry).slice(0,100).map(r=>({id:r.id,chatId:r.chatId,fromMe:!!r.fromMe}));
  const download=async id=>{
   const data=await linkedRequest(settings,epoch,'/media/'+encodeURIComponent(id),{responseType:'arraybuffer'});
   if(typeof data!=='string')throw Error('O serviço retornou um anexo inválido.');
   await active(settings,epoch);await persistMobileMedia(id,{base64:data});await active(settings,epoch);
  };
  try{
   while(hasMore&&pages<100){
    await active(settings,epoch);
    const params=new URLSearchParams({limit:'100',...(cursor?{cursor}:{})});
    const page=await linkedRequest(settings,epoch,'/sync?'+params);
    if(!Array.isArray(page.messages)||!Array.isArray(page.authorized_chat_ids))throw Error('Formato de sincronização inválido.');
    const allowed=new Set(page.authorized_chat_ids),rules=new Map((page.chats||[]).map(c=>[c.chat_id||c.id,c]));
    const canDownload=r=>allowed.has(r.chatId)&&!!rules.get(r.chatId)?.include_media&&(!rules.get(r.chatId)?.own_only||r.fromMe);
    page.messages=page.messages.filter(m=>allowed.has(m.chat_id)&&(!rules.get(m.chat_id)?.own_only||!!m.from_me));
    const pending=[];for(const item of retries){if(canDownload(item)&&!await mobileMediaUrl(item.id))pending.push(item);}retries=pending;
    // Retry no more than five stored failures per tick, even if no new messages arrive.
    const attempts=Math.min(retryBudget,retries.length);retryBudget-=attempts;
    for(let i=0;i<attempts;i++){
     const item=retries.shift();await active(settings,epoch);
     try{await download(item.id);}catch(error){if(error.code==='ELO_SYNC_CANCELLED')throw error;retries.push(item);}
    }
    for(const m of page.messages){
     const item={id:m.media_path,chatId:m.chat_id,fromMe:!!m.from_me};
     if(!item.id||!canDownload(item)||await mobileMediaUrl(item.id)||retries.some(r=>r.id===item.id))continue;
     await active(settings,epoch);
     try{await download(item.id);}catch(error){
      if(error.code==='ELO_SYNC_CANCELLED')throw error;
      if(retries.length>=100){
       // Preserve the cursor rather than silently dropping a failed attachment.
       await saveProgress(settings,epoch,{mediaRetries:retries});
       throw Error('Há 100 anexos aguardando download. Verifique a conexão e sincronize novamente. As mensagens já salvas continuam disponíveis.');
      }
      retries.push(item);
     }
    }
    await active(settings,epoch);
    // The cursor is saved separately after the link guard; replay is idempotent.
    const localPage={...page};delete localPage.cursor;
    const result=await applySyncPage(localPage);await active(settings,epoch);
    added+=Number(result?.added)||0;cursor=page.cursor;
    await saveProgress(settings,epoch,{cursor,mediaRetries:retries});hasMore=!!page.has_more;pages++;changed();
   }
   try{const whatsapp=await linkedRequest(settings,epoch,'/whatsapp/status');window.dispatchEvent(new CustomEvent('elo-whatsapp',{detail:whatsapp}));}catch(error){if(error.code==='ELO_SYNC_CANCELLED')throw error;}
   await active(settings,epoch);state={...state,status:'ready',error:null};statusChanged();return {added,hasMore,pendingMedia:retries.length};
  }catch(error){if(epoch===generation){state={...state,status:'error',error:error.message};statusChanged();}throw error;}
 })();try{return await inFlight;}finally{inFlight=null;}
}
export function startSyncPolling(){
 if(timer)return ()=>{};
 const tick=()=>{if(document.visibilityState==='visible'&&navigator.onLine)syncNow().catch(()=>{});};
 timer=setInterval(tick,12000);document.addEventListener('visibilitychange',tick);tick();
 return()=>{clearInterval(timer);timer=null;document.removeEventListener('visibilitychange',tick);};
}
