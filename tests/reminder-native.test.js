import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
let permission='denied',requests=0,scheduled=[],cancelled=[],listeners={},removed=0;
const foreign={id:17,extra:{otherAppFeature:true}},old={id:18,extra:{eloReminderId:'old'}};
globalThis.__eloNotificationTest={
 async checkPermissions(){return{display:permission};},async requestPermissions(){requests++;permission='granted';return{display:permission};},
 async getPending(){return{notifications:[foreign,old]};},async cancel({notifications}){cancelled.push(...notifications);},async schedule({notifications}){scheduled.push(...notifications);},
 async addListener(name,callback){listeners[name]=callback;return{remove(){removed++;}};},async getDeliveredNotifications(){return{notifications:[]};}
};
let source=readFileSync(new URL('../src/reminders/native.js',import.meta.url),'utf8').replace("from './model.js'","from '"+new URL('../src/reminders/model.js',import.meta.url).href+"'").replace("(await import('@capacitor/local-notifications')).LocalNotifications","globalThis.__eloNotificationTest");
const native=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const reminder=(id,at=Date.now()+60000)=>({id,title:'Teste '+id,description:'Offline',due_at:at,anchor_at:at,alarm:true,completed:false,deleted:false,notified_at:null,repeat:'none',timezone:'America/Fortaleza'});
test('native scheduling does not request permission until explicit action and keeps bounded inexact notices',async()=>{
 let r=await native.syncReminderNotifications([reminder('denied')]);assert.equal(r.enabled,false);assert.equal(requests,0);assert.equal(scheduled.length,0);
 await native.requestReminderPermission();assert.equal(requests,1);
 const now=Date.now();r=await native.syncReminderNotifications(Array.from({length:90},(_,i)=>reminder('id-'+i,now+60000+i*1000)));
 assert.equal(r.scheduled,64);assert.equal(scheduled.length,64);assert.equal(new Set(scheduled.map(x=>x.id)).size,64);assert.ok(scheduled.every(n=>n.isExactNotification===false&&n.schedule.at instanceof Date));assert.deepEqual(cancelled,[{id:18}]);assert.ok(!cancelled.some(n=>n.id===17));assert.equal(requests,1);
 scheduled=[];const daily={...reminder('daily'),repeat:'daily'};r=await native.syncReminderNotifications([daily]);assert.equal(r.scheduled,8);assert.equal(scheduled.length,8);
});
test('native notification callbacks preserve occurrence identity and unsubscribe',async()=>{
 const events=[];const cleanup=await native.listenReminderNotifications(e=>events.push(e));const notification={extra:{eloReminderId:'expected',occurrenceAt:123}};
 listeners.localNotificationReceived(notification);listeners.localNotificationActionPerformed({notification});await new Promise(r=>setImmediate(r));assert.deepEqual(events,[{type:'received',id:'expected',due_at:123},{type:'action',id:'expected',due_at:123}]);cleanup();assert.equal(removed,2);
});
