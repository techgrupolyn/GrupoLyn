import{test}from'node:test';import assert from'node:assert/strict';import express from'express';import{once}from'node:events';import{registerTelegramInboxBridge}from'./telegram-inbox-bridge.ts';
test('CEO inbox uses signed session and one active canonical employee, never a browser role or actor',async()=>{
 let session:{id:number}|null={id:7},identity=[{id:'aaaaaaaa-1111-4111-8111-bbbbbbbbbbbb'}];const calls:any[]=[];
 const app=express();app.use(express.json({limit:'64kb'}));registerTelegramInboxBridge(app,{readSession:()=>session,pool:{query:async(sql,args)=>{assert.ok(sql.includes('u.activo'));assert.deepEqual(args,[7]);return{rows:identity};}},token:async()=>'s'.repeat(50),fetchImpl:async(url,init)=>{calls.push({url,init});return new Response(JSON.stringify({total:0}),{status:200});}});
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const url='http://127.0.0.1:'+(server.address()as any).port+'/api/telegram/inbox';
 const send=(body:any={operation:'workspace',data:{actor_id:'spoof',role:'superadmin'}},headers:any={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 try{
  session=null;assert.equal((await send()).status,401);session={id:7};
  assert.equal((await send(undefined,{origin:'https://attacker.test'})).status,403);
  assert.equal((await send({operation:'sql',data:{}})).status,400);
  identity=[];assert.deepEqual(await (await send({operation:"access"})).json(),{available:false});assert.equal((await send()).status,403);identity=[{id:'a'},{id:'b'}];assert.equal((await send()).status,403);
  identity=[{id:'aaaaaaaa-1111-4111-8111-bbbbbbbbbbbb'}];assert.deepEqual(await (await send({operation:'access'})).json(),{available:true});assert.equal(calls.length,0);assert.equal((await send()).status,200);assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://notificaciones.grupolyn.com/api/telegram/team-inbox');assert.equal(JSON.parse(calls[0].init.body).actor_id,identity[0].id);assert.equal(calls[0].init.redirect,'error');
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
