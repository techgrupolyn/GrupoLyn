import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {it,expect} from 'vitest';
import {crossSsoStore} from '../cross-sso/store.mjs';
it('permits the non-owner backend role to redeem its own grants while keeping controls and audit private',async()=>{
 const db=new PGlite();
 try{
  await db.exec(readFileSync('migrations/20261207_cross_sso.sql','utf8'));
  await db.exec("create role fixture_agent_app;grant agent_cross_sso_worker to fixture_agent_app;insert into cross_sso.control values('superagente','qa',true),('clublyn','qa',true);set role fixture_agent_app;");
  const store=crossSsoStore({query:(sql:string,args?:unknown[])=>db.query(sql,args)});
  expect(await store.enabled('superagente','qa')).toBe(true);expect(await store.enabled('clublyn','qa')).toBe(false);
  const grant={hash:'a'.repeat(64),user:'00000000-0000-4000-8000-000000000001',system:'superagente',peer:'clublyn',environment:'qa',path:'/presupuestos/consultar'};
  await store.issue(grant);expect(await store.claim(grant)).toMatchObject({user:grant.user,path:grant.path});expect(await store.claim(grant)).toBeNull();
  await store.audit({action:'exchange',result:true,user:grant.user,reason:null,system:'superagente',peer:'clublyn',environment:'qa',ip:'127.0.0.1'});
  await expect(db.query('select * from cross_sso.audit')).rejects.toThrow(/permission denied/iu);
  await expect(db.query('update cross_sso.control set enabled=true')).rejects.toThrow(/permission denied/iu);
  await expect(store.issue({...grant,hash:'b'.repeat(64),system:'clublyn',peer:'superagente'})).rejects.toThrow(/row-level security/iu);
 }finally{await db.close();}
});
