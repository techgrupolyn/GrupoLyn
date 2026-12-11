import {test} from 'node:test';import assert from 'node:assert/strict';import express from 'express';import {once} from 'node:events';
import {configureAiPrivacy} from './telegram-ai-privacy.ts';
import {processTelegramResponses,parseResponseOutput,registerTelegramResponseProcessing} from './telegram-response-processing.ts';
const group='a'.repeat(8)+'-1111-4111-8111-'+'b'.repeat(12),row={id:'central:1',texto:'Necesito revisar las medidas. Cliente Persona Ficticia, prueba@example.com, teléfono +58 424 1112233',tipo:'text',autor_tipo:'cliente',telegram_message_id:1,telegram_update_id:7,timestamp:'2026-11-26T12:00:00Z',club_group_id:group};
const issue={messageId:'1',topic:'Medidas',priority:'pendiente',needsResponse:true,primaryRole:'interiorista',supportRoles:['pmc']};
function fixture(){const audits:any[]=[],calls:any[]=[];configureAiPrivacy({enabled:()=>true,secret:'synthetic-response-privacy-secret-long-enough',loadPeople:async()=>[{id:'fixture',name:'Persona Ficticia'}],audit:async a=>{audits.push(a);}});
 const deps={pool:{query:async(sql:string)=>sql.includes('from mensajes')?{rows:[row]}:{rows:[{id:'general'},{id:'interiorista'},{id:'director'}]}},resolveSpecialist:(id:string)=>['general','interiorista','director'].includes(id)?{id,modelo:'flash',system_prompt:'Usa solo hechos.'}:undefined,
 callAgent:async(prompt:string,model:any,system:string)=>{calls.push({prompt,system});return{text:JSON.stringify({issues:[issue]}),provider:'gemini',model:'synthetic',fallback:false};}};
 return{deps,audits,calls};
}
const request={mode:'classify',chatId:'telegram:44::-100123',groupId:group,messages:[{messageId:1,updateId:7}]};
test('classification reuses active specialists, masks full context and audits before calling model',async()=>{
 const f=fixture();const result:any=await processTelegramResponses(f.deps,request);assert.equal(result.issues[0].priority,'pendiente');assert.ok(result.issues[0].sourceExcerpt);
 assert.equal(f.calls.length,1);for(const raw of ['Persona Ficticia','prueba@example.com','424 1112233'])assert.ok(!f.calls[0].prompt.includes(raw));
 assert.ok(f.calls[0].system.includes('Nunca envíes'));assert.ok(f.audits.length>=2);
});
test('metadata contains only provenance and never invokes AI; stale references and disabled scopes fail closed',async()=>{
 const f=fixture();const result:any=await processTelegramResponses(f.deps,{...request,mode:'metadata',messages:[]});assert.equal(result.messages.length,1);assert.ok(!JSON.stringify(result).includes('texto'));assert.equal(f.calls.length,0);
 await assert.rejects(processTelegramResponses(f.deps,{...request,messages:[{messageId:1,updateId:6}]}),/context_changed/);
 await assert.rejects(processTelegramResponses({...f.deps,pool:{query:async()=>({rows:[]})}},request),/context_denied/);
});
test('authorized empty groups have an empty inbox; disabled targets remain denied',async()=>{
 const f=fixture();let allowed=true;
 const deps={...f.deps,pool:{query:async(sql:string)=>sql.includes('from mensajes')?{rows:[]}:{rows:[{allowed}]}}};
 const body={...request,mode:'metadata',messages:[]};
 assert.deepEqual(await processTelegramResponses(deps,body),{messages:[]});assert.equal(f.calls.length,0);
 allowed=false;await assert.rejects(processTelegramResponses(deps,body),/context_denied/);
});
test('strict output rejects missing IDs, invented roles, priority contradictions and non-JSON',()=>{
 for(const candidate of [{issues:[]},{issues:[{...issue,messageId:'2'}]},{issues:[{...issue,primaryRole:'CEO'}]},{issues:[{...issue,needsResponse:false}]},{issues:[issue,issue]}])assert.throws(()=>parseResponseOutput(JSON.stringify(candidate),'classify',['1']));
 assert.throws(()=>parseResponseOutput('no JSON','draft',['1']));assert.throws(()=>parseResponseOutput('{"text":""}','draft',['1']));
});
test('draft incorporates only configured primary/support roles and masks regeneration instruction',async()=>{
 const f=fixture();f.deps.callAgent=async(prompt,model,system)=>{f.calls.push({prompt,system});return{text:'{"text":"¿Puedes confirmar la medida del hueco?"}',provider:'gemini',model:'synthetic',fallback:false};};
 const result:any=await processTelegramResponses(f.deps,{...request,mode:'draft',primaryRole:'interiorista',supportRoles:['pmc'],instructions:'Más breve. Enviar a prueba@example.com'});
 assert.equal(result.text,'¿Puedes confirmar la medida del hueco?');assert.ok(!f.calls[0].prompt.includes('prueba@example.com'));assert.ok(f.calls[0].system.includes('Apoyo del especialista existente'));
 await assert.rejects(processTelegramResponses(f.deps,{...request,mode:'draft',primaryRole:'inventado',supportRoles:[]}),/invalid_response_request/);
});
test('fallback and privacy audit failures never become valid drafts',async()=>{
 const f=fixture();await assert.rejects(processTelegramResponses({...f.deps,callAgent:async()=>({text:'{"text":"Respuesta"}',provider:'local',model:'fixture',fallback:true})},{...request,mode:'draft',primaryRole:'interiorista',supportRoles:[]}),/not_executed/);
 configureAiPrivacy({enabled:()=>true,secret:'synthetic-response-privacy-secret-long-enough',loadPeople:async()=>[],audit:async()=>{throw Error('audit unavailable');}});
 await assert.rejects(processTelegramResponses(f.deps,request));assert.equal(f.calls.length,0);
});
test('server token required, no browser-origin requests and no cookie/session privilege bypass',async()=>{
 const f=fixture(),app=express();app.use(express.json());registerTelegramResponseProcessing(app,{...f.deps,token:async()=>'s'.repeat(50)});
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const port=(server.address() as any).port,url='http://127.0.0.1:'+port+'/api/telegram/response-processing';
 try{
  for(const headers of [{},{authorization:'Bearer wrong'},{authorization:'Bearer '+'s'.repeat(50),origin:'https://club-lyn.grupolyn.com'}]){const res=await fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(request)});assert.equal(res.status,403);}
  const res=await fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+'s'.repeat(50)},body:JSON.stringify({...request,mode:'metadata',messages:[]})});assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('metadata paginates beyond a thousand messages and hashes enriched content without calling AI',async()=>{
 const f=fixture(),rows=Array.from({length:1200},(_,n)=>({...row,id:'central:'+n,telegram_message_id:n+1,telegram_update_id:n+1})),queries:string[]=[];
 const deps={...f.deps,pool:{query:async(sql:string,args:any[]=[])=>{queries.push(sql);return{rows:rows.filter(r=>r.telegram_message_id>Number(args.at(-1))).slice(0,1001)};}}};
 const first:any=await processTelegramResponses(deps,{...request,mode:'metadata',messages:[]});assert.equal(first.messages.length,1000);assert.equal(first.nextCursor,'1000');assert.match(first.messages[0].contentHash,/^[a-f0-9]{64}$/);
 const second:any=await processTelegramResponses(deps,{...request,mode:'metadata',messages:[],cursor:first.nextCursor});assert.equal(second.messages.length,200);assert.equal(second.nextCursor,undefined);assert.equal(f.calls.length,0);assert.ok(queries.every(q=>q.includes('where telegram_message_id>')));
 await assert.rejects(processTelegramResponses(deps,{...request,mode:'metadata',messages:[],cursor:'0;drop'}),/invalid_response_cursor/);
});
test('subcontract context uses its own authorized target and no invented work or client',async()=>{
 const f=fixture();let query='',params:any[]=[];const deps={...f.deps,pool:{query:async(sql:string,args:any[]=[])=>{query=sql;params=args;return{rows:[{...row,autor_tipo:'subcontrata'}]};}}};
 const value:any=await processTelegramResponses(deps,{...request,mode:'preview',messages:[],groupType:'subcontrata',subcontractorId:group});
 assert.equal(value.messages.length,1);assert.ok(query.includes('telegram_subcontract_response_ready'));assert.ok(!query.includes('join proyectos'));assert.equal(params[4],group);assert.ok(!params.includes('fake-project'));
});

test('catalog and generation reuse all active registered specialists, including general, budgets and configured additions',async()=>{
 const f=fixture(),active=[{id:'general'},{id:'presupuestos'},{id:'obra_17'}];const deps={...f.deps,pool:{query:async(sql:string)=>sql.includes('from mensajes')?{rows:[row]}:{rows:active}},resolveSpecialist:(id:string)=>active.some(s=>s.id===id)?{id,nombre:'Registro '+id,modelo:'flash',system_prompt:'Prompt maestro existente '+id}:undefined,callAgent:async(prompt:string,model:any,system:string)=>{f.calls.push({prompt,system});return{text:'{"text":"Consulta económica pendiente de revisión"}',provider:'gemini',model:'synthetic',fallback:false};}};
 const catalog:any=await processTelegramResponses(deps,{...request,mode:'catalog',messages:[]});assert.deepEqual(catalog.specialists.map((s:any)=>s.id),active.map(s=>s.id));assert.equal(f.calls.length,0);
 const draft:any=await processTelegramResponses(deps,{...request,mode:'draft',primaryRole:'presupuestos',supportRoles:['obra_17']});assert.ok(draft.text);assert.match(f.calls[0].system,/Prompt maestro existente presupuestos/);assert.match(f.calls[0].system,/Prompt maestro existente obra_17/);
 await assert.rejects(processTelegramResponses(deps,{...request,mode:'draft',primaryRole:'inactivo',supportRoles:[]}),/invalid_response_request/);
});


test('bandeja v2 reserves urgency for the customer and rejects extra model decisions',async()=>{
 const {deps}=fixture();
 const classified={messageId:'1',topic:'Medidas',category:'obra',confidence:.91,primaryRole:'pmc'};
 const agent=(item:any)=>async()=>({text:JSON.stringify({issues:[item]}),provider:'gemini',model:'fixture',fallback:false});
 const result=await processTelegramResponses({...deps,callAgent:agent(classified)},{...request,contract:'inbox-v2'});
 assert.equal(result.issues[0].priority,'pendiente');
 assert.equal(result.issues[0].category,'obra');
 for(const invalid of [{priority:'urgente'},{confidence:1.2},{category:'inventada'}])
  await assert.rejects(processTelegramResponses({...deps,callAgent:agent({...classified,...invalid})},{...request,contract:'inbox-v2'}),/invalid_response_output/);
});

test('historial completo pagina con cursor, busca con parámetros y requiere el grupo autorizado',async()=>{
 const f=fixture(),calls:any[]=[];
 const deps={...f.deps,pool:{query:async(sql:string,args:any[])=>{calls.push({sql,args});return {rows:Array.from({length:101},(_,n)=>({...row,telegram_message_id:200-n}))};}}};
 const result=await processTelegramResponses(deps,{...request,mode:'history',messages:[],search:'llaves'});
 assert.equal(result.messages.length,100);assert.equal(result.nextCursor,'101');
 assert.equal(calls[0].args.at(-1),'llaves');assert.ok(!calls[0].sql.includes('llaves'));assert.equal(f.calls.length,0);
 await assert.rejects(processTelegramResponses(deps,{...request,mode:'history',groupId:crypto.randomUUID(),messages:[]}),/context_denied/);
});

test('un adjunto sin texto se remite al PMC por confirmar; autor y fecha original quedan fuera del prompt',async()=>{
 const {deps}=fixture(),calls:string[]=[];
 const file={...row,texto:'',tipo:'document',telegram_user_id:'12345678940',telegram_version_at:'2026-12-11T12:00:00Z'};
 const service={...deps,pool:{query:async(sql:string)=>sql.includes('from mensajes')?{rows:[file]}:{rows:[{id:'general'},{id:'director'}]}},
 callAgent:async(prompt:string)=>{calls.push(prompt);return {text:JSON.stringify({issues:[{messageId:'1',category:'obra',confidence:1,topic:'Archivo',primaryRole:'general'}]}),provider:'gemini',model:'fixture',fallback:false};}};
 const result=await processTelegramResponses(service,{...request,contract:'inbox-v2'});
 assert.equal(result.issues[0].category,'sin_confirmar');assert.equal(result.issues[0].confidence,0);
 assert.equal(result.issues[0].senderId,file.telegram_user_id);assert.equal(result.issues[0].receivedAt,new Date(row.timestamp).toISOString());
 assert.ok(!calls[0].includes(file.telegram_user_id));assert.equal(result.issues[0].priority,'pendiente');
});
