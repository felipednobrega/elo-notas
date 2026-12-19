import {profileSchema,validateProfile,emptyProfile} from '../src/profile/model.js';
export function installProfileRoutes(app,db,emit){
 db.exec(profileSchema);
 app.get('/api/profile',(_req,res)=>res.json(db.prepare("SELECT * FROM user_profile WHERE id='local'").get()||emptyProfile()));
 app.patch('/api/profile',(req,res)=>{
  try{const old=db.prepare("SELECT * FROM user_profile WHERE id='local'").get()||emptyProfile();const fields=Object.fromEntries(Object.entries(req.body||{}).filter(([key])=>['name','nickname','email','photo'].includes(key)));const p=validateProfile({...old,...fields});db.prepare("INSERT INTO user_profile VALUES('local',?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,nickname=excluded.nickname,email=excluded.email,photo=excluded.photo,updated_at=excluded.updated_at").run(p.name,p.nickname,p.email,p.photo,Date.now());emit('changed',{reason:'profile'});res.json(db.prepare("SELECT * FROM user_profile WHERE id='local'").get());}catch(error){res.status(400).json({error:error.message});}
 });
}
