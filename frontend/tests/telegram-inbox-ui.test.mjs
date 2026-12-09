import test from'node:test';import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{JSDOM}from'jsdom';
const html=await readFile(new URL('../public/telegram-inbox.html',import.meta.url),'utf8'),script=await readFile(new URL('../public/telegram-inbox.js',import.meta.url),'utf8');
const tick=()=>new Promise(r=>setTimeout(r,15));
async function fixture(missingDraft=false,initialAccess=true){let revision=1,poll;const calls=[],issue={id:'one',topic:'Consulta',group_id:'group',group_title:'Obra <script>',group_type:'obra',priority:'pendiente',state:missingDraft?'open':'draft',revision:1,needs_response:true,responsible_id:'person',responsible_name:'PMC',source_excerpt:'¿Podéis revisar?',draft:missingDraft?null:'Texto guardado',primary_role:'pmc',support_roles:[],age_seconds:90000};
 const dom=new JSDOM(html,{url:'https://ceo.grupolyn.com/telegram-inbox.html',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 w.localStorage.setItem('ceo_token','test-session');let access=initialAccess;
 w.HTMLElement.prototype.scrollIntoView=()=>{};w.setInterval=fn=>{poll=fn;};
 w.fetch=async(url,init)=>{const body=JSON.parse(init.body);calls.push(body);let value;
  if(body.operation==='access')value={available:access};
  else if(body.operation==='specialists')value={specialists:[{id:'pmc',name:'PMC existente'},{id:'presupuestos',name:'Presupuestos'},{id:'general',name:'General'}]};
  else if(body.operation==='draft'){issue.state='draft';issue.draft='Borrador preparado para revisión';revision++;value={};}
  else if(body.operation==='groups')value=[{id:'group',title:'Obra <script>',type:'obra'}];
  else if(body.operation==='workspace')value={issues:[{...issue,revision}],people:[{person_id:'person',person_name:'PMC',group_id:'group',responsible_role:'pmc'}],projects:[{id:'work',nombre:'Obra uno'}],total:1,policyReady:false};
  else value={};return{ok:true,json:async()=>value};};
 w.eval('(async()=>{'+script+'})()');await tick();return{dom,calls,grant:()=>{access=true;},poll:()=>poll(),change:()=>revision++};}
test('CEO daily inbox filters by work, preserves dirty drafts across polls and cannot approve unsaved changes',async()=>{const f=await fixture();try{const d=f.dom.window.document;
 assert.equal(d.querySelector('#issues script'),null);assert.equal(d.querySelector('#project option[value=work]').textContent,'Obra uno');
 const text=d.querySelector('textarea');text.value='Edición sin guardar';text.dispatchEvent(new f.dom.window.Event('input'));await f.poll();await tick();assert.equal(d.querySelector('textarea').value,'Edición sin guardar');
 const review=[...d.querySelectorAll('label')].find(l=>l.textContent.includes('He revisado')).querySelector('input');assert.equal(review.disabled,true);
 f.change();await f.poll();await tick();assert.equal(d.querySelector('textarea').value,'Texto guardado');assert.match(d.getElementById('status').textContent,/conversación cambió/);
 d.getElementById('project').value='work';d.getElementById('project').dispatchEvent(new f.dom.window.Event('change'));await tick();assert.equal(f.calls.filter(c=>c.operation==='workspace').at(-1).data.project_id,'work');
 }finally{f.dom.window.close();}});
test('batch needs individual review and final confirmation, carries the exact revision and close choice',async()=>{const f=await fixture();try{const d=f.dom.window.document;d.getElementById('review').click();assert.equal(d.getElementById('confirmation').hidden,true);
 const labels=[...d.querySelectorAll('label')],r=labels.find(l=>l.textContent.includes('He revisado')).querySelector('input');r.checked=true;r.dispatchEvent(new f.dom.window.Event('change'));
 const close=labels.find(l=>l.textContent.includes('El asunto queda')).querySelector('input');close.checked=false;close.dispatchEvent(new f.dom.window.Event('change'));
 d.getElementById('review').click();assert.equal(d.getElementById('confirmation').hidden,false);assert.ok(!f.calls.some(c=>c.operation==='approve'));d.querySelector('#confirmation button').click();await tick();
 assert.deepEqual(f.calls.find(c=>c.operation==='approve').data,{reviewed:true,items:[{id:'one',revision:1,closeAfterSend:false}]});
 }finally{f.dom.window.close();}});

test('CEO entry prepares missing suggestions with the configured specialist catalog without approving a send',async()=>{const f=await fixture(true);try{await tick();const d=f.dom.window.document;assert.equal(f.calls.filter(c=>c.operation==='draft').length,1);assert.equal(d.querySelector('textarea').value,'Borrador preparado para revisión');assert.ok(d.querySelector('#specialist option[value=presupuestos]'));assert.equal(f.calls.some(c=>c.operation==='approve'),false);}finally{f.dom.window.close();}});

test('unlinked team identity stops background requests and can retry after linking',async()=>{
 const f=await fixture(false,false);
 try{
  await f.poll();await f.poll();
  assert.deepEqual(f.calls.map(c=>c.operation),['access']);assert.equal(f.dom.window.document.getElementById('metric0').textContent,'—');
  assert.match(f.dom.window.document.getElementById('status').textContent,/cuenta de equipo/);
  f.grant();f.dom.window.document.getElementById('reload').click();await tick();
  assert.equal(f.calls.at(-1).operation,'workspace');assert.equal(f.dom.window.document.getElementById('metric0').textContent,'1');
 }finally{f.dom.window.close();}
});

test('urgent badge stops after a forbidden response and resumes for a different session',async()=>{
 const source=await readFile(new URL('../public/telegram-urgent.js',import.meta.url),'utf8');
 const dom=new JSDOM('<lyn-telegram-urgent></lyn-telegram-urgent>',{url:'https://ceo.grupolyn.com/',runScripts:'outside-only',pretendToBeVisual:true});
 try{
  const w=dom.window, calls=[];let poll;
  w.localStorage.setItem('ceo_token','one');w.setInterval=fn=>{poll=fn;return 1;};
  w.fetch=async(url,init)=>{
   const op=JSON.parse(init.body).operation;calls.push(op);
   if(op==='access')return{ok:true,json:async()=>({available:true})};
   if(w.localStorage.getItem('ceo_token')==='one')return{ok:false,status:403};
   return{ok:true,json:async()=>({urgent:2,notifications:[]})};
  };
  w.eval(source);await tick();await poll();await poll();
  assert.deepEqual(calls,['access','notifications']);
  w.localStorage.setItem('ceo_token','two');await poll();
  assert.deepEqual(calls,['access','notifications','access','notifications']);
  assert.match(w.document.querySelector('lyn-telegram-urgent a').textContent,/2/);
 }finally{dom.window.close();}
});
