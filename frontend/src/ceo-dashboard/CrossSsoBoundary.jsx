import {capturedCrossSso} from './cross-sso-capture.mjs';
import {useEffect,useRef,useState} from 'react';
import {receiveCrossSso} from './cross-sso.mjs';
export default function CrossSsoBoundary({children}){
 const [receiving]=useState(()=>Boolean(capturedCrossSso||new URLSearchParams(window.location.search).has('lyn_access')));
 const [error,setError]=useState('');const pending=useRef(null);
 useEffect(()=>{if(!receiving)return;let active=true;
  pending.current??=receiveCrossSso({acceptSession:async session=>{
   if(!Number.isSafeInteger(session.usuario?.id)||typeof session.token!=='string'||!session.token)throw Error('Sesión no válida.');
   localStorage.setItem('lyn_ceo_user',JSON.stringify(session.usuario));localStorage.setItem('ceo_token',session.token);
  }});
  pending.current.catch(e=>{if(active)setError(e.message);});return()=>{active=false;};
 },[receiving]);
 if(!receiving)return children;
 return <main className="mx-auto max-w-md p-8"><h1>Acceso al Superagente LYN</h1><p role={error?'alert':'status'}>{error||'Iniciando sesión…'}</p>{error&&<a href="/">Ir al inicio de sesión</a>}</main>;
}

