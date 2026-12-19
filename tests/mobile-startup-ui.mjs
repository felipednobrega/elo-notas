import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {dirname,resolve,extname} from 'node:path';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
const require=createRequire(import.meta.url);
const puppeteer=require(require.resolve('puppeteer',{paths:[dirname(require.resolve('whatsapp-web.js'))]}));
const db=new DatabaseSync(':memory:');
const server=createServer(async(req,res)=>{
 try{
  const path=resolve('dist','.'+new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html'));
  if(!path.startsWith(resolve('dist')+'/')&&!path.startsWith(resolve('dist')+'\\'))throw Error('path');
  const data=await readFile(path);res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(path)]||'application/octet-stream');res.end(data);
 }catch{res.statusCode=404;res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let browser;const results=[];
try{
 browser=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--no-first-run','--disable-gpu']});
 for(const scenario of ['notifications-hung','database-hung','native-string-error']){
  const page=await browser.newPage();await page.setViewport({width:390,height:844,deviceScaleFactor:1});
  await page.exposeFunction('eloNativeCall',async(plugin,method,o={})=>{
   if(plugin!=='CapacitorSQLite')return{};
   const s=o.statement,v=o.values||[];
   if(method==='checkConnectionsConsistency')return{result:true};
   if(['open','close','createConnection','closeConnection'].includes(method))return{};
   if(method==='beginTransaction'){db.exec('BEGIN');return{};}
   if(method==='commitTransaction'){db.exec('COMMIT');return{};}
   if(method==='rollbackTransaction'){db.exec('ROLLBACK');return{};}
   if(method==='query')return{values:db.prepare(s).all(...v)};
   if(method==='run'){const r=db.prepare(s).run(...v);return{changes:{changes:Number(r.changes)}};}
   if(method==='execute'){
    for(const statement of o.statements.split(';').map(s=>s.trim()).filter(Boolean)){
     assert.equal(db.prepare(statement).columns().length,0);db.exec(statement);
    }return{changes:{changes:0}};
   }
   throw Error('Unexpected native call '+method);
  });
  await page.evaluateOnNewDocument(scenario=>{
   window.androidBridge={};
   const headers={CapacitorSQLite:['checkConnectionsConsistency','open','close','createConnection','closeConnection','beginTransaction','commitTransaction','rollbackTransaction','query','run','execute'],LocalNotifications:['checkPermissions','getDeliveredNotifications','getPending','schedule','cancel','addListener','removeListener']};
   if(scenario!=='notifications-hung'){
    const original=setTimeout;window.setTimeout=(fn,ms,...args)=>original(fn,ms===15000?50:ms===30000?150:ms,...args);
   }
   window.Capacitor={
    PluginHeaders:Object.entries(headers).map(([name,methods])=>({name,methods:methods.map(name=>({name,rtype:name==='addListener'?'callback':'promise'}))})),
    nativeCallback:()=>Promise.resolve('listener'),convertFileSrc:path=>path,
    nativePromise:(plugin,method,o)=>{
     if(plugin==='LocalNotifications'){
      if(method==='checkPermissions')return new Promise(()=>{});
      return Promise.resolve({notifications:[]});
     }
     if(method==='open'&&scenario==='database-hung')return new Promise(()=>{});
     if(method==='open'&&scenario==='native-string-error')return Promise.reject('Native startup rejected as a string');
     return window.eloNativeCall(plugin,method,o);
    }
   };
  },scenario);
  await page.goto(origin,{waitUntil:'networkidle0'});
  if(scenario==='notifications-hung'){
   await page.waitForFunction(()=>document.body.textContent.includes('Todas as notas'),{timeout:5000});
   await page.click('.new-wrapper > button');await page.click('.dropdown button');
   await page.waitForSelector('.editor-title');await page.click('.editor-title',{clickCount:3});await page.keyboard.press('Backspace');await page.type('.editor-title','Nota offline disponível');
   await page.exposeFunction('eloTestNoteSaved',()=>db.prepare('SELECT title FROM notes LIMIT 1').get()?.title==='Nota offline disponível');
   await page.waitForFunction(async()=>await window.eloTestNoteSaved());
   await page.click('.modal > header button');
   await page.waitForFunction(()=>document.body.textContent.includes('Nota offline disponível'));
   await page.reload({waitUntil:'networkidle0'});
   await page.waitForFunction(()=>document.body.textContent.includes('Nota offline disponível'));
  }else{
   await page.waitForSelector('[role="alert"]',{timeout:5000});
   const message=await page.$eval('[role="alert"]',el=>el.textContent);
   assert.match(message,scenario==='database-hung'?/Abrindo suas notas/:/Native startup rejected as a string/);
   assert.equal(await page.$('.app-loading .spin'),null);
   assert.ok((await page.$eval('.app-loading',el=>el.textContent)).includes('Reabrir aplicativo'));
   assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n,1);
  }
  await mkdir('test-results',{recursive:true});await page.screenshot({path:'test-results/startup-'+scenario+'.png'});
  results.push({scenario,passed:true});await page.close();
 }
 await writeFile('test-results/mobile-startup-ui.json',JSON.stringify({scope:'React UI, mobile viewport, native Capacitor bridge simulated, real SQLite; not a physical Android device',results},null,2));
 console.log(results);
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));db.close();}
