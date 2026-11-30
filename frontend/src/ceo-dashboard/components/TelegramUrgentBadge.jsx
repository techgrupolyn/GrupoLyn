import {useEffect,useState} from 'react';
export default function TelegramUrgentBadge(){
 const [data,setData]=useState(null),[notice,setNotice]=useState('');
 useEffect(()=>{let cancelled=false;const seen=new Set();const controller=new AbortController();
  const poll=async()=>{const token=localStorage.getItem('ceo_token');if(!token)return;try{const r=await fetch('/api/telegram/inbox',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({operation:'notifications',data:{}}),cache:'no-store',signal:controller.signal});if(!r.ok){if(!cancelled)setData(null);return;}const result=await r.json();if(cancelled)return;setData(result);for(const n of result.notifications??[])if(!seen.has(n.id)){seen.add(n.id);setNotice(n.topic);}}catch{if(!cancelled)setData(null);}};
  void poll();const timer=setInterval(()=>{if(!document.hidden)void poll();},15000);return()=>{cancelled=true;controller.abort();clearInterval(timer);};
 },[]);
 if(!data)return null;
 return <div className="text-xs"><a className={data.urgent?'rounded bg-red-900 px-2 py-1 text-white':'text-gray-300'} href="/telegram-inbox.html?priority=urgente">Telegram · {data.urgent} urgentes</a>{notice&&<p role="alert" className="max-w-64 truncate text-red-300" title={notice}>{notice}</p>}</div>;
}
