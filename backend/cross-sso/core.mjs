import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
const CODE=/^[A-Za-z0-9_-]{43}$/u,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const digest=value=>createHash('sha256').update(value).digest('hex');
export function safeSsoPath(value){
 if(typeof value!=='string'||value.length>2000||!value.startsWith('/')||value.startsWith('//')||/[\\\x00-\x20]/u.test(value))return '/';
 try{const decoded=decodeURIComponent(value);if(decoded.startsWith('//')||/[\\\x00-\x20]/u.test(decoded))return '/';const u=new URL(value,'https://destination.invalid');if(u.origin!=='https://destination.invalid')return '/';for(const key of ['lyn_access','lyn_source','access_token','refresh_token','token','code'])u.searchParams.delete(key);return u.pathname+u.search+u.hash;}catch{return '/';}
}
export function trustedOrigin(value,environment){
 try{const u=new URL(value);if(u.origin!==value||u.username||u.password||u.protocol!=='https:'&&!(environment==='qa'&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error();return u.origin;}catch{throw Error('cross-sso-origin');}
}
export function createCrossSsoHandler(options){
 const {system,peer,environment,store,authenticate,stillActive,createSession}=options;
 if(!['clublyn','superagente'].includes(system)||!['clublyn','superagente'].includes(peer)||system===peer||!['qa','production'].includes(environment))throw Error('cross-sso-config');
 const origin=trustedOrigin(options.origin,environment),peerOrigin=trustedOrigin(options.peerOrigin,environment);
 for(const key of ['incomingToken','outgoingToken'])if(typeof options[key]!=='string'||options[key].length<32)throw Error('cross-sso-credential');
 if(options.incomingToken===options.outgoingToken)throw Error('cross-sso-direction-credentials');
 const fetcher=options.fetcher||fetch;
 function send(res,status,body){res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));}
 async function body(req){
  if(req.body&&typeof req.body==='object'&&!Array.isArray(req.body))return req.body;
  const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>8192)throw Error('body-limit');chunks.push(chunk);}const result=JSON.parse(Buffer.concat(chunks).toString()||'{}');if(!result||typeof result!=='object'||Array.isArray(result))throw Error('body-format');return result;
 }
 return async(req,res,next=()=>{res.statusCode=404;res.end();})=>{
  const url=new URL(req.originalUrl||req.url,origin),path=url.pathname;
  if(!path.startsWith('/api/auth/cross-sso/'))return next();
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
  const ip=String(req.socket?.remoteAddress||'unknown').slice(0,100);
  const audit=(action,result,user=null,reason=null)=>store.audit({action,result,user,reason,system,peer,environment,ip});
  try{
   const enabled=await options.enabled()&&await store.enabled(system,environment);
   if(path.endsWith('/status')&&req.method==='GET')return send(res,200,{enabled,peerOrigin:enabled?peerOrigin:null});
   if(!enabled)return send(res,503,{error:'El acceso cruzado no está activo.'});
   if(req.method!=='POST'||!['/issue','/exchange','/redeem'].some(s=>path==='/api/auth/cross-sso'+s))return send(res,404,{error:'Ruta no disponible.'});
   const action=path.split('/').at(-1);
   if(!await store.allowRate(system+':'+environment+':'+action+':'+ip,30)){await audit(action,false,null,'rate');return send(res,429,{error:'Demasiados intentos. Espera un minuto.'});}
   if(action!=='exchange'&&req.headers.origin!==origin){await audit(action,false,null,'origin');return send(res,403,{error:'Origen no permitido.'});}
   if(action==='exchange'){
    const supplied=String(req.headers.authorization||'').replace(/^Bearer /u,'');
    const good=timingSafeEqual(Buffer.from(digest(supplied),'hex'),Buffer.from(digest(options.incomingToken),'hex'));
    if(!good||req.headers['x-lyn-environment']!==environment){await audit(action,false,null,'credential');return send(res,401,{error:'Credencial no válida.'});}
   }
   const input=await body(req);
   if(action==='issue'){
    const user=await authenticate(req);
    if(!user||!UUID.test(user.id)){await audit(action,false,null,'identity');return send(res,401,{error:'Inicia sesión en el sistema de origen.'});}
    const code=randomBytes(32).toString('base64url'),destinationPath=safeSsoPath(input.path);
    await store.issue({hash:digest(code),user:user.id,system,peer,environment,path:destinationPath});
    await audit(action,true,user.id);
    const target=new URL(destinationPath,peerOrigin);target.searchParams.set('lyn_access',code);
    return send(res,200,{url:target.href,expiresIn:60});
   }
   if(!CODE.test(input.code||'')){await audit(action,false,null,'code');return send(res,401,{error:'Acceso caducado o inválido.'});}
   if(action==='exchange'){
    const grant=await store.claim({hash:digest(input.code),system,peer,environment});
    if(!grant||!await stillActive(grant.user)){await audit(action,false,null,'expired_or_inactive');return send(res,401,{error:'Acceso caducado o no disponible.'});}
    await audit(action,true,grant.user);
    return send(res,200,{schema_version:1,subject:grant.user,path:safeSsoPath(grant.path),issuer:system,audience:peer,environment});
   }
   let remote;
   try{
    const response=await fetcher(peerOrigin+'/api/auth/cross-sso/exchange',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+options.outgoingToken,'X-LYN-Environment':environment},body:JSON.stringify({code:input.code}),redirect:'error',signal:AbortSignal.timeout(3000)});
    if(!response.ok)throw Error('exchange');const raw=await response.text();if(raw.length>4096)throw Error('response-limit');remote=JSON.parse(raw);
    if(remote.schema_version!==1||remote.issuer!==peer||remote.audience!==system||remote.environment!==environment||!UUID.test(remote.subject)||typeof remote.path!=='string')throw Error('exchange-contract');
   }catch{await audit(action,false,null,'exchange');return send(res,502,{error:'No se pudo validar el acceso. Vuelve a abrirlo desde el sistema de origen.'});}
   const session=await createSession(remote.subject);
   if(!session){await audit(action,false,remote.subject,'destination_identity');return send(res,403,{error:'Tu cuenta no tiene acceso a este sistema.'});}
   await audit(action,true,remote.subject);
   return send(res,200,{session,path:safeSsoPath(remote.path)});
  }catch{try{await audit('error',false,null,'internal');}catch{}return send(res,503,{error:'El acceso cruzado no está disponible. Usa el inicio de sesión normal.'});}
 };
}

