import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import express from 'express';
import {installProfileRoutes} from '../server/profile-store.js';
import {validateProfile,emptyProfile} from '../src/profile/model.js';
test('profile validates optional email and raster photo; never accepts executable image content',()=>{
 assert.equal(validateProfile({...emptyProfile(),name:' Felipe ',nickname:'Fê'}).name,'Felipe');
 assert.throws(()=>validateProfile({...emptyProfile(),email:'sem arroba'}),/e-mail/);
 assert.throws(()=>validateProfile({...emptyProfile(),photo:'data:image/svg+xml;base64,PHN2Zz4='}),/foto/);
 assert.throws(()=>validateProfile({...emptyProfile(),nickname:'x'.repeat(41)}),/inválido/);
});
test('profile persists name, nickname, email and photo without creating an authenticated account',async()=>{
 const db=new DatabaseSync(':memory:'),app=express();app.use(express.json());installProfileRoutes(app,db,()=>{});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const origin='http://127.0.0.1:'+server.address().port;
 try{const initial=await(await fetch(origin+'/api/profile')).json();assert.equal(initial.name,'');const photo='data:image/png;base64,iVBORw0KGgo=';
 let r=await fetch(origin+'/api/profile',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Felipe',nickname:'Fê',email:'felipe@example.com',photo,verified:true})});assert.equal(r.status,200);let saved=await r.json();assert.equal(saved.nickname,'Fê');assert.equal(saved.photo,photo);assert.equal(saved.verified,undefined);
 r=await fetch(origin+'/api/profile',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({nickname:'Outro apelido'})});assert.equal((await r.json()).name,'Felipe');
 r=await fetch(origin+'/api/profile',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'invalid'})});assert.equal(r.status,400);assert.equal(db.prepare('SELECT email FROM user_profile').get().email,'felipe@example.com');
 }finally{await new Promise(r=>server.close(r));db.close();}
});
