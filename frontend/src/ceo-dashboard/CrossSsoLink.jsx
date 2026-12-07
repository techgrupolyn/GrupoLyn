import {useEffect,useState} from 'react';
import {openCrossSso} from './cross-sso.mjs';
export default function CrossSsoLink({href,label='Club LYN ↗',home=false}){
 const [status,setStatus]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{let active=true;void fetch('/api/auth/cross-sso/status').then(r=>r.ok?r.json():null).then(value=>{if(active)setStatus(value);}).catch(()=>{});return()=>{active=false;};},[]);
 const open=async event=>{
  if(busy){event.preventDefault();return;}
  if(!status?.enabled)return;event.preventDefault();setBusy(true);setError('');
  try{const target=href?new URL(href):null;if(target&&target.origin!==status.peerOrigin)throw Error('El enlace no pertenece a Club LYN.');await openCrossSso({peerOrigin:status.peerOrigin,path:target?target.pathname+target.search:'/',getToken:async()=>localStorage.getItem('ceo_token')});}
  catch(e){setError(e.message||'No se pudo abrir Club LYN.');}finally{setBusy(false);}
 };
 if(home&&!status?.enabled)return null;
 return <span><a href={href||status?.peerOrigin||'#'} target="_blank" rel="noopener noreferrer" title="Se abre en una pestaña nueva" onClick={open} aria-disabled={busy} className="inline-block p-2 text-xs underline">{busy?'Abriendo…':label}</a>{error&&<p role="alert" className="text-xs text-red-300">{error}</p>}</span>;
}

