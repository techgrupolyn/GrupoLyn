import {readFile} from 'node:fs/promises';
import type {Express,Request} from 'express';
type Dependencies={pool:{query:(sql:string,args:unknown[])=>Promise<{rows:any[]}>};readSession:(req:Request)=>{id?:number}|null;token?:()=>Promise<string>;fetchImpl?:typeof fetch};
const operations=new Set(['access','specialists','workspace','groups','notifications','detail','policy','policy_save','classify','draft','edit','decision','approve','assign','close','not_mine']);
export function registerTelegramInboxBridge(app:Express,deps:Dependencies){
 let active=0;
 app.post('/api/telegram/inbox',async(req,res)=>{
  res.setHeader('Cache-Control','no-store');let counted=false;
  try{
   const session=deps.readSession(req);
   if(!session||!Number.isSafeInteger(session.id)||Number(session.id)<=0){res.status(401).json({error:'Inicia sesión en el Superagente.'});return;}
   if(req.headers.origin&&req.headers.origin!=='https://ceo.grupolyn.com'){res.status(403).json({error:'Origen no autorizado.'});return;}
   if(!operations.has(req.body?.operation)||!req.is('application/json')){res.status(400).json({error:'Operación no válida.'});return;}
   // Resolve only an active canonical employee. Never trust a profile ID or role from the browser/session label.
   const identity=(await deps.pool.query(`select e.id from usuarios u join empleados e on e.activo and
    ((u.auth_provider='supabase' and e.id=u.external_auth_user_id) or (u.external_auth_user_id is null and lower(e.email)=lower(u.email)))
    where u.id=$1 and u.activo`,[session.id])).rows;
   const linked=identity.length===1&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(identity[0].id);
   if(req.body.operation==='access'){res.json({available:linked});return;}
   if(!linked){res.status(403).json({code:'team_identity_required',error:'Inicia sesión en el Superagente con tu cuenta de equipo vinculada a Club LYN para abrir la bandeja.'});return;}
   if(active>=4){res.status(429).json({error:'Hay varias operaciones en curso. Inténtalo de nuevo.'});return;}active++;counted=true;
   const token=await(deps.token?deps.token():readFile(process.env.TELEGRAM_CENTRAL_CONFIG_FILE||'/etc/club-telegram-central/config.json','utf8').then(s=>JSON.parse(s).token));
   if(typeof token!=='string'||token.length<40)throw Error();
   const result=await(deps.fetchImpl??fetch)('https://notificaciones.grupolyn.com/api/telegram/team-inbox',{method:'POST',redirect:'error',signal:AbortSignal.timeout(125000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({operation:req.body.operation,actor_id:identity[0].id,data:req.body.data??{}})});
   const value=await result.json();res.status(result.status).json(value);
  }catch{res.status(503).json({error:'No se pudo consultar la bandeja de Telegram. No se ha confirmado ninguna operación.'});}
  finally{if(counted)active--;}
 });
}
