import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createApp} from './server.mjs';
function fixture(fields={}){return {event:'message_created',message_type:'incoming',private:false,account:{id:7001},inbox:{id:7017},conversation:{id:11,inbox_id:7017},id:1,content:'My payslip is missing eight hours',demo_locale:'en',...fields}}
async function stage(t,file){
 const server=createApp({file});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>server.listening?new Promise(r=>server.close(r)):undefined);
 return {close:()=>new Promise(r=>server.close(r)),call:async(path,body)=>{
  const r=await fetch('http://127.0.0.1:'+server.address().port+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  return [r.status,await r.json()];
 }};
}
test('ignores outgoing, private, delivery and wrong inbox/account fixtures',async t=>{
 const {call}=await stage(t);
 for(const fields of [{message_type:'outgoing'},{private:true},{event:'message_updated'},{inbox:{id:22}},{account:{id:44}},{conversation:{id:11,inbox_id:99}}]) assert.deepEqual(await call('/api/fixture',fixture(fields)),[202,{ignored:true}]);
 assert.equal((await call('/api/cases'))[1].length,0);
});
test('a committed case and replay key survive full server restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'fx-fixture-'));const file=join(dir,'t.sqlite');
 try{
  const a=await stage(t,file);const [,first]=await a.call('/api/fixture',fixture());await a.close();
  const b=await stage(t,file);const [status,replay]=await b.call('/api/fixture',fixture());
  assert.equal(status,200);assert.equal(replay.caseId,first.caseId);assert.equal(replay.duplicate,true);
  assert.equal((await b.call('/api/cases'))[1].length,1);await b.close();
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('claim holds FAQ for this thread only and leaves urgent messages routable',async t=>{
 const {call}=await stage(t);const [,first]=await call('/api/fixture',fixture());await call('/api/cases/'+first.caseId,{action:'claim'});
 const [,held]=await call('/api/fixture',fixture({id:2,content:'Where is my payslip?'}));assert.equal(held.kind,'held');assert.equal(held.caseId,first.caseId);
 const [,other]=await call('/api/fixture',fixture({id:3,conversation:{id:12,inbox_id:7017},content:'Where is my payslip?'}));assert.equal(other.kind,'faq');
 const [,urgent]=await call('/api/fixture',fixture({id:4,content:'Fire at housing'}));assert.equal(urgent.priority,'URGENT');
 await call('/api/cases/'+first.caseId,{action:'close',confirmed:true});
 const [,after]=await call('/api/fixture',fixture({id:5,content:'Where is my payslip?'}));assert.equal(after.kind,'faq');
});
test('attachment and unknown locale do not expose raw fields or use FAQ',async t=>{
 const {call}=await stage(t);
 const [,r]=await call('/api/fixture',fixture({content:null,attachments:[{data_url:'https://example.invalid/DO-NOT-STORE'}]}));assert.equal(r.route,'Restricted review');
 const [,other]=await call('/api/fixture',fixture({id:2,demo_locale:undefined,content:'Where is my payslip?'}));assert.equal(other.kind,'case');
 assert.ok(!JSON.stringify(await call('/api/cases')).includes('DO-NOT-STORE'));
});
