// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {createCrossSsoHandler,safeSsoPath} from '../cross-sso/core.mjs';
const id='00000000-0000-4000-8000-000000000002',tokenA='a'.repeat(40),tokenB='b'.repeat(40);
type Grant={hash:string;user:string;system:string;peer:string;environment:string;path:string;used?:boolean};
function fixture(){
 const grants=new Map<string,Grant>(),audits:unknown[]=[],active=new Set([id]);let enabled=true;
 const store={enabled:async()=>enabled,allowRate:vi.fn(async()=>true),issue:async(g:Grant)=>{grants.set(g.hash,g);},claim:async(g:Grant)=>{const found=grants.get(g.hash);if(!found||found.used||found.system!==g.system||found.peer!==g.peer||found.environment!==g.environment)return null;found.used=true;return{user:found.user,path:found.path};},audit:async(record:unknown)=>{audits.push(record);}};
 const source=createCrossSsoHandler({system:'superagente',peer:'clublyn',environment:'qa',origin:'http://127.0.0.1:7001',peerOrigin:'http://127.0.0.1:7002',incomingToken:tokenA,outgoingToken:tokenB,store,enabled:()=>enabled,authenticate:async()=>({id}),stillActive:async(user:string)=>active.has(user),createSession:async()=>null});
 const invoke=async(handler:ReturnType<typeof createCrossSsoHandler>,path:string,body:object={},headers:Record<string,string>={})=>{
  let output='';const res={statusCode:0,setHeader:vi.fn(),end:(text:string)=>{output=text;}};
  await handler({url:'/api/auth/cross-sso/'+path,method:path==='status'?'GET':'POST',body,headers,socket:{remoteAddress:'127.0.0.1'}},res);
  return{status:res.statusCode,body:JSON.parse(output),headers:res.setHeader.mock.calls};
 };
 const createSession=vi.fn(async(user:string)=>active.has(user)?{access_token:'private-access',refresh_token:'private-refresh'}:null);
 const fetcher=vi.fn(async(url:string,init:RequestInit)=>{expect(url).toBe('http://127.0.0.1:7001/api/auth/cross-sso/exchange');const r=await invoke(source,'exchange',JSON.parse(String(init.body)),Object.fromEntries(Object.entries(init.headers as Record<string,string>).map(([k,v])=>[k.toLowerCase(),v])));return Response.json(r.body,{status:r.status});});
 const destination=createCrossSsoHandler({system:'clublyn',peer:'superagente',environment:'qa',origin:'http://127.0.0.1:7002',peerOrigin:'http://127.0.0.1:7001',incomingToken:tokenB,outgoingToken:tokenA,store,enabled:()=>enabled,authenticate:async()=>({id}),stillActive:async(user:string)=>active.has(user),createSession,fetcher});
 return{source,destination,invoke,grants,audits,active,createSession,fetcher,store,disable:()=>{enabled=false;}};
}
describe('acceso cruzado persistible con códigos opacos',()=>{
 it('intercambia identidad existente por M2M, conserva la ruta profunda y nunca transporta una sesión en la URL',async()=>{
  const f=fixture(),path='/presupuestos/consultar?project_id='+id;
  const issued=await f.invoke(f.source,'issue',{path},{origin:'http://127.0.0.1:7001'});
  expect(issued.status).toBe(200);expect(issued.body.url).not.toMatch(/private-access|private-refresh|nombre|email|rol/u);
  const code=new URL(issued.body.url).searchParams.get('lyn_access');expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect([...f.grants.keys()]).toEqual([createHash('sha256').update(code!).digest('hex')]);
  const redeemed=await f.invoke(f.destination,'redeem',{code},{origin:'http://127.0.0.1:7002'});
  expect(redeemed.status).toBe(200);expect(redeemed.body.path).toBe(path);expect(redeemed.body.session.access_token).toBe('private-access');
  expect(JSON.stringify(f.audits)).not.toMatch(/private-access|private-refresh/u);
  expect((await f.invoke(f.destination,'redeem',{code},{origin:'http://127.0.0.1:7002'})).status).not.toBe(200);
 });
 it('rechaza intercambio con otra credencial o entorno y una cuenta revocada',async()=>{
  const f=fixture(),issued=await f.invoke(f.source,'issue',{path:'/'},{origin:'http://127.0.0.1:7001'}),code=new URL(issued.body.url).searchParams.get('lyn_access');
  expect((await f.invoke(f.source,'exchange',{code},{authorization:'Bearer '+tokenB,'x-lyn-environment':'qa'})).status).toBe(401);
  expect((await f.invoke(f.source,'exchange',{code},{authorization:'Bearer '+tokenA,'x-lyn-environment':'production'})).status).toBe(401);
  f.active.clear();expect((await f.invoke(f.destination,'redeem',{code},{origin:'http://127.0.0.1:7002'})).status).not.toBe(200);
  expect(f.createSession).not.toHaveBeenCalled();
 });
 it('aplica el apagado, el límite y el origen antes de emitir un acceso',async()=>{
  const f=fixture();expect((await f.invoke(f.source,'issue',{},{})).status).toBe(403);
  f.store.allowRate.mockResolvedValue(false);expect((await f.invoke(f.source,'issue',{},{origin:'http://127.0.0.1:7001'})).status).toBe(429);
  f.disable();expect((await f.invoke(f.source,'status')).body.enabled).toBe(false);expect((await f.invoke(f.source,'issue')).status).toBe(503);
  expect(f.grants.size).toBe(0);
 });
 it.each(['https://evil.test','//evil.test','/%2f%2fevil.test','/\\evil.test'])('rechaza redirección externa %s',(value)=>expect(safeSsoPath(value)).toBe('/'));
});
