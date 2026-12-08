import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createDeskStore } from './store.mjs';
import { normalizeFixture } from './channel-fixture.mjs';
const kb = JSON.parse(await readFile(new URL('./knowledge.json',import.meta.url), 'utf8'));
export function lookupFaq(registry,id,locale){
 if(registry.mode!=='synthetic-only')return null;
 const matches=registry.cards.filter(x=>x.id===id&&x.state==='approved-synthetic'&&x.allowedChannel==='local-demo');
 if(matches.length!==1)return null;
 const card=matches[0];
 return Object.hasOwn(card.answers,locale)&&typeof card.answers[locale]==='string'&&card.answers[locale].trim()?{answer:card.answers[locale],id:card.id,version:card.version}:null;
}
export function classify({text='',locale='en',attachment=false}) {
 const s=text.toLowerCase(); const issue=(route,priority,title,draft)=>({kind:'case',route,priority,title,draft});
 if (/fire|unsafe|injur|accident|danger|threat|ongeval|onveilig|uguns|bīstam/.test(s)) return issue('Safety escalation','URGENT','Possible safety concern','Use the approved urgent reporting route now. Do not wait for a chat reply.');
 if(attachment || /\b(?:bsn|iban|passport|password|diagnosis|medical|paspoort|wachtwoord)\b|\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/i.test(text.replace(/\s+/g,' '))) return issue('Restricted review','REVIEW','Sensitive input not retained','Please avoid sharing documents or sensitive details here. A person will direct you to the approved secure channel.');
 if (/\b(sick|illness|ziek|slims|slima)\b/.test(s)) return issue('Restricted review','REVIEW','Absence or wellbeing request','Please contact the approved staff channel. Do not send symptoms or medical details here.');
 if (/complain|harass|discrimin|unfair|klacht|pesten|sūdzīb/.test(s)) return issue('Restricted review','REVIEW','Worker concern','A person needs to review this. Please do not send sensitive details in this channel.');
 if (/transport|pickup|pick up|bus|ophalen|transports/.test(s)) return issue('Operations','REVIEW','Transport question','A coordinator will check this. If known, provide the pickup time without sharing personal details.');
 if (/payslip|pay slip|paid|payroll|salary|hours|loonstrook|salaris|uren|algas|stund/.test(s)) {
   if (/missing|wrong|incorrect|not paid|less|disput|fout|ontbre|niet betaald|kl[uū]d|tr[uū]kst|nav samaks/.test(s)) return issue('Payroll','REVIEW','Possible payroll discrepancy','Thanks for flagging this. Payroll needs to check it. Please provide only the pay period, not the payslip, ID or bank details.');
   if (/where|how (?:do|can)|waar|hoe kan|kur|kā var/.test(s) && /payslip|pay slip|loonstrook|algas lapiņ/.test(s)) {
    const hit=lookupFaq(kb,'FAQ-PAYSLIP-LOCATION',locale);
    if(hit)return {kind:'faq',route:'Worker FAQ',priority:'NORMAL',title:'Find a payslip',draft:hit.answer,faqId:hit.id,faqVersion:hit.version};
    return issue('Worker support','REVIEW','No approved answer','A person will check the correct instructions. Please do not send your payslip here.');
   }
   return issue('Payroll','REVIEW','Unclear payroll question','A person from Payroll can clarify. Share only the pay period if relevant.');
 }
 if (/housing|accommodation|key|huisvesting|sleutel|mājokl/.test(s)) return issue('Operations','REVIEW','Housing question','A coordinator will review this. If access or safety is affected, tell the coordinator promptly.');
 return issue('Worker support','REVIEW','Unrecognized request','A person will review your question. Please do not send documents or sensitive details here.');
}
export function createApp({file=':memory:'}={}){
 const store=createDeskStore(file);
 function json(res,status,body){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));}
 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://127.0.0.1');
   if(req.method==='GET' && url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"});return res.end(await readFile(new URL('./index.html',import.meta.url)));}
   if(req.method==='GET' && url.pathname==='/api/cases')return json(res,200,store.list());
   if(req.method!=='POST' || !/^\/api\/(intake|fixture|cases\/[0-9a-f-]+)$/.test(url.pathname))return json(res,404,{error:'Not found'});
   if(req.headers.origin && req.headers.origin!==('http://'+req.headers.host))return json(res,403,{error:'Origin not allowed'});
   if(!req.headers['content-type']?.startsWith('application/json'))return json(res,415,{error:'Use application/json'});
   let chunks=[], bytes=0; for await(const chunk of req){bytes+=chunk.length;if(bytes>4096)return json(res,413,{error:'Message too large'});chunks.push(chunk);}
   let input; try{input=JSON.parse(Buffer.concat(chunks).toString());}catch{return json(res,400,{error:'Invalid JSON'});}
   if(!input || typeof input!=='object' || Array.isArray(input))return json(res,400,{error:'Expected object'});
   if(url.pathname==='/api/intake'){
    const {id,text='',locale='en',attachment=false}=input;
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id)||typeof text!=='string'||text.length>500||(!text.trim()&&attachment!==true))return json(res,400,{error:'Use a demo ID and a message of 1–500 characters, or mark an attachment.'});
    return json(res,...store.intake({id:'local_'+id,text,locale,attachment:attachment===true},classify));
   }
   if(url.pathname==='/api/fixture'){
    let message;try{message=normalizeFixture(input);}catch{return json(res,400,{error:'Invalid synthetic fixture'});}
    if(!message)return json(res,202,{ignored:true});
    return json(res,...store.intake(message,classify));
   }
   return json(res,...store.act(url.pathname.split('/').pop(),input));
  }catch{return json(res,500,{error:'Pilot could not complete this action'});}
 });
 server.on('close',()=>store.close());
 return server;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 const port=Number(process.env.PORT||8787);createApp({file:process.env.DEMO_DB||'synthetic-pilot.sqlite'}).listen(port,'127.0.0.1',()=>console.log('Pilot running at http://127.0.0.1:'+port));
}
