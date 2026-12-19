import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
let moduleNumber=0;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
async function fixture(initial={}){
 const memory={settings:{url:'https://elo.example',token:'old-token',cursor:null,...initial},files:new Map(),applied:[],requests:[],messages:new Set(),handler:null};
 const mock={
  getSyncSettings:async()=>structuredClone(memory.settings),
  saveSyncSettings:async values=>{memory.settings={...memory.settings,...structuredClone(values)};return structuredClone(memory.settings);},
  applySyncPage:async page=>{memory.applied.push(structuredClone(page));let added=0;for(const m of page.messages){if(!memory.messages.has(m.id)){added++;memory.messages.add(m.id);}}return{added};},
  mobileMediaUrl:id=>memory.files.get(id)||'',
  persistMobileMedia:async(id,{base64})=>{memory.files.set(id,base64);},
  CapacitorHttp:{request:async request=>{memory.requests.push(request);return memory.handler(request);}}
 };
 globalThis.window=new EventTarget();globalThis.__eloSyncMock=mock;
 let source=readFileSync(new URL('../src/mobile/sync.js',import.meta.url),'utf8')
 .replace(/import \{ CapacitorHttp \} from '@capacitor\/core';/,"const {CapacitorHttp}=globalThis.__eloSyncMock;")
 .replace(/import \{ getSyncSettings, saveSyncSettings, applySyncPage, persistMobileMedia, mobileMediaUrl \} from '.\/storage.js';/,"const {getSyncSettings,saveSyncSettings,applySyncPage,persistMobileMedia,mobileMediaUrl}=globalThis.__eloSyncMock;");
 source+='\n// isolated mock fixture '+(++moduleNumber);
 const sync=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 return{memory,sync};
}
const page=(messages=[],authorized=['approved'])=>({messages,authorized_chat_ids:authorized,chats:authorized.map(id=>({chat_id:id,name:'Grupo',notebook_id:'personal',own_only:0,include_media:1})),notebooks:[],cursor:'cursor1',has_more:false});
const response=data=>({status:200,data});
const message={id:'m1',chat_id:'approved',sender:'Ana',body:'Texto',sent_at:1,media_path:'media-1',media_mime:'image/png',media_name:'imagem.png'};

test('disconnect during sync response never restores old credentials or applies stale page',async()=>{
 const{memory,sync}=await fixture(),started=deferred(),release=deferred();
 memory.handler=async r=>{if(r.url.includes('/sync?')){started.resolve();await release.promise;return response(page([message]));}throw Error('unexpected');};
 const pending=sync.syncNow();await started.promise;await sync.disconnectService();release.resolve();await assert.rejects(pending,e=>e.code==='ELO_SYNC_CANCELLED');
 assert.equal(memory.settings.token,'');assert.equal(memory.settings.url,'');assert.equal(memory.settings.cursor,null);assert.equal(memory.applied.length,0);assert.equal(memory.files.size,0);assert.equal((await sync.getSyncState()).status,'disconnected');
});
test('disconnect also invalidates pairing exchange that is still in flight',async()=>{
 const{memory,sync}=await fixture(),started=deferred(),release=deferred();
 memory.handler=async()=>{started.resolve();await release.promise;return response({token:'new-token',device:{name:'Celular'}});};
 const pending=sync.pairService('https://new.example','12345678');await started.promise;await sync.disconnectService();release.resolve();await assert.rejects(pending,e=>e.code==='ELO_SYNC_CANCELLED');assert.equal(memory.settings.token,'');
});
test('failed media is persisted and retried even when no new messages arrive',async()=>{
 const{memory,sync}=await fixture();let phase=0,downloads=0;
 memory.handler=async r=>{if(r.url.includes('/sync?'))return response(page(phase?[]:[message]));if(r.url.includes('/media/')){downloads++;return phase?response('aW1hZ2U='):{status:503,data:{error:'temporary'}};}return response({status:'connected'});};
 const first=await sync.syncNow();assert.equal(first.added,1);assert.equal(memory.settings.cursor,'cursor1');assert.equal(memory.settings.mediaRetries.length,1);assert.equal(memory.files.size,0);
 phase=1;const second=await sync.syncNow();assert.equal(second.added,0);assert.equal(second.pendingMedia,0);assert.equal(downloads,2);assert.equal(memory.files.get('media-1'),'aW1hZ2U=');assert.equal(memory.settings.token,'old-token');assert.equal(memory.settings.mediaRetries.length,0);
});
test('retry queue caps at five attempts per tick and drops revoked group retries',async()=>{
 const{memory,sync}=await fixture({mediaRetries:Array.from({length:8},(_,i)=>({id:'media-'+i,chatId:'approved',fromMe:false}))});let revoked=false,attempts=0;
 memory.handler=async r=>{if(r.url.includes('/sync?'))return response(page([],revoked?[]:['approved']));if(r.url.includes('/media/')){attempts++;return{status:503,data:{error:'temporary'}};}return response({status:'connected'});};
 await sync.syncNow();assert.equal(attempts,5);assert.equal(memory.settings.mediaRetries.length,8);assert.ok(memory.settings.mediaRetries.every(r=>!('token'in r)&&!('url'in r)));
 revoked=true;await sync.syncNow();assert.equal(attempts,5);assert.equal(memory.settings.mediaRetries.length,0);
});
test('disconnect during binary download discards response before media persistence',async()=>{
 const{memory,sync}=await fixture(),started=deferred(),release=deferred();
 memory.handler=async r=>{if(r.url.includes('/sync?'))return response(page([message]));if(r.url.includes('/media/')){started.resolve();await release.promise;return response('aW1hZ2U=');}return response({status:'connected'});};
 const pending=sync.syncNow();await started.promise;await sync.disconnectService();release.resolve();await assert.rejects(pending,e=>e.code==='ELO_SYNC_CANCELLED');assert.equal(memory.settings.token,'');assert.equal(memory.files.size,0);assert.equal(memory.applied.length,0);
});
test('scope and own-only rules prevent private, revoked or disallowed media downloads',async()=>{
 const{memory,sync}=await fixture();memory.handler=async r=>{if(r.url.includes('/sync?'))return response({...page([{...message,chat_id:'private'},message,{...message,id:'m2',from_me:true,media_path:'media-own'}]),chats:[{chat_id:'approved',own_only:1,include_media:0}]});if(r.url.includes('/media/'))throw Error('must not download');return response({status:'connected'});};
 await sync.syncNow();assert.equal(memory.applied[0].messages.length,1);assert.equal(memory.applied[0].messages[0].id,'m2');assert.equal(memory.requests.filter(r=>r.url.includes('/media/')).length,0);assert.equal(memory.files.size,0);
});
