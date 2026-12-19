import test from 'node:test';
import assert from 'node:assert/strict';
import {errorMessage,withDeadline,startupStep,getStartupPhase} from '../src/mobile/startup.js';

test('a native bridge that never replies produces a bounded, readable startup failure',async()=>{
 await assert.rejects(withDeadline(()=>new Promise(()=>{}),'Abrindo suas notas',15),error=>{
  assert.equal(error.code,'ELO_STARTUP_TIMEOUT');
  assert.match(error.message,/Abrindo suas notas/);
  assert.match(error.message,/não foram apagadas/);
  return true;
 });
});

test('startup preserves native string errors and reports the current phase',async()=>{
 assert.equal(errorMessage('native string rejection'),'native string rejection');
 assert.equal(errorMessage(new Error('bridge failure')),'bridge failure');
 assert.match(errorMessage(undefined),/Reabra/);
 assert.equal(await startupStep('Lendo suas notas',async()=>42),42);
 assert.equal(getStartupPhase(),'Lendo suas notas');
 await assert.rejects(withDeadline(()=>Promise.reject('native rejection'),'phase',100),error=>error==='native rejection');
});
