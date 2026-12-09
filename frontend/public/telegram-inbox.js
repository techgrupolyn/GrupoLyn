const $=id=>document.getElementById(id),selection=new Map(),edits=new Map(),attempted=new Set();let page=0,state={issues:[],people:[]},busy=false,requestVersion=0;
let roles=[['pmc','Director de proyecto'],['interiorista','Interiorista'],['planimetrista','Planimetrista'],['legal','Legal'],['contabilidad','Contabilidad']];
const el=(tag,text,props={})=>Object.assign(document.createElement(tag),{...(text===undefined?{}:{textContent:text}),...props});
const field=(text,control)=>{const label=el('label',text);label.append(control);return label;};
const button=(text,fn)=>{const b=el('button',text);b.onclick=()=>{if(!busy)void fn();};return b;};
function status(text){$('status').textContent=text;}
const teamMessage = 'Inicia sesión en el Superagente con tu cuenta de equipo vinculada a Club LYN para abrir la bandeja.';
let session, ready = false, loading = 0, generation = 0;
function resetAccess(message) {
  ready = false;
  requestVersion++;
  generation++;
  state = {issues: [], people: []};
  $('accessScope').textContent = message ? 'Acceso sin confirmar' : 'Comprobando acceso';
  $('accessScope').classList.remove('connected');
  for (let i=0;i<4;i++) $('metric'+i).textContent='—';
  edits.clear(); selection.clear(); attempted.clear();
  for (const id of ['issues','context','policy','page','confirmation']) $(id).replaceChildren();
  for (const id of ['project','responsible','group']) $(id).replaceChildren($(id).options[0]);
  for (const id of ['previous','next','review','prepare','classify']) $(id).disabled = true;
  $('confirmation').hidden = true;
  status(message);
}
async function api(operation, data = {}) {
  const token = localStorage.getItem('ceo_token');
  if (!token || token !== session || (operation !== 'access' && !ready)) throw Error(teamMessage);
  const version = generation;
  const response = await fetch('/api/telegram/inbox', {
    method: 'POST', cache: 'no-store',
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
    body: JSON.stringify({operation, data})
  });
  const value = await response.json();
  if (version !== generation || token !== localStorage.getItem('ceo_token')) throw Error('La sesión ha cambiado. Actualiza la bandeja.');
  if (response.status === 401 || response.status === 403) {
    const message = response.status === 401 ? 'Tu sesión ha caducado. Vuelve al panel para iniciar sesión.' :
      value.code === 'team_identity_required' ? teamMessage : 'Tu cuenta no tiene permiso para esta operación. Revisa tus permisos de equipo en Club LYN.';
    resetAccess(message);
    throw Error(message);
  }
  if (!response.ok) throw Error(value.error || 'No se pudo completar la operación. Actualiza la bandeja.');
  return value;
}
function filters(){return{view:$('view').value,group_id:$('group').value,project_id:$('project').value,responsible_id:$('responsible').value,priority:$('priority').value,specialist:$('specialist').value,age_days:$('age').value,offset:page*20};}
async function action(operation,data){busy=true;status('Comprobando…');try{await api(operation,data);if(['edit','draft'].includes(operation))edits.delete(data.id);selection.clear();$('confirmation').hidden=true;await load();if(ready)status('Operación registrada.');}catch(e){status(e.message);}finally{busy=false;}}
function options(select,items,value,text){const prior=select.value;select.replaceChildren(select.options[0]);for(const item of items)select.add(new Option(text(item),value(item)));select.value=prior;}
async function load(){if(!ready)return;loading++;const version=++requestVersion;try{const result=await api('workspace',filters());if(version!==requestVersion)return;state=result;
 $('accessScope').textContent='Bandeja conectada';$('accessScope').classList.add('connected');
 const counts=[result.total,result.issues.filter(i=>i.priority==='urgente').length,result.issues.filter(i=>!i.responsible_id).length,result.issues.filter(i=>i.state==='draft').length];
 counts.forEach((count,index)=>$('metric'+index).textContent=Number(count).toLocaleString('es-ES'));
 options($('project'),result.projects||[],p=>p.id,p=>p.nombre);options($('responsible'),Array.from(new Map(result.people.map(p=>[p.person_id,p])).values()),p=>p.person_id,p=>p.person_name);$('policy').textContent=result.policyReady?'Se aplican las reglas versionadas revisadas por el equipo.':'Reglas de urgencia/reparto pendientes: revisa manualmente la prioridad y la asignación. No se ha supuesto su aprobación.';render();$('page').textContent='Página '+(page+1)+' · '+result.total+' asuntos';$('previous').disabled=page===0;$('next').disabled=(page+1)*20>=result.total;if(!busy)void prepareMissing();}catch(e){status(e.message);}finally{loading--;}}
async function prepareMissing(){
 const missing=state.issues.filter(i=>i.automation_enabled!==false&&i.needs_response&&['open','stale'].includes(i.state)&&!attempted.has(i.id+':'+i.revision)).slice(0,20);
 if(!missing.length||busy)return;for(const i of missing)attempted.add(i.id+':'+i.revision);busy=true;let done=0,failed=0;
 try{for(const i of missing){try{await api('draft',{id:i.id,revision:i.revision,primaryRole:i.primary_role,supportRoles:i.support_roles});done++;}catch{if(!ready)break;failed++;}}}finally{busy=false;}
 if(!ready)return;await load();if(!ready)return;status(done+' borradores preparados; '+failed+' requieren revisión. Ninguna respuesta enviada.');
}
function render(){
 $('issues').replaceChildren();if(!state.issues.length)$('issues').append(el('p','Sin asuntos con estos filtros. Los pendientes de días anteriores se conservan.'));
 for(const i of state.issues){
  const dirty=edits.get(i.id);if(dirty&&dirty.revision!==i.revision){selection.delete(i.id);edits.delete(i.id);status('La conversación cambió. Revisa la nueva versión antes de aprobar.');}
  const saved=edits.get(i.id);
  const card=el('article',undefined,{className:i.priority==='urgente'?'urgent':''});card.append(el('h2',i.topic),el('p',i.group_title+' · '+i.group_type+' · '+i.priority+' · '+i.state),el('p',Math.floor(i.age_seconds/86400)+' días de antigüedad',{className:'muted'}),el('pre',i.source_excerpt));
  const people=state.people.filter(p=>p.group_id===i.group_id),person=el('select');person.add(new Option('Selecciona responsable',''));for(const p of people)person.add(new Option(p.person_name+' · '+p.responsible_role,p.person_id));person.value=i.responsible_id||'';
  const reason=el('input',undefined,{placeholder:'Motivo de asignación, devolución o cierre',maxLength:1000});
  card.append(el('p','Responsable: '+(i.responsible_name||'Por asignar')+' · '+(i.responsible_reason||'Revisar reparto')),field('Persona responsable',person),field('Motivo de revisión',reason));
  const changes=el('div',undefined,{className:'actions'});for(const [name,operation]of [['Asignar responsable','assign'],['No me corresponde','not_mine'],['Marcar como respondido','close']])changes.append(button(name,async()=>{if(reason.value.trim().length<3){status('Escribe el motivo de la revisión.');return;}await action(operation,{id:i.id,revision:i.revision,reason:reason.value,...(operation==='assign'?{responsible_id:person.value}:{})});}));
  changes.append(button('Ver contexto',()=>openContext(i.id)));card.append(changes);
  if(i.needs_response&&!['queued','responded'].includes(i.state)){
   const priority=el('select');for(const p of ['urgente','pendiente','informativo'])priority.add(new Option(p,p));priority.value=i.priority;priority.onchange=()=>void action('decision',{id:i.id,revision:i.revision,priority:priority.value});card.append(field('Revisar prioridad',priority));
   const specialist=el('select');for(const [v,n]of roles)specialist.add(new Option(n,v));specialist.value=saved?.primaryRole??i.primary_role;
   const support=el('select',undefined,{multiple:true});for(const [v,n]of roles)support.add(new Option(n,v,false,(saved?.supportRoles??i.support_roles).includes(v)));
   const instruction=el('input',undefined,{placeholder:'Instrucción para regenerar',maxLength:2000});
   const text=el('textarea',undefined,{value:saved?.text??i.draft??'',maxLength:12000});
   const review=el('input',undefined,{type:'checkbox',checked:selection.get(i.id)?.revision===i.revision,disabled:!!saved||i.state!=='draft'||!i.responsible_id});
   const invalidate=()=>{edits.set(i.id,{revision:i.revision,text:text.value,primaryRole:specialist.value,supportRoles:Array.from(support.selectedOptions).map(o=>o.value)});selection.delete(i.id);review.checked=false;review.disabled=true;$('confirmation').hidden=true;};for(const input of [text,specialist,support])input.oninput=invalidate;
   const supportRoles=()=>Array.from(support.selectedOptions).map(o=>o.value).filter(r=>r!==specialist.value);
   const actions=el('div',undefined,{className:'actions'});actions.append(button(i.draft?'Regenerar':'Preparar borrador',()=>action('draft',{id:i.id,revision:i.revision,primaryRole:specialist.value,supportRoles:supportRoles(),instructions:instruction.value})),button('Guardar edición',()=>action('edit',{id:i.id,revision:i.revision,text:text.value,primaryRole:specialist.value,supportRoles:supportRoles()})));
   card.append(field('Especialista principal (enfoque del texto)',specialist),field('Especialistas de apoyo',support),field('Borrador editable',text),field('Instrucción para regenerar',instruction),actions);
   const close=el('input',undefined,{type:'checkbox',checked:selection.get(i.id)?.closeAfterSend??true});
   review.onchange=()=>{if(review.checked)selection.set(i.id,{revision:i.revision,closeAfterSend:close.checked});else selection.delete(i.id);$('confirmation').hidden=true;};close.onchange=()=>{if(selection.has(i.id))selection.get(i.id).closeAfterSend=close.checked;$('confirmation').hidden=true;};
   card.append(field('He revisado el texto y autorizo enviarlo',review),field('El asunto queda respondido con este envío',close));
  }
  $('issues').append(card);
 }
}
async function openContext(id){try{const d=await api('detail',{id}),box=$('context');box.replaceChildren(el('h2','Contexto y seguimiento'));for(const m of d.context)box.append(el('small',new Date(m.sentAt).toLocaleString('es')+' · '+m.authorType),el('pre',m.text));box.append(el('h3','Historial'));for(const a of d.audit)box.append(el('p',a.created_at+' · '+a.event));for(const j of d.deliveries)box.append(el('p','Envío: '+j.state+(j.last_error?' · '+j.last_error:'')));}catch(e){status(e.message);}}
for(const name of ['group','project','responsible','priority','specialist','age','view'])$(name).onchange=()=>{page=0;selection.clear();$('confirmation').hidden=true;void load();};
$('reload').onclick=()=>void (ready && session===localStorage.getItem('ceo_token') ? load() : initialize());$('previous').onclick=()=>{page=Math.max(0,page-1);selection.clear();void load();};$('next').onclick=()=>{page++;selection.clear();void load();};
$('classify').onclick=()=>{if(!$('group').value){status('Selecciona el grupo que quieres procesar.');return;}void action('classify',{groupId:$('group').value});};
$('prepare').onclick=async()=>{if(busy)return;busy=true;let done=0,failed=0;for(const i of state.issues.filter(i=>i.needs_response&&['open','stale'].includes(i.state))){try{await api('draft',{id:i.id,revision:i.revision,primaryRole:i.primary_role,supportRoles:i.support_roles});done++;}catch{if(!ready)break;failed++;}}busy=false;if(!ready)return;await load();if(!ready)return;status(done+' borradores preparados; '+failed+' requieren revisión. Ningún envío aprobado.');};
$('review').onclick=()=>{const selected=state.issues.filter(i=>i.state==='draft'&&i.responsible_id&&selection.get(i.id)?.revision===i.revision);if(!selected.length){status('Revisa y selecciona los borradores que autorizas enviar.');return;}const box=$('confirmation');box.replaceChildren(el('h2','Revisa los textos y sus destinos'),el('p','Se enviarán con intervalo y dentro de 07:00–22:00 de Madrid.'));for(const i of selected)box.append(el('h3',i.group_title+' · '+i.topic),el('pre',i.draft));box.append(button('Aprobar y enviar lote',()=>action('approve',{reviewed:true,items:selected.map(i=>({id:i.id,...selection.get(i.id)}))})));box.hidden=false;box.scrollIntoView({block:'nearest'});};
async function initialize() {
  session = localStorage.getItem('ceo_token');
  resetAccess('');
  page = 0;
  if (!session) { $('accessScope').textContent = 'Sesión requerida'; status(teamMessage); return; }
  const version = generation;
  try {
    const access = await api('access');
    if (!access.available) { $('accessScope').textContent = 'Cuenta de equipo requerida'; status(teamMessage); return; }
    ready = true;
    const catalog = await api('specialists');
    if (catalog.specialists?.length) roles = catalog.specialists.map(s => [s.id,s.name]);
    options($('specialist'),roles,r=>r[0],r=>r[1]);
    const groups = await api('groups');
    options($('group'),groups,g=>g.id,g=>g.title+' · '+g.type);
    for (const id of ['review','prepare','classify']) $(id).disabled = false;
    await load();
  } catch (error) { if (version === generation) resetAccess(error.message); }
}
$('priority').value = new URLSearchParams(location.search).get('priority') === 'urgente' ? 'urgente' : '';
window.addEventListener('storage', () => { if(session !== localStorage.getItem('ceo_token')) void initialize(); });
await initialize();
setInterval(() => {
  if (document.hidden) return;
  if (session !== localStorage.getItem('ceo_token')) { void initialize(); return; }
  if (ready && !busy && !loading && !document.querySelector('textarea:focus,input:focus,select:focus')) void load();
},15000);
