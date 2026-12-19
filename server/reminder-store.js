import { randomUUID } from 'node:crypto';
import { createReminderStore, reminderSchema } from '../src/reminders/model.js';
export * from '../src/reminders/model.js';
export function installReminderRoutes(app,db,emit){
 db.exec(reminderSchema);
 const store=createReminderStore({query:async(sql,values=[])=>db.prepare(sql).all(...values),run:async(sql,values=[])=>db.prepare(sql).run(...values),uuid:randomUUID});
 const changed=()=>emit('changed',{reason:'reminders'});
 app.get('/api/reminders/due',async(_req,res)=>res.json(await store.due()));
 app.get('/api/reminders',async(req,res)=>res.json(await store.list(req.query)));
 app.post('/api/reminders',async(req,res)=>{const r=await store.create(req.body);changed();res.status(201).json(r);});
 app.get('/api/reminders/:id',async(req,res)=>res.json(await store.get(req.params.id)));
 app.patch('/api/reminders/:id',async(req,res)=>{const r=await store.update(req.params.id,req.body);changed();res.json(r);});
 app.delete('/api/reminders/:id',async(req,res)=>{const r=await store.remove(req.params.id);changed();res.json(r);});
 for(const action of ['complete','notified','snooze'])app.post('/api/reminders/:id/'+action,async(req,res)=>{const r=await store[action](req.params.id,...(action==='snooze'?[req.body?.minutes??10,req.body?.due_at]:[req.body?.due_at]));changed();res.json(r);});
 return store;
}
