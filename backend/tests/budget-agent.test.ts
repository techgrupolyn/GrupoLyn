import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {ClubBudgetClient} from '../club-budget-client.ts';
import {askBudgetAgent,budgetIntent,validateBudgetGeneration,CLUB_UNAVAILABLE,NO_ACCESS,BUDGET_DISABLED,type BudgetLog} from '../budget-agent.ts';
import {createProtocolCorpus} from '../protocol-corpus.ts';
import {resolveClubBudgetIdentity} from '../budget-storage.ts';
import type{Pool}from'pg';
import {budgetEnabled,clubBudgetClient} from '../budget-runtime.ts';
import {maskProtocolQuestion} from '../budget-privacy.ts';
const examples=JSON.parse(readFileSync(new URL('../contracts/presupuestos-v1/examples.json',import.meta.url),'utf8'));
const user='00000000-0000-4000-8000-000000000010',project='00000000-0000-4000-8000-000000000001';
const corpus=createProtocolCorpus([{id:'protocol-1',name:'Protocolo de prueba',mimeType:'text/plain',modifiedTime:'2026-10-20T12:00:00Z',revision:'r1',warnings:[],sections:[{ref:'Sección 1',text:'El PMC revisa el presupuesto del proyecto.'}]}],1000);
const defaultAnswer={resultado:'incluido',respuesta:'15 m2 de tabique de pladur: base y ampliación 2 aprobada.',lineas:[{linea_id:'base:linea-1',cita:'Tabique de pladur en salón'},{linea_id:'ampliacion:linea-2',cita:'Tabique de pladur en salón'}]};
function setup(payload=examples[1].value,outputs:unknown[]=[defaultAnswer]){
 const logs:BudgetLog[]=[];const fetcher=vi.fn(async(url:string|URL|Request)=>Response.json(String(url).endsWith('/proyectos')?examples[0].value:payload));
 const generate=vi.fn(async()=>({text:JSON.stringify(outputs.shift()||defaultAnswer),model:'fixture-model',inputTokens:10,outputTokens:10}));
 const deps={phase2:true,club:new ClubBudgetClient({origin:'https://club.example.test',token:'synthetic_qa_budget_credential_0123456789',environment:'qa',fetcher,sleep:async()=>{}}),drive:{listar_proyectos:async()=>[]as Array<{file_id:string;nombre:string}>,lineas:async()=>null as unknown},clubOrigin:'https://club.example.test',loadCorpus:async()=>corpus,clientNames:async()=>['María López'],roles:async()=>[{name:'PMC'}],generate,save:async(log:BudgetLog)=>{logs.push(log);},countTokens:async()=>100};
 return{deps,logs,fetcher,generate};
}
const query={conversationId:'00000000-0000-4000-8000-000000000070',userId:7,role:'Interiorista',question:'¿Proyecto ficticio incluye tabique de pladur?',clubUserId:user};
describe('budget source selection and prompt v1.2',()=>{
 it('rejects a forged project selection without looking up or revealing that project',async()=>{
  const f=setup(),result=await askBudgetAgent({...query,selected:'club:00000000-0000-4000-8000-999999999999'},f.deps);
  expect(result.answer).toBe(NO_ACCESS);expect(result.budget.result).toBe('sin_acceso');expect(f.generate).not.toHaveBeenCalled();expect(f.fetcher).toHaveBeenCalledTimes(1);
 });
 it('does not invoke a second model after a transport failure or expired model deadline',async()=>{
  const f=setup();f.generate.mockRejectedValue(new Error('provider unavailable'));
  const result=await askBudgetAgent(query,f.deps);
  expect(f.generate).toHaveBeenCalledTimes(1);expect(result.validation).toBe('rechazada');expect(result.budget.result).toBe('rechazada');expect(result.budget.lines).toEqual([]);
 });
 it('records consumption from both model attempts when validation triggers a retry',async()=>{
  const f=setup(undefined,[{...defaultAnswer,respuesta:'999 m2'},defaultAnswer]);
  const result=await askBudgetAgent(query,f.deps);
  expect(result.validation).toBe('reintento');expect(f.logs[0].inputTokens).toBe(20);expect(f.logs[0].outputTokens).toBe(20);
 });
 it('keeps pintura readable while masking an actual access PIN in spaced or compact notation',()=>{
  expect(maskProtocolQuestion('Pintura plástica de pared del salón')).toBe('Pintura plástica de pared del salón');
  expect(maskProtocolQuestion('PIN 7421; PIN7421; candado: ABC123')).not.toMatch(/7421|ABC123/u);
 });
 it('accepts a cited SKU such as PL1 without accepting a fabricated quantity from its digit',()=>{
  const p=examples[1].value;
  expect(()=>validateBudgetGeneration({...defaultAnswer,respuesta:'Total vigente: 15 m2 para el código PL1.'},p.lineas,p.totales)).not.toThrow();
  expect(()=>validateBudgetGeneration({...defaultAnswer,respuesta:'Total vigente: 1 m2 para el código PL1.'},p.lineas,p.totales)).toThrow('budget-answer-number');
 });
 it('does not turn the 2 from m2 or amendment 2 into an invented measured quantity',()=>{
  const p=examples[1].value;
  expect(()=>validateBudgetGeneration({...defaultAnswer,respuesta:'Incluye 2 m2 de tabique.'},p.lineas,p.totales)).toThrow('budget-answer-quantity');
 });
 it.each(['¿Cuánto vale el presupuesto de Proyecto ficticio?','¿Cuál es el PVP de Proyecto ficticio?','¿Qué importe tiene Proyecto ficticio?','¿Qué margen tiene Proyecto ficticio?'])('refuses every monetary synonym without consulting line data: %s',async question=>{
  expect(budgetIntent(question)).toBe(true);const f=setup(),result=await askBudgetAgent({...query,question},f.deps);
  expect(result.budget.result).toBe('precio');expect(f.generate).not.toHaveBeenCalled();expect(f.fetcher).toHaveBeenCalledTimes(1);
 });
 it('does not mistake a validated numeric UUID provenance ID for a customer phone',async()=>{
  const payload=structuredClone(examples[1].value);const id='base:00000000-0000-4000-8000-000000000021';payload.lineas[0].linea_id=id;
  const f=setup(payload,[{...defaultAnswer,lineas:[{...defaultAnswer.lineas[0],linea_id:id},defaultAnswer.lineas[1]]}]);
  const result=await askBudgetAgent(query,f.deps);expect(result.budget.result).toBe('incluido');expect(f.generate).toHaveBeenCalledTimes(1);
 });
 it('renders a quantity question from the server total and details every effective contributing line',async()=>{
  const f=setup(undefined,[{...defaultAnswer,respuesta:'10 m2 de tabique de pladur del base.',lineas:[defaultAnswer.lineas[0]]}]);
  const result=await askBudgetAgent({...query,question:'¿Cuántos m2 de tabique de pladur tiene Proyecto ficticio?'},f.deps);
  expect(result.answer).toContain('Total vigente: 15 m2');expect(result.answer).not.toContain('10 m2');expect(result.budget.lines).toHaveLength(2);expect(f.logs[0].lineasCitadas).toHaveLength(2);
 });
 it('does not use part of a negative line as affirmative evidence, even with a positive total',async()=>{
  const payload=structuredClone(examples[1].value);
  payload.lineas[0].descripcion='No incluye tasas de licencia de obra';
  const output={resultado:'incluido',respuesta:'Constan las tasas de licencia.',lineas:[{linea_id:payload.lineas[0].linea_id,cita:'tasas de licencia de obra'}]};
  const f=setup(payload,[output,output]);
  const result=await askBudgetAgent({...query,question:'¿Proyecto ficticio incluye tasas de licencia?'},f.deps);
  expect(f.generate).toHaveBeenCalledTimes(2);
  expect(result.budget.result).toBe('rechazada');
  expect(result.budget.lines).toEqual([]);
  expect(result.derivationRole).toBe('PMC');
 });
 it('rejects undocumented fields before saving model citations in the budget registry',()=>{
  const p=examples[1].value;
  for(const output of [{...defaultAnswer,extra:'unexpected'}, {...defaultAnswer,lineas:[{...defaultAnswer.lineas[0],extra:'unexpected'}]}]){
   expect(()=>validateBudgetGeneration(output,p.lineas,p.totales)).toThrow('budget-answer-schema');
  }
 });
 it('requires an explicit confirmed exclusion for each cited line',()=>{
  const payload=structuredClone(examples[1].value);
  payload.lineas[0].descripcion='No incluye tasas de licencia de obra';
  const cita={linea_id:payload.lineas[0].linea_id,cita:payload.lineas[0].descripcion};
  const output={resultado:'excluido_en_presupuesto',respuesta:'La partida indica una exclusión.',lineas:[cita]};
  expect(validateBudgetGeneration(output,payload.lineas,payload.totales)).toEqual(output);
  expect(()=>validateBudgetGeneration({...output,lineas:[cita,defaultAnswer.lineas[1]]},payload.lineas,payload.totales)).toThrow();
  payload.lineas[0].descripcion='El suministro no está excluido de la obra';
  expect(()=>validateBudgetGeneration({...output,lineas:[{...cita,cita:'excluido de la obra'}]},payload.lineas,payload.totales)).toThrow();
 });
 it('cites base and approved origin, uses the authoritative total and logs only IDs/reference',async()=>{
  const f=setup();const result=await askBudgetAgent(query,f.deps);
  expect(result.budget.source).toBe('clublyn');expect(result.answer).toContain('15 m2');expect(result.budget.footer).toContain('presupuesto vigente de Club LYN');
  expect(result.budget.lines.map(l=>l.origen)).toEqual(['base','ampliacion']);expect(f.logs[0]).toMatchObject({tipoConsulta:'presupuesto',fuentePresupuesto:'clublyn',proyectoId:project,presupuestoVersionId:'a'.repeat(64),resultadoPresupuesto:'incluido'});
  expect(JSON.stringify(f.logs)).not.toContain('Proyecto ficticio');expect(JSON.stringify(f.generate.mock.calls)).not.toContain('Proyecto ficticio');expect(f.generate).toHaveBeenCalledTimes(1);
 });
 it('shows pending approval, without claiming inclusion',async()=>{
  const pending=examples[2].value;const f=setup(pending,[{resultado:'pendiente_aprobacion',respuesta:'Aparece en la ampliación 3, 1 ud, pendiente.',lineas:[{linea_id:'ampliacion:linea-3',cita:'Mampara de ducha de prueba'}]}]);
  const result=await askBudgetAgent({...query,question:'¿Proyecto ficticio incluye mampara?'},f.deps);
  expect(result.budget.result).toBe('pendiente_aprobacion');expect(result.classification).toBe('no_urgente');expect(result.answer).toContain('Hasta que se apruebe no forma parte');expect(result.budget.lines[0].ampliacion_numero).toBe(3);
 });
 it('rejects a fabricated inclusion of a pending or zero-total item',()=>{
  const pending=examples[2].value;expect(()=>validateBudgetGeneration({resultado:'incluido',respuesta:'Sí',lineas:[{linea_id:'ampliacion:linea-3',cita:'Mampara de ducha de prueba'}]},pending.lineas,pending.totales)).toThrow();
  const zero=examples[3].value;expect(()=>validateBudgetGeneration(defaultAnswer,zero.lineas,zero.totales)).toThrow();
 });
 it('returns cited candidates for a cancellation and never calls it included',async()=>{
  const zero=examples[3].value;const f=setup(zero,[{...defaultAnswer,resultado:'coincidencia_parcial',respuesta:'El total es 0 m2.'}]);const result=await askBudgetAgent(query,f.deps);
  expect(result.budget.result).toBe('coincidencia_parcial');expect(result.budget.lines).toHaveLength(2);expect(result.answer).not.toContain('incluido');
 });
 it('does not call lines for an unknown/unselected project and never accepts an identity from the question',async()=>{
  const f=setup();const result=await askBudgetAgent({...query,question:'¿Obra desconocida incluye caldera?'},f.deps);
  expect(result.budget.result).toBe('aclaracion');expect(f.fetcher).toHaveBeenCalledTimes(1);expect(f.generate).not.toHaveBeenCalled();
  const denied=await askBudgetAgent({...query,clubUserId:null},f.deps);expect(denied.answer).toBe(NO_ACCESS);
 });
 it('never falls back to Drive when Club LYN explicitly denies access or is unavailable',async()=>{
  const f=setup(examples[4].value);f.deps.drive.listar_proyectos=async()=>[{file_id:'file1',nombre:'Proyecto ficticio'}];
  expect((await askBudgetAgent(query,f.deps)).answer).toBe(NO_ACCESS);
  const down=setup();down.fetcher.mockResolvedValue(new Response(null,{status:503}));const answer=await askBudgetAgent(query,down.deps);expect(answer.answer).toBe(CLUB_UNAVAILABLE);expect(answer.budget.result).toBe('error');expect(down.generate).not.toHaveBeenCalled();
 });
 it('uses only Club LYN and never reads an existing legacy Drive snapshot, even without a base',async()=>{
  const f=setup(examples[5].value);
  const legacyList=vi.fn(async()=>[{file_id:'file1',nombre:'Proyecto ficticio'}]);
  const legacyLines=vi.fn(async()=>null);
  f.deps.drive={listar_proyectos:legacyList,lineas:legacyLines};
  const result=await askBudgetAgent(query,f.deps);
  expect(result.budget.result).toBe('sin_base_vigente');expect(result.budget.source).toBeNull();
  expect(result.answer).toContain('todavía no tiene la base vigente');expect(result.budget.lines).toEqual([]);
  expect(legacyList).not.toHaveBeenCalled();expect(legacyLines).not.toHaveBeenCalled();expect(f.generate).not.toHaveBeenCalled();
 });
 it('returns the fixed MVP answer with the flag off without reading Club, Drive or invoking the model',async()=>{
  const f=setup();f.deps.phase2=false;
  f.deps.drive.listar_proyectos=vi.fn(async()=>{throw Error('must-not-read');});
  const result=await askBudgetAgent(query,f.deps);
  expect(result.answer).toBe(BUDGET_DISABLED);expect(result.projects).toEqual([]);expect(result.budget.source).toBeNull();
  expect(f.fetcher).not.toHaveBeenCalled();expect(f.deps.drive.listar_proyectos).not.toHaveBeenCalled();expect(f.generate).not.toHaveBeenCalled();
  expect(f.logs[0].model).toBeNull();expect(f.logs[0].plantillaFileId).toBeNull();
 });
 it('retries invented quantities once, rejects again and does not leak candidate text',async()=>{
  const f=setup(examples[1].value,[{...defaultAnswer,respuesta:'777 m2'},{...defaultAnswer,respuesta:'777 m2'}]);const result=await askBudgetAgent(query,f.deps);expect(f.generate).toHaveBeenCalledTimes(2);expect(result.validation).toBe('rechazada');expect(result.answer).not.toContain('777');expect(f.logs[0].resultadoPresupuesto).toBe('rechazada');
 });
 it('masks project names, client names, email, telephone and lock codes before generation and registration',async()=>{
  const f=setup();await askBudgetAgent({...query,question:'¿Proyecto ficticio incluye pladur? María López maria@example.test +34600123456 candado 4827'},f.deps);
  expect(JSON.stringify(f.generate.mock.calls)+JSON.stringify(f.logs)).not.toMatch(/María López|maria@example|34600123456|4827|Proyecto ficticio/u);
 });
 it('uses fixed not-found and no-base messages, never deduces exclusion and refuses price questions',async()=>{
  const f=setup(examples[1].value,[{resultado:'no_encontrado',respuesta:'',lineas:[]}]);const result=await askBudgetAgent(query,f.deps);expect(result.answer).toContain('Esto no confirma que no esté incluido');
  const noBase=await askBudgetAgent(query,setup(examples[5].value).deps);expect(noBase.budget.result).toBe('sin_base_vigente');
  const prices=setup();const refusal=await askBudgetAgent({...query,question:'¿Cuánto cuesta Proyecto ficticio?'},prices.deps);expect(refusal.answer).toContain('No doy importes');expect(prices.generate).not.toHaveBeenCalled();
 });
 it('does not truncate over-limit projects or treat contract errors as no matches',async()=>{
  const f=setup();f.deps.countTokens=async()=>20001;const result=await askBudgetAgent(query,f.deps);expect(result.budget.result).toBe('error');expect(f.generate).not.toHaveBeenCalled();
  const invalid=setup({estado:'ok',precio:2});expect((await askBudgetAgent(query,invalid.deps)).answer).toBe(CLUB_UNAVAILABLE);
 });
 it('resolves the exact existing external auth identity, never the browser user_id or a display name',async()=>{
  const sql=vi.fn(async()=>({rows:[{external_auth_user_id:user}]}));expect(await resolveClubBudgetIdentity({query:sql}as unknown as Pool,7)).toBe(user);expect(sql.mock.calls[0][0]).toContain("auth_provider='supabase'");expect(sql.mock.calls[0][1]).toEqual([7]);
 });
});

describe('merged scope regressions',()=>{
 it('ignores the retired Quantifier flag and leaves API credentials unused when disabled',()=>{
  try{vi.stubEnv('PROTOCOL_CLUB_BUDGET_ENABLED','false');vi.stubEnv('PROTOCOL_QUANTIFIER_ENABLED','true');vi.stubEnv('CLUB_BUDGET_API_ORIGIN','invalid');expect(budgetEnabled()).toBe(false);expect(clubBudgetClient()).toBeNull();}finally{vi.unstubAllEnvs();}
 });
 it.each(['¿Qué incluye el protocolo de aprobación de presupuestos?','¿Cómo se gestiona un presupuesto?','¿Cómo se revisa un presupuesto?'])('keeps protocol questions out of the budget flow: %s',question=>{expect(budgetIntent(question)).toBe(false);});
 it.each([
  {...defaultAnswer,lineas:[{linea_id:'invented',cita:'Tabique de pladur en salón'}]},
  {...defaultAnswer,lineas:[{linea_id:'base:linea-1',cita:'Cocina inventada de lujo'}]},
  {...defaultAnswer,respuesta:'No está incluido el tabique de pladur.'},
 ])('rejects nonexistent lines, fabricated quotations or unsupported negation after exactly one retry',async bad=>{
  const f=setup(undefined,[bad,bad]);const result=await askBudgetAgent(query,f.deps);
  expect(f.generate).toHaveBeenCalledTimes(2);expect(result.validation).toBe('rechazada');expect(result.budget.result).toBe('rechazada');expect(result.budget.lines).toEqual([]);expect(f.logs[0].validation).toBe('rechazada');
 });
 it('offers only permitted projects with a base while recognizing a permitted no-base project for its fixed answer',async()=>{
  const f=setup();const payload=structuredClone(examples[0].value);payload.proyectos.push({id:'00000000-0000-4000-8000-000000000002',codigo:'no-base',nombre:'Obra sin base',tiene_base_vigente:false});
  f.fetcher.mockImplementation(async(url:string|URL|Request)=>Response.json(String(url).endsWith('/proyectos')?payload:examples[5].value));
  const unresolved=await askBudgetAgent({...query,question:'¿La obra incluye caldera?'},f.deps);expect(unresolved.projects.map(p=>p.nombre)).toEqual(['Proyecto ficticio']);expect(unresolved.answer).not.toContain('Obra sin base');
  const resolved=await askBudgetAgent({...query,question:'¿Obra sin base incluye caldera?'},f.deps);expect(resolved.budget.result).toBe('sin_base_vigente');expect(f.generate).not.toHaveBeenCalled();
 });
});

it('keeps personal markers stable only within the same authenticated conversation',async()=>{
 const inputs:string[]=[];
 for(const conversationId of [query.conversationId,query.conversationId,'00000000-0000-4000-8000-000000000071']){
  const f=setup();
  await askBudgetAgent({...query,conversationId,question:'¿Proyecto ficticio incluye el tabique para María López?'},{...f.deps,privacyPeople:async()=>[{id:'cliente:1',name:'María López',aliases:['María']}]});
  inputs.push(JSON.stringify(f.generate.mock.calls));
 }
 const markers=inputs.map(s=>s.match(/\[PERSONA:[^\]]+\]/u)?.[0]);
 expect(markers.every(Boolean)).toBe(true);
 expect(markers[0]).toBe(markers[1]);
 expect(markers[0]).not.toBe(markers[2]);
 expect(inputs.join('')).not.toMatch(/María|López/u);
});

it('applies the stable directory mask to the question, budget context, response and registry',async()=>{
 const f=setup();const payload=structuredClone(examples[1].value);payload.lineas[0].descripcion='Tabique para María López';
 const marker=(await import('../budget-privacy.ts')).createConversationPrivacy('budget-user:7:conversation:'+query.conversationId,[{id:'cliente:1',name:'María López',aliases:['María']}]);
 const safe=(await import('../budget-privacy.ts')).maskProtocolQuestion(payload.lineas[0].descripcion,marker);
 f.fetcher.mockImplementation(async(url:string|URL|Request)=>Response.json(String(url).endsWith('/proyectos')?examples[0].value:payload));
 f.generate.mockResolvedValue({text:JSON.stringify({resultado:'incluido',respuesta:'Incluido según la línea citada.',lineas:[{linea_id:'base:linea-1',cita:safe}]}),model:'fixture',inputTokens:1,outputTokens:1});
 const result=await askBudgetAgent({...query,question:'¿Proyecto ficticio incluye el tabique para MARIA?'},{...f.deps,privacyPeople:async()=>[{id:'cliente:1',name:'María López',aliases:['María']}]});
 expect(result.budget.result).toBe('incluido');expect(JSON.stringify(f.generate.mock.calls)+JSON.stringify(f.logs)).not.toMatch(/María|MARIA|López/u);expect(result.budget.lines[0].descripcion).toContain('[PERSONA:');
});
