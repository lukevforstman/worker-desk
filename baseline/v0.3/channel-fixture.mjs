const numberId=x=>Number.isSafeInteger(x)&&x>0;
export const PILOT_ALLOWLIST=Object.freeze({account:7001,inbox:7017});
// Offline only. Do not mount this as a provider-facing webhook.
export function normalizeFixture(e){
 if(!e||typeof e!=='object'||Array.isArray(e))throw Error('Invalid event');
 if(e.event!=='message_created'||!['incoming',0].includes(e.message_type)||e.private!==false)return null;
 const {account,inbox,conversation,id}=e;
 if(account?.id!==PILOT_ALLOWLIST.account||inbox?.id!==PILOT_ALLOWLIST.inbox||conversation?.inbox_id!==PILOT_ALLOWLIST.inbox)return null;
 if(!numberId(id)||!numberId(conversation?.id))throw Error('Invalid fixture IDs');
 const attachment=Array.isArray(e.attachments)&&e.attachments.length>0;
 if(e.content!=null&&typeof e.content!=='string')throw Error('Invalid content');
 const text=e.content??'';
 if(text.length>500||(!text.trim()&&!attachment))throw Error('Invalid fixture message');
 return {id:'cw_'+account.id+'_'+inbox.id+'_'+id,thread:'cw_'+account.id+'_'+inbox.id+'_'+conversation.id,text,attachment,locale:e.demo_locale??'unknown'};
}
