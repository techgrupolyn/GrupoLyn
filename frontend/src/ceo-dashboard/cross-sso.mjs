import {capturedCrossSso} from './cross-sso-capture.mjs';
const CODE=/^[A-Za-z0-9_-]{43}$/u;
export function localSsoPath(value){
 if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')||/[\\\x00-\x20]/u.test(value))return '/';
 try{if(/[\\\x00-\x20]/u.test(decodeURIComponent(value))||decodeURIComponent(value).startsWith('//'))return '/';const u=new URL(value,window.location.origin);return u.origin===window.location.origin?u.pathname+u.search+u.hash:'/';}catch{return '/';}
}
export async function openCrossSso({getToken,peerOrigin,path='/',host=window,fetcher=fetch}){
 const popup=host.open('about:blank','_blank');
 if(!popup)throw Error('Permite abrir una pestaña nueva para continuar.');
 popup.opener=null;
 try{
  const token=await getToken();if(!token)throw Error('Inicia sesión antes de continuar.');
  const response=await fetcher('/api/auth/cross-sso/issue',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({path}),redirect:'error'});
  const result=await response.json();if(!response.ok)throw Error(result.error||'No se pudo abrir el otro sistema.');
  const target=new URL(result.url);if(target.origin!==peerOrigin||!CODE.test(target.searchParams.get('lyn_access')||'')||target.username||target.password)throw Error('El enlace de acceso no es válido.');
  popup.location.replace(target.href);
 }catch(error){popup.close();throw error;}
}
export async function receiveCrossSso({acceptSession,host=window,fetcher=fetch,grant=capturedCrossSso}){
 const query=new URLSearchParams(host.location.search);if(!query.has('lyn_access')&&!grant)return;
 const code=grant?.code??query.get('lyn_access');query.delete('lyn_access');query.delete('lyn_source');
 const encoded=query.toString();const clean=host.location.pathname+(encoded?'?'+encoded:'')+host.location.hash;
 // Remove the grant before any asynchronous work or application authentication.
 host.history.replaceState(null,'',clean);
 if(!CODE.test(code||''))throw Error('El acceso ha caducado o no es válido.');
 const response=await fetcher('/api/auth/cross-sso/redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code}),redirect:'error'});
 const result=await response.json();if(!response.ok||!result.session)throw Error(result.error||'No se pudo iniciar sesión.');
 await acceptSession(result.session);
 host.location.replace(localSsoPath(result.path));
}

