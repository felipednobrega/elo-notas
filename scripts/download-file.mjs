import {createWriteStream} from 'node:fs';
import {mkdir,rename,unlink} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {Readable,Transform} from 'node:stream';
import {createHash} from 'node:crypto';
import {resolve,dirname,sep} from 'node:path';
const [url,destination,expected,algorithm='SHA256']=process.argv.slice(2);
const target=resolve(destination),root=resolve('.tools')+sep;
if(!target.startsWith(root))throw Error('Downloads must stay in workspace .tools');
await mkdir(dirname(target),{recursive:true});
const response=await fetch(url,{signal:AbortSignal.timeout(600000)});
if(!response.ok)throw Error('Download HTTP '+response.status);
const hash=createHash(algorithm.toLowerCase());let bytes=0,last=Date.now();
const meter=new Transform({transform(chunk,encoding,callback){hash.update(chunk);bytes+=chunk.length;if(Date.now()-last>5000){console.log('Downloaded '+Math.round(bytes/1024/1024)+' MB');last=Date.now();}callback(null,chunk);}});
await pipeline(Readable.fromWeb(response.body),meter,createWriteStream(target+'.part'));
if(hash.digest('hex').toLowerCase()!==expected.toLowerCase()){await unlink(target+'.part');throw Error('Download checksum mismatch');}
await rename(target+'.part',target);console.log('Verified download: '+Math.round(bytes/1024/1024)+' MB');
