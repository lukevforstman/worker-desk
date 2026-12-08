import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp,lookupFaq} from './server.mjs';
let server,base;
before(async()=>{server=createApp();await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port});
after(()=>new Promise(r=>server.close(r)));
async function call(path,body,headers={}) {const r=await fetch(base+path,body?{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)}:{headers});return [r.status,await r.json()]}
test('serves browser UI',async()=>{const r=await fetch(base);assert.equal(r.status,200);assert.match(await r.text(),/Office queue/)});
test('routine FAQ creates no case',async()=>{const [,r]=await call('/api/intake',{id:'a',text:'Where can I get my payslip?'});assert.equal(r.kind,'faq');assert.equal((await call('/api/cases'))[1].length,0)});
test('Dutch FAQ is localized',async()=>{const [,r]=await call('/api/intake',{id:'nl',text:'Waar vind ik mijn loonstrook?',locale:'nl'});assert.match(r.draft,/Demobeleid/)});
test('payroll dispute, dedupe, claim and confirmed closure',async()=>{const b={id:'b',text:'My payslip is missing eight hours'};const [status,r]=await call('/api/intake',b);assert.equal(status,201);assert.equal(r.route,'Payroll');const [,d]=await call('/api/intake',b);assert.equal(d.caseId,r.caseId);assert.equal(d.duplicate,true);assert.equal((await call('/api/cases'))[1].length,1);const p='/api/cases/'+r.caseId;assert.equal((await call(p,{action:'close',confirmed:true}))[0],409);assert.equal((await call(p,{action:'claim'}))[1].state,'In review');assert.equal((await call(p,{action:'close'}))[0],409);assert.equal((await call(p,{action:'close',confirmed:true}))[1].state,'Resolved')});
test('urgent takes precedence even with attachment',async()=>{const [,r]=await call('/api/intake',{id:'c',text:'Fire at housing',attachment:true});assert.equal(r.priority,'URGENT');assert.equal(r.route,'Safety escalation')});
test('sensitive and uploads go to restricted review without raw text',async()=>{const raw='passport DEMO-PRIVATE';const [,r]=await call('/api/intake',{id:'e',text:raw});assert.equal(r.route,'Restricted review');assert.ok(!JSON.stringify(await call('/api/cases')).includes(raw));const [,a]=await call('/api/intake',{id:'f',attachment:true});assert.equal(a.route,'Restricted review')});
test('unrecognized question goes to a human',async()=>{const [,r]=await call('/api/intake',{id:'g',text:'I need clarification'});assert.equal(r.route,'Worker support')});
test('invalid input and foreign origins rejected',async()=>{assert.equal((await call('/api/intake',{id:'x',text:''}))[0],400);assert.equal((await call('/api/intake',{id:'y',text:'hello'},{Origin:'https://example.com'}))[0],403)});

test('simultaneous events stay separate and repeated delivery creates one case',async()=>{
 const batch=[{id:'p1',text:'My payslip is missing hours'},{id:'p2',text:'My pickup is late'},{id:'p1',text:'My payslip is missing hours'},{id:'p3',text:'Waar vind ik mijn loonstrook?',locale:'nl'}];
 const out=await Promise.all(batch.map(x=>call('/api/intake',x)));
 assert.equal(out[0][1].caseId,out[2][1].caseId);
 assert.notEqual(out[0][1].caseId,out[1][1].caseId);
 assert.equal(out[1][1].route,'Operations');assert.equal(out[3][1].faqId,'FAQ-PAYSLIP-LOCATION');
});
test('unapproved, missing-language and multiple active cards fail closed',()=>{
 const card={id:'a',state:'draft',allowedChannel:'local-demo',answers:{en:'Never display'}};
 const reg={mode:'synthetic-only',cards:[card]};
 assert.equal(lookupFaq(reg,'a','en'),null);
 card.state='approved-synthetic';
 assert.equal(lookupFaq(reg,'a','de'),null);
 assert.ok(lookupFaq(reg,'a','en'));
 reg.cards.push({...card});assert.equal(lookupFaq(reg,'a','en'),null);
});
test('uncertain housing policy and sickness are not answered as FAQ',async()=>{
 const res=await Promise.all([call('/api/intake',{id:'h',text:'When do I get housing?'}),call('/api/intake',{id:'s',text:'I am sick today'})]);
 assert.equal(res[0][1].kind,'case');assert.equal(res[1][1].route,'Restricted review');
});
