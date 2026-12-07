import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import {ClubBudgetClient} from '../club-budget-client.ts';
import {validateBudget,validateProjects} from '../contracts/presupuestos-v1/contract.ts';
const examples=JSON.parse(readFileSync(new URL('../contracts/presupuestos-v1/examples.json',import.meta.url),'utf8'))as Array<{name:string;value:unknown}>;
const user='00000000-0000-4000-8000-000000000010',project='00000000-0000-4000-8000-000000000001';
const token='synthetic_qa_budget_credential_0123456789';
const defaults={origin:'https://club.example.test',token,environment:'qa' as const,sleep:async()=>{}};
describe('wire contract v1',()=>{
 const schema=JSON.parse(readFileSync(new URL('../contracts/presupuestos-v1/schema.json',import.meta.url),'utf8'));
 const check=addFormats(new Ajv({allErrors:true})).compile(schema);
 it.each(examples)('validates the same $name sample as Club LYN',({value})=>{expect(check(value)).toBe(true);if((value as{proyectos?:unknown}).proyectos)validateProjects(value);else validateBudget(value);});
 it('rejects forbidden and incomplete fields instead of turning them into no results',()=>{const invalid={...(examples[1].value as object),precio:0};expect(check(invalid)).toBe(false);expect(()=>validateBudget(invalid)).toThrow();});
});
describe('Club LYN HTTP client',()=>{
 it('caches only the per-user project list for five minutes and never lines',async()=>{
  let now=0;const fetcher=vi.fn(async(url:string|URL|Request)=>Response.json(String(url).endsWith('/proyectos')?examples[0].value:examples[1].value));
  const client=new ClubBudgetClient({...defaults,fetcher,now:()=>now});
  await client.listar_proyectos(user);await client.listar_proyectos(user);await client.lineas(user,project);await client.lineas(user,project);
  expect(fetcher).toHaveBeenCalledTimes(3);now=300001;await client.listar_proyectos(user);expect(fetcher).toHaveBeenCalledTimes(4);
  const options=fetcher.mock.calls[0][1]as unknown as RequestInit;expect(options.method).toBe('GET');expect(options.redirect).toBe('error');
 });
 it('retries exactly once for invalid payload and transient HTTP errors',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({price:10})).mockResolvedValueOnce(Response.json(examples[1].value));
  const client=new ClubBudgetClient({...defaults,fetcher});expect((await client.lineas(user,project)).estado).toBe('ok');expect(fetcher).toHaveBeenCalledTimes(2);
 });
 it('opens the circuit after five failed logical calls in a minute, then allows a probe after 60 seconds',async()=>{
  let now=0;const fetcher=vi.fn(async()=>new Response(null,{status:503}));const client=new ClubBudgetClient({...defaults,fetcher,now:()=>now});
  for(let i=0;i<5;i++)await expect(client.lineas(user,project)).rejects.toThrow('club-budget-unavailable');
  expect(fetcher).toHaveBeenCalledTimes(10);await expect(client.lineas(user,project)).rejects.toThrow();expect(fetcher).toHaveBeenCalledTimes(10);
  now=60001;fetcher.mockResolvedValue(Response.json(examples[1].value));expect((await client.lineas(user,project)).estado).toBe('ok');
 });
 it('does not retry authorization or rate-limit errors',async()=>{
  for(const status of [401,403,429]){const fetcher=vi.fn(async()=>new Response(null,{status}));const client=new ClubBudgetClient({...defaults,fetcher});await expect(client.lineas(user,project)).rejects.toThrow();expect(fetcher).toHaveBeenCalledTimes(1);}
 });
 it('does not let one denied or throttled user open the circuit for everybody else',async()=>{
  for(const status of [403,429]){
   const fetcher=vi.fn(async()=>new Response(null,{status})),client=new ClubBudgetClient({...defaults,fetcher});
   for(let n=0;n<6;n++)await expect(client.lineas(user,project)).rejects.toThrow();
   fetcher.mockResolvedValue(Response.json(examples[1].value));
   expect((await client.lineas(user,project)).estado).toBe('ok');expect(fetcher).toHaveBeenCalledTimes(7);
  }
 });
 it('times out and retries one read without caching an error as an empty result',async()=>{
  const fetcher=vi.fn((_url:unknown,options?:RequestInit)=>new Promise<Response>((_resolve,reject)=>options!.signal!.addEventListener('abort',()=>reject(Error('aborted')),{once:true})));
  const client=new ClubBudgetClient({...defaults,fetcher,timeoutMs:10});await expect(client.lineas(user,project)).rejects.toThrow();expect(fetcher).toHaveBeenCalledTimes(2);
 });
 it('rejects a mismatched project and refuses URL credentials, insecure production origins and invalid IDs',async()=>{
  const fetcher=vi.fn(async()=>Response.json({...examples[1].value as object,proyecto_id:user}));const client=new ClubBudgetClient({...defaults,fetcher});await expect(client.lineas(user,project)).rejects.toThrow();expect(fetcher).toHaveBeenCalledTimes(2);
  expect(()=>new ClubBudgetClient({...defaults,origin:'https://a:b@club.example.test'})).toThrow();expect(()=>new ClubBudgetClient({...defaults,origin:'http://127.0.0.1:4394',environment:'production'})).toThrow();await expect(client.lineas('fake',project)).rejects.toThrow();
 });
});

describe('production timeout configuration',()=>{
 it('uses the actual three-second deadline and one retry with default settings',async()=>{
  const durations:number[]=[];const original=AbortSignal.timeout.bind(AbortSignal);
  const spy=vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{durations.push(ms);return original(ms);});
  try{
   const fetcher=vi.fn((_url:unknown,options?:RequestInit)=>new Promise<Response>((_resolve,reject)=>options!.signal!.addEventListener('abort',()=>reject(Error('aborted')),{once:true})));
   const client=new ClubBudgetClient({...defaults,fetcher});await expect(client.lineas(user,project)).rejects.toThrow('club-budget-unavailable');
   expect(fetcher).toHaveBeenCalledTimes(2);expect(durations).toEqual([3000,3000]);
  }finally{spy.mockRestore();}
 });
});
