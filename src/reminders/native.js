import { nextOccurrence } from './model.js';
let notifications;
async function plugin(){return notifications||=(await import('@capacitor/local-notifications')).LocalNotifications;}
export async function getReminderPermission(){return(await plugin()).checkPermissions();}
export async function requestReminderPermission(){return(await plugin()).requestPermissions();}
function notificationId(id,at){let value=2166136261;for(const ch of id+':'+at){value=Math.imul(value^ch.charCodeAt(0),16777619);}return(value>>>0)%2147483646+1;}
let queue=Promise.resolve();
export function syncReminderNotifications(reminders,{requestPermission=false}={}){
 const task=queue.catch(()=>{}).then(async()=>{
  const local=await plugin();const permission=await(requestPermission?local.requestPermissions():local.checkPermissions());
  if(permission.display!=='granted')return{enabled:false,scheduled:0,permission:permission.display};
  const candidates=[],now=Date.now();
  for(const r of reminders){if(!r.alarm||r.completed||r.deleted||r.notified_at&&r.repeat==='none')continue;let at=r.due_at;
   if(at<=now){if(r.repeat==='none')continue;at=nextOccurrence(at,r.repeat,r.timezone,now,r.anchor_at||r.due_at);}
   for(let i=0;i<(r.repeat==='none'?1:8)&&at;i++){candidates.push({r,at});at=nextOccurrence(at,r.repeat,r.timezone,at,r.anchor_at||r.due_at);}
  }
  const chosen=candidates.sort((a,b)=>a.at-b.at).slice(0,64),ids=new Set();
  const desired=chosen.map(({r,at})=>{let id=notificationId(r.id,at);while(ids.has(id))id=id===2147483646?1:id+1;ids.add(id);return{id,title:r.title,body:r.description||'Seu lembrete do Elo',isExactNotification:false,schedule:{at:new Date(at),allowWhileIdle:false},extra:{eloReminderId:r.id,occurrenceAt:at}};});
  const pending=await local.getPending();const stale=pending.notifications.filter(n=>n.extra?.eloReminderId&&!ids.has(n.id));if(stale.length)await local.cancel({notifications:stale.map(n=>({id:n.id}))});
  if(desired.length)await local.schedule({notifications:desired});
  return{enabled:true,scheduled:desired.length,permission:'granted'};
 });queue=task;return task;
}

export async function listenReminderNotifications(handler){
 const local=await plugin(),handles=[];
 const deliver=(type,notification)=>{const extra=notification?.extra;if(extra?.eloReminderId&&Number.isSafeInteger(extra.occurrenceAt))Promise.resolve(handler({type,id:extra.eloReminderId,due_at:extra.occurrenceAt})).catch(()=>{});};
 handles.push(await local.addListener('localNotificationReceived',notification=>deliver('received',notification)));
 handles.push(await local.addListener('localNotificationActionPerformed',event=>deliver('action',event.notification)));
 try{const delivered=await local.getDeliveredNotifications();for(const notification of delivered.notifications||[])deliver('received',notification);}catch{}
 return()=>{for(const h of handles)h.remove();};
}
