import {UUID,validateProjects,validateBudget,type Project,type Budget} from './contracts/presupuestos-v1/contract.ts';
export class ClubBudgetUnavailable extends Error { constructor(){super('club-budget-unavailable');} }
export class ClubBudgetAccessDenied extends ClubBudgetUnavailable {}
type Options={origin:string;token:string;environment:'qa'|'production';fetcher?:typeof fetch;now?:()=>number;sleep?:(ms:number)=>Promise<void>;timeoutMs?:number};
export class ClubBudgetClient {
 private cache=new Map<string,{until:number;projects:Project[]}>();
 private failures:number[]=[];private openUntil=0;private origin:string;
 constructor(private options:Options){
  const url=new URL(options.origin),local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if(url.origin!==options.origin||url.username||url.password||(url.protocol!=='https:'&&!(options.environment==='qa'&&local&&url.protocol==='http:'))||!['qa','production'].includes(options.environment)||!/^[A-Za-z0-9_-]{32,256}$/u.test(options.token))throw new ClubBudgetUnavailable();
  this.origin=url.origin;
 }
 private now(){return (this.options.now||Date.now)();}
 private async request(path:string,validate:(value:unknown)=>void,signal?:AbortSignal):Promise<unknown>{
  if(this.openUntil>this.now())throw new ClubBudgetUnavailable();
  let lastStatus=0;
  for(let attempt=0;attempt<2;attempt++){
   try{
    const timeout=AbortSignal.timeout(this.options.timeoutMs??3000);
    const response=await (this.options.fetcher||fetch)(this.origin+path,{method:'GET',headers:{Authorization:'Bearer '+this.options.token,Accept:'application/json'},redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
    lastStatus=response.status;
    if(!response.ok)throw new ClubBudgetUnavailable();
    const reader=response.body?.getReader();if(!reader)throw new ClubBudgetUnavailable();
    const chunks:Uint8Array[]=[];let bytes=0;
    try{while(true){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>2*1024*1024)throw new ClubBudgetUnavailable();chunks.push(chunk.value);}}finally{await reader.cancel().catch(()=>{});}
    const buffer=new Uint8Array(bytes);let offset=0;for(const chunk of chunks){buffer.set(chunk,offset);offset+=chunk.length;}
    const data:unknown=JSON.parse(new TextDecoder().decode(buffer));validate(data);
    this.failures=[];this.openUntil=0;return data;
   }catch{
    if(signal?.aborted||[401,403,429].includes(lastStatus)||attempt===1)break;
    await (this.options.sleep||(ms=>new Promise(r=>setTimeout(r,ms))))(150);
   }
  }
  // A revoked user's access or individual quota must not open the shared circuit
  // and prevent unrelated authorized staff from asking about their projects.
  if(lastStatus===403)throw new ClubBudgetAccessDenied();
  if(lastStatus===429||signal?.aborted)throw new ClubBudgetUnavailable();
  this.failures=this.failures.filter(t=>t>this.now()-60000);this.failures.push(this.now());
  if(this.failures.length>=5)this.openUntil=this.now()+60000;
  throw new ClubBudgetUnavailable();
 }
 async listar_proyectos(userId:string,signal?:AbortSignal):Promise<Project[]>{
  if(!UUID.test(userId))throw new ClubBudgetUnavailable();
  const cached=this.cache.get(userId);if(cached&&cached.until>this.now())return structuredClone(cached.projects);
  const data=await this.request(`/api/agentes/v1/usuarios/${userId}/proyectos`,validateProjects,signal) as {proyectos:Project[]};
  for(const [id,value]of this.cache)if(value.until<=this.now())this.cache.delete(id);
  if(this.cache.size>=1000)this.cache.delete(this.cache.keys().next().value!);
  this.cache.set(userId,{until:this.now()+300000,projects:structuredClone(data.proyectos)});return data.proyectos;
 }
 async lineas(userId:string,projectId:string,signal?:AbortSignal):Promise<Budget>{
  if(!UUID.test(userId)||!UUID.test(projectId))throw new ClubBudgetUnavailable();
  const data=await this.request(`/api/agentes/v1/proyectos/${projectId}/presupuesto/lineas?usuario_id=${userId}`,value=>{validateBudget(value);if(value.estado==='ok'&&value.proyecto_id!==projectId)throw new ClubBudgetUnavailable();},signal) as Budget;
  return data; // Deliberately no line cache: every question rechecks permissions/data.
 }
}
