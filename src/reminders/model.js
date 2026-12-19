export const reminderColumns=['id','title','description','kind','due_at','end_at','repeat','priority','note_id','alarm','completed','steps','timezone','notified_at','created_at','updated_at','deleted','anchor_at'];
export const reminderSchema=`CREATE TABLE IF NOT EXISTS reminders(id TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'reminder',due_at INTEGER NOT NULL,end_at INTEGER,repeat TEXT NOT NULL DEFAULT 'none',priority TEXT NOT NULL DEFAULT 'normal',note_id TEXT REFERENCES notes(id),alarm INTEGER NOT NULL DEFAULT 1,completed INTEGER NOT NULL DEFAULT 0,steps TEXT NOT NULL DEFAULT '[]',timezone TEXT NOT NULL DEFAULT 'America/Fortaleza',notified_at INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0,anchor_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS reminders_due ON reminders(deleted,completed,alarm,due_at); CREATE INDEX IF NOT EXISTS reminders_calendar ON reminders(deleted,due_at);`;
const invalid=m=>{throw Object.assign(new Error(m),{status:400});};
export function validateReminder(input){
 if(typeof input.title!=='string'||!input.title.trim()||input.title.length>200)invalid('Dê um título ao compromisso (até 200 caracteres).');
 if(typeof input.description!=='string'||input.description.length>10000)invalid('Descrição inválida.');
 if(!['reminder','event'].includes(input.kind)||!['none','daily','weekly','monthly'].includes(input.repeat)||!['normal','high'].includes(input.priority))invalid('Tipo de lembrete inválido.');
 if(!Number.isSafeInteger(input.due_at)||input.due_at<0||input.due_at>4102444800000)invalid('Escolha uma data e horário válidos.');
 if(input.end_at!==null&&(!Number.isSafeInteger(input.end_at)||input.end_at<input.due_at||input.end_at-input.due_at>366*86400000))invalid('O fim precisa ser posterior ao início.');
 if(input.note_id!==null&&(typeof input.note_id!=='string'||input.note_id.length>100))invalid('Nota vinculada inválida.');
 if(typeof input.alarm!=='boolean'||typeof input.completed!=='boolean'||!Array.isArray(input.steps)||input.steps.length>100||input.steps.some(s=>!s||typeof s.text!=='string'||s.text.length>500||typeof s.done!=='boolean'))invalid('Tarefas do lembrete inválidas.');
 try{if(typeof input.timezone!=='string'||input.timezone.length>100)throw Error();new Intl.DateTimeFormat('en',{timeZone:input.timezone}).format(0);}catch{invalid('Fuso horário inválido.');}
 return input;
}
function parts(epoch,zone){const entries=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(epoch).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]);return Object.fromEntries(entries);}
function wallEpoch(p,zone){const desired=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);let guess=desired;const candidates=[];for(let i=0;i<4;i++){candidates.push(guess);const actual=parts(guess,zone);const delta=desired-Date.UTC(actual.year,actual.month-1,actual.day,actual.hour,actual.minute,actual.second);if(!delta)return guess;guess+=delta;}return Math.max(...candidates,guess);}
export function nextOccurrence(due,repeat,zone='America/Fortaleza',after=due,anchor=due){
 if(repeat==='none')return null;
 if(!['daily','weekly','monthly'].includes(repeat))invalid('Recorrência inválida.');
 after=Math.max(after,due);
 const base=parts(anchor,zone),a=parts(anchor,zone),end=parts(after,zone),step=repeat==='weekly'?7:1;
 let count=repeat==='monthly'?Math.max(1,(end.year-base.year)*12+end.month-base.month):Math.max(1,Math.floor((Date.UTC(end.year,end.month-1,end.day)-Date.UTC(base.year,base.month-1,base.day))/86400000/step));
 for(let i=0;i<4;i++,count++){
  let p={...base,hour:a.hour,minute:a.minute,second:a.second};
  if(repeat==='monthly'){const month=new Date(Date.UTC(base.year,base.month-1+count,1));p.year=month.getUTCFullYear();p.month=month.getUTCMonth()+1;p.day=Math.min(a.day,new Date(Date.UTC(p.year,p.month,0)).getUTCDate());}
  else{const day=new Date(Date.UTC(base.year,base.month-1,base.day+count*step));p.year=day.getUTCFullYear();p.month=day.getUTCMonth()+1;p.day=day.getUTCDate();}
  const candidate=wallEpoch(p,zone);if(candidate>after)return candidate;
 }
 invalid('Não foi possível calcular a próxima ocorrência.');
}
export function mapReminder(row){return row?{...row,alarm:!!row.alarm,completed:!!row.completed,deleted:!!row.deleted,steps:typeof row.steps==='string'?JSON.parse(row.steps):row.steps}:null;}
export function createReminderStore({query,run,atomic,uuid,now=Date.now}){
 const get=async id=>{const row=(await query('SELECT * FROM reminders WHERE id=? AND deleted=0',[id]))[0];if(!row)throw Object.assign(new Error('Lembrete não encontrado.'),{status:404});return mapReminder(row);};
 const bookNote=async n=>{if(n.note_id&&!(await query('SELECT id FROM notes WHERE id=?',[n.note_id])).length)invalid('A nota vinculada não está disponível.');};
 const persist=async n=>{validateReminder(n);await bookNote(n);const vals=reminderColumns.map(c=>c==='steps'?JSON.stringify(n[c]):['alarm','completed','deleted'].includes(c)?(n[c]?1:0):n[c]);await run('INSERT INTO reminders('+reminderColumns.join(',')+') VALUES('+vals.map(()=>'?').join(',')+') ON CONFLICT(id) DO UPDATE SET '+reminderColumns.filter(c=>c!=='id').map(c=>c+'=excluded.'+c).join(','),vals);return get(n.id);};
 const advance=(n,at)=>{const next=nextOccurrence(n.due_at,n.repeat,n.timezone,at,n.anchor_at);if(next===null)return{...n,completed:true,notified_at:at};return{...n,due_at:next,end_at:n.end_at===null?null:next+n.end_at-n.due_at,completed:false,notified_at:null,steps:n.steps.map(s=>({...s,done:false}))};};
 const store={
 get,
 async list(params={}){const where=['deleted=0'],values=[];if(params.from!==undefined&&params.from!==null){const f=Number(params.from);if(!Number.isFinite(f))invalid('Data inicial inválida.');where.push("(COALESCE(end_at,due_at)>=? OR(repeat!='none' AND completed=0))");values.push(f);}if(params.to!==undefined&&params.to!==null){const t=Number(params.to);if(!Number.isFinite(t))invalid('Data final inválida.');where.push('due_at<?');values.push(t);}if(params.status==='pending')where.push('completed=0');const reminders=(await query('SELECT * FROM reminders WHERE '+where.join(' AND ')+' ORDER BY due_at,id LIMIT 2000',values)).map(mapReminder);
 if(params.from===undefined&&params.to===undefined)return{reminders,occurrences:[]};
 const occurrences=[];const from=Number(params.from??0),to=Number(params.to??(now()+366*86400000));
 for(const r of reminders){let at=r.due_at;if(at<from&&r.repeat!=='none'&&!r.completed)at=nextOccurrence(at,r.repeat,r.timezone,from-1,r.anchor_at);for(let i=0;at!==null&&at<to&&i<366&&occurrences.length<2000;i++){if(at>=from||r.end_at!==null&&r.end_at>=from&&at===r.due_at)occurrences.push({...r,occurrence_at:at});if(r.repeat==='none'||r.completed)break;at=nextOccurrence(at,r.repeat,r.timezone,at,r.anchor_at);}}
 return{reminders,occurrences};},
 async create(data={}){if(!data||typeof data!=='object'||Array.isArray(data))invalid('Dados do lembrete inválidos.');const t=now(),n={id:uuid(),title:'',description:'',kind:'reminder',due_at:t,end_at:null,repeat:'none',priority:'normal',note_id:null,alarm:true,completed:false,steps:[],timezone:'America/Fortaleza',...Object.fromEntries(Object.entries(data).filter(([k])=>['title','description','kind','due_at','end_at','repeat','priority','note_id','alarm','completed','steps','timezone'].includes(k))),notified_at:null,created_at:t,updated_at:t,deleted:false};if(typeof n.title!=='string')invalid('Título inválido.');n.title=n.title.trim();n.anchor_at=n.due_at;return persist(n);},
 async update(id,data={}){if(!data||typeof data!=='object'||Array.isArray(data))invalid('Dados do lembrete inválidos.');const n=await get(id),change=Object.fromEntries(Object.entries(data).filter(([k])=>['title','description','kind','due_at','end_at','repeat','priority','note_id','alarm','completed','steps','timezone'].includes(k)));let next={...n,...change,updated_at:now()};if('due_at'in change||'repeat'in change||'timezone'in change){next.anchor_at=next.due_at;next.notified_at=null;}if(change.completed===false)next.notified_at=null;return persist(next);},
 async remove(id){await get(id);await run('UPDATE reminders SET deleted=1,updated_at=? WHERE id=?',[now(),id]);return{ok:true};},
 async due(){return{reminders:(await query('SELECT * FROM reminders WHERE deleted=0 AND completed=0 AND alarm=1 AND notified_at IS NULL AND due_at<=? ORDER BY due_at LIMIT 100',[now()])).map(mapReminder)};},
 async notified(id,expectedDue){const n=await get(id);if(expectedDue!==undefined&&expectedDue!==n.due_at){if(!(n.repeat!=='none'&&expectedDue>n.due_at&&expectedDue<=now()&&nextOccurrence(n.due_at,n.repeat,n.timezone,expectedDue-1,n.anchor_at)===expectedDue))return n;}if(n.completed||n.notified_at!==null||n.due_at>now()||!n.alarm)return n;const t=now();return persist({...n,...(n.repeat==='none'?{notified_at:t}:advance(n,t)),updated_at:t});},
 async complete(id,expectedDue){const n=await get(id),t=now();if(expectedDue!==undefined&&expectedDue!==n.due_at){if(n.repeat!=='none'&&expectedDue>=n.anchor_at&&expectedDue<n.due_at)return n;throw Object.assign(new Error('O lembrete foi alterado. Atualize a agenda.'),{status:409});}if(n.completed)return n;return persist({...advance(n,t),updated_at:t});},
 async snooze(id,minutes=10,expectedDue){if(!Number.isInteger(minutes)||minutes<1||minutes>10080)invalid('Adie entre 1 minuto e 7 dias.');const n=await get(id),due=Math.max(now(),expectedDue??n.due_at)+minutes*60000;if(expectedDue!==undefined&&expectedDue!==n.due_at){if(n.repeat!=='none'&&expectedDue>=n.anchor_at&&expectedDue<n.due_at){const t=now(),snoozeId='snooze-'+n.id+'-'+expectedDue;const existing=(await query('SELECT * FROM reminders WHERE id=? AND deleted=0',[snoozeId]))[0];if(existing)return mapReminder(existing);return persist({...n,id:snoozeId,repeat:'none',anchor_at:due,due_at:due,end_at:n.end_at===null?null:due+n.end_at-n.due_at,notified_at:null,created_at:t,updated_at:t,completed:false});}throw Object.assign(new Error('O lembrete foi alterado. Atualize a agenda.'),{status:409});}return persist({...n,due_at:due,end_at:n.end_at===null?null:due+n.end_at-n.due_at,completed:false,notified_at:null,updated_at:now()});}
 };
 // Serialize state transitions so acknowledgments cannot overwrite a simultaneous edit.
 let writes=Promise.resolve();
 for(const key of ['create','update','remove','notified','complete','snooze']){
  const operation=store[key];store[key]=(...args)=>{const task=writes.catch(()=>{}).then(()=>operation(...args));writes=task;return task;};
 }
 return store;
}
