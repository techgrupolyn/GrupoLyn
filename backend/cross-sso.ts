import type {Request} from 'express';
import type {Pool} from 'pg';
import {createCrossSsoHandler} from './cross-sso/core.mjs';
import {crossSsoStore} from './cross-sso/store.mjs';
import {resolveExistingClubSsoUser} from './club-sso.ts';
type User={id:number;usuario:string;nombre:string|null;rol:string};
export function createAgentCrossSso(options:{pool:Pool;readSession:(req:Request)=>{id?:number}|null;createToken:(user:User)=>string}){
 const environment=process.env.CROSS_SSO_ENV||'',origin=process.env.DASHBOARD_SSO_ORIGIN||'',peerOrigin=process.env.CLUB_LYN_SSO_ORIGIN||'';
 const incomingToken=process.env.CROSS_SSO_CLUB_TO_AGENT_TOKEN||'',outgoingToken=process.env.CROSS_SSO_AGENT_TO_CLUB_TOKEN||'';
 if(!origin||!peerOrigin||!incomingToken||!outgoingToken||!['qa','production'].includes(environment))return(req:Request,res:any,next:any)=>{
  if((req.originalUrl||req.url)==='/api/auth/cross-sso/status'){res.set('Cache-Control','no-store');res.json({enabled:false,peerOrigin:null});}else if((req.originalUrl||req.url).startsWith('/api/auth/cross-sso/'))res.status(503).json({error:'El acceso cruzado no está activo.'});else next();
 };
 const resolve=(id:string)=>resolveExistingClubSsoUser(options.pool,{id,email:'',name:''});
 return createCrossSsoHandler({system:'superagente',peer:'clublyn',environment,origin,peerOrigin,incomingToken,outgoingToken,store:crossSsoStore(options.pool),enabled:()=>process.env.CROSS_SSO_ENABLED==='true',
  authenticate:async(req:Request)=>{
   const session=options.readSession(req);if(!session||!Number.isSafeInteger(session.id))return null;
   const result=await options.pool.query<{id:string}>("select external_auth_user_id AS id from usuarios where id=$1 and auth_provider='supabase' and activo=true",[session.id]);return result.rows[0]||null;
  },
  stillActive:async(id:string)=>!!await resolve(id),
  createSession:async(id:string)=>{const user=await resolve(id);return user?{usuario:user,token:options.createToken(user)}:null;}
 });
}

