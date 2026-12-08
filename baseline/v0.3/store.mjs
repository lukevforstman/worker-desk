import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
export function createDeskStore(file=':memory:'){
 const db=new DatabaseSync(file);
 db.exec(`PRAGMA busy_timeout=1000;
 CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, result TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS cases(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, thread TEXT, record TEXT NOT NULL);`);
 const get=db.prepare('SELECT result FROM events WHERE id=?');
 const list=db.prepare('SELECT record FROM cases ORDER BY seq DESC');
 const own=db.prepare("SELECT id FROM cases WHERE thread=? AND json_extract(record, '$.state')='In review' ORDER BY seq DESC LIMIT 1");
 const add=db.prepare('INSERT INTO cases(id,thread,record) VALUES(?,?,?)');
 const save=db.prepare('INSERT INTO events VALUES(?,?)');
 const one=db.prepare('SELECT record FROM cases WHERE id=?');
 const update=db.prepare('UPDATE cases SET record=? WHERE id=?');
 const count=db.prepare('SELECT count(*) AS n FROM events');
 function tx(fn){db.exec('BEGIN IMMEDIATE');try{const out=fn();db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}
 return {list:()=>list.all().map(x=>JSON.parse(x.record)),
 intake(input,classify){return tx(()=>{
  const prior=get.get(input.id);
  if(prior)return [200,{...JSON.parse(prior.result),duplicate:true}];
  if(count.get().n>=500)return [429,{error:'Synthetic demo capacity reached.'}];
  let result=classify(input);
  const takeover=input.thread&&own.get(input.thread);
  if(takeover && result.kind==='faq')result={kind:'held',route:'Human takeover',priority:'REVIEW',title:'Staff already reviewing',draft:'No automated reply. Staff can follow up.',caseId:takeover.id};
  if(result.kind==='case'){
   const rec={id:randomUUID(),title:result.title,route:result.route,priority:result.priority,draft:result.draft,state:'Open',created:new Date().toISOString()};
   add.run(rec.id,input.thread??null,JSON.stringify(rec));result.caseId=rec.id;
  }
  save.run(input.id,JSON.stringify(result));return [201,result];
 });},
 act(id,input){return tx(()=>{
  const row=one.get(id);if(!row)return [404,{error:'Case not found'}];
  const r=JSON.parse(row.record);
  if(input.action==='claim'&&r.state==='Open'){r.state='In review';r.owner='Demo desk operator';}
  else if(input.action==='close'&&r.state==='In review'&&input.confirmed===true)r.state='Resolved';
  else return [409,{error:'Claim before resolving, and confirm the worker outcome.'}];
  update.run(JSON.stringify(r),id);return [200,r];
 });},
 close:()=>db.close()};
}
