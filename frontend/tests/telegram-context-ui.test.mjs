import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {JSDOM} from 'jsdom';
const html=await readFile(new URL('../public/telegram-context.html',import.meta.url),'utf8');
test('view filters work/client, renders Telegram safely and uses the existing session header',async()=>{
 const calls=[],rows=[{chat_id:'telegram:one',proyecto_id:'work-one',project_name:'<img src=x onerror=alert(1)>',cliente_id:'client-one',client_name:'Cliente QA',message_count:1},{chat_id:'telegram:two',proyecto_id:'work-two',project_name:'Obra QA',cliente_id:'client-two',client_name:'Otro QA',message_count:2}];
 const dom=new JSDOM(html,{url:'https://ceo.grupolyn.com/telegram-context.html',runScripts:'dangerously',beforeParse(w){w.localStorage.setItem('ceo_token','synthetic-session-only');w.fetch=async(url,init)=>{calls.push({url,init});return{ok:true,json:async()=>({conversations:rows,messages:[]})};};}});
 try{await new Promise(r=>setTimeout(r,30));const d=dom.window.document;assert.equal(d.querySelectorAll('#groups button').length,2);assert.equal(d.getElementById('metric3').textContent,'3');assert.equal(d.querySelector('#groups img'),null);assert.equal(calls[0].init.headers.authorization,'Bearer synthetic-session-only');d.getElementById('project').value='work-two';d.getElementById('project').dispatchEvent(new dom.window.Event('change'));assert.equal(d.querySelectorAll('#groups button').length,1);assert.equal(d.getElementById('metric3').textContent,'2');assert.match(d.querySelector('#groups').textContent,/Telegram/);d.querySelector('#groups button').click();await new Promise(r=>setTimeout(r,10));assert.equal(d.getElementById('detail').hidden,false);assert.equal(d.getElementById('title').textContent,'Obra QA');d.getElementById('project').value='work-one';d.getElementById('project').dispatchEvent(new dom.window.Event('change'));assert.equal(d.getElementById('detail').hidden,true);assert.equal(d.getElementById('analysis').textContent,'');}finally{dom.window.close();}
});
const fixtureRows=[{chat_id:'telegram:one',proyecto_id:'one',project_name:'Obra uno',message_count:1},{chat_id:'telegram:two',proyecto_id:'two',project_name:'Obra dos',message_count:1}];
const tick=()=>new Promise(r=>setTimeout(r,15));
test('older messages can be loaded without losing the current page or implying truncated analysis',async()=>{
 const calls=[],dom=fixtureDom(async url=>{calls.push(url);return{ok:true,json:async()=>url.endsWith('conversations')?{conversations:fixtureRows}:url.includes('before=')?{messages:[{timestamp:Date.now(),remitente:'Equipo',tipo:'text',texto:'Acuerdo anterior'}],nextCursor:null}:{messages:[{timestamp:Date.now(),remitente:'Equipo',tipo:'text',texto:'Mensaje reciente'}],nextCursor:'synthetic-cursor'} };});
 try{await tick();const d=dom.window.document;d.querySelector('#groups button').click();await tick();assert.equal(d.getElementById('earlier').hidden,false);assert.match(d.getElementById('messageScope').textContent,/Hay mensajes anteriores/);d.getElementById('earlier').click();await tick();assert.equal(d.getElementById('earlier').hidden,true);assert.match(d.getElementById('messages').textContent,/Acuerdo anterior.*Mensaje reciente/s);assert.ok(calls.some(url=>url.includes('before=synthetic-cursor')));}finally{dom.window.close();}
});
function fixtureDom(fetchImpl){return new JSDOM(html,{url:'https://ceo.grupolyn.com/telegram-context.html',runScripts:'dangerously',beforeParse(w){w.localStorage.setItem('ceo_token','synthetic-session');w.fetch=(url,options)=>url.endsWith('specialists')?Promise.resolve({ok:true,json:async()=>({specialists:[{id:'general',name:'Agente existente de prueba'}]})}):fetchImpl(url,options);}});}
function switchToSecond(dom){const d=dom.window.document;d.getElementById('project').value='two';d.getElementById('project').dispatchEvent(new dom.window.Event('change'));d.querySelector('#groups button').click();}

test('an unverified citation shows the validation error and cannot leave a previous accepted analysis visible',async()=>{
 let reject=false;
 const dom=fixtureDom(async url=>url.endsWith('analyze')?reject?{ok:false,status:422,json:async()=>({error:'telegram_evidence_not_verified'})}:{ok:true,json:async()=>({source:'Telegram',model:'fixture',text:'Anterior aceptado'})}:{ok:true,json:async()=>url.endsWith('conversations')?{conversations:fixtureRows}:{messages:[{timestamp:Date.now(),remitente:'Equipo',tipo:'text',texto:'Mensaje'}]}});
 try{await tick();const d=dom.window.document;d.querySelector('#groups button').click();await tick();d.getElementById('analyze').click();await tick();assert.match(d.getElementById('analysis').textContent,/Anterior aceptado/);
 reject=true;d.getElementById('analyze').click();await tick();assert.equal(d.getElementById('analysis').textContent,'');assert.match(d.getElementById('status').textContent,/No se pudo verificar la evidencia/);assert.ok(!d.getElementById('status').textContent.includes('No hay texto'));assert.equal(d.getElementById('analyze').disabled,false);
 }finally{dom.window.close();}
});
test('a delayed response from the old work cannot replace messages in the new selection',async()=>{
 let finishOld;const dom=fixtureDom(async url=>({ok:true,json:async()=>url.endsWith('conversations')?{conversations:fixtureRows}:url.includes('telegram%3Aone')?await new Promise(r=>{finishOld=r;}):{messages:[{timestamp:Date.now(),remitente:'Equipo',tipo:'text',texto:'Mensaje de la obra dos'}]}}));
 try{await tick();const d=dom.window.document;d.querySelector('#groups button').click();await tick();assert.equal(typeof finishOld,'function');switchToSecond(dom);await tick();finishOld({messages:[{timestamp:Date.now(),remitente:'Equipo',tipo:'text',texto:'Respuesta antigua de la obra uno'}]});await tick();assert.equal(d.getElementById('title').textContent,'Obra dos');assert.match(d.getElementById('messages').textContent,/Mensaje de la obra dos/);assert.ok(!d.getElementById('messages').textContent.includes('Respuesta antigua'));}finally{dom.window.close();}
});
test('an analysis that finishes after switching works cannot appear under the new work',async()=>{
 let finishAnalysis;const dom=fixtureDom(async url=>({ok:true,json:async()=>url.endsWith('conversations')?{conversations:fixtureRows}:url.endsWith('analyze')?await new Promise(r=>{finishAnalysis=r;}):{messages:[{timestamp:Date.now(),remitente:'Equipo',tipo:'text',texto:'Mensaje de prueba'}]}}));
 try{await tick();const d=dom.window.document;d.querySelector('#groups button').click();await tick();d.getElementById('analyze').click();await tick();assert.equal(typeof finishAnalysis,'function');switchToSecond(dom);await tick();finishAnalysis({source:'Telegram',model:'synthetic',text:'Análisis antiguo de la obra uno'});await tick();assert.equal(d.getElementById('title').textContent,'Obra dos');assert.equal(d.getElementById('analysis').textContent,'');assert.ok(!d.getElementById('status').textContent.includes('Análisis guardado'));}finally{dom.window.close();}
});
test('a filter combination with results clears the previous empty-state message',async()=>{
 const rows=fixtureRows.map((r,i)=>({...r,cliente_id:'client-'+i,client_name:'Cliente '+i})),dom=fixtureDom(async()=>({ok:true,json:async()=>({conversations:rows})}));
 try{await tick();const d=dom.window.document;d.getElementById('client').value='client-0';d.getElementById('client').dispatchEvent(new dom.window.Event('change'));d.getElementById('project').value='two';d.getElementById('project').dispatchEvent(new dom.window.Event('change'));assert.match(d.getElementById('status').textContent,/No hay conversaciones/);d.getElementById('project').value='one';d.getElementById('project').dispatchEvent(new dom.window.Event('change'));assert.equal(d.querySelectorAll('#groups button').length,1);assert.equal(d.getElementById('status').textContent,'');}finally{dom.window.close();}
});
test('date filtering is applied explicitly and the same period goes to message lookup and analysis',async()=>{
 const calls=[],dom=fixtureDom(async(url,init)=>{calls.push({url,init});return{ok:true,json:async()=>url.endsWith('conversations')?{conversations:fixtureRows}:url.endsWith('analyze')?{source:'Telegram',model:'fixture',text:'Resumen del periodo',messageCount:1}:{messages:[{timestamp:Date.now(),remitente:'Equipo',tipo:'text',texto:'Mensaje del periodo'}]}};});
 try{await tick();const d=dom.window.document;d.querySelector('#groups button').click();await tick();assert.equal(d.getElementById('specialist').options[0].textContent,'Agente existente de prueba');d.getElementById('from').value='2026-11-01T10:00';d.getElementById('to').value='2026-11-12T18:00';d.getElementById('applyPeriod').click();await tick();assert.match(d.getElementById('messageScope').textContent,/periodo seleccionado/);assert.ok(calls.some(c=>c.url.includes('&from=')&&c.url.includes('&to=')));d.getElementById('analyze').click();await tick();const body=JSON.parse(calls.find(c=>c.url.endsWith('analyze')).init.body);assert.ok(body.from&&body.to);assert.equal(body.specialistId,'general');assert.match(d.getElementById('analysis').textContent,/Resumen del periodo/);
 }finally{dom.window.close();}
});

for(const testOnly of [true,false])test('the conversation page states its authenticated server scope: testOnly='+testOnly,async()=>{
 const dom=fixtureDom(async()=>({ok:true,json:async()=>({testOnly,conversations:[]})}));
 try{await tick();assert.match(dom.window.document.getElementById('scope').textContent,testOnly?/Grupos de prueba/:/Grupos reales autorizados por Club LYN/);}finally{dom.window.close();}
});

test('a complete period containing only attachments cannot submit an empty analysis',async()=>{
 const calls=[];
 const dom=fixtureDom(async url=>{calls.push(url);return{ok:true,json:async()=>url.endsWith('conversations')?{conversations:fixtureRows}:{messages:[]}};});
 try{
  await tick();const d=dom.window.document;d.querySelector('#groups button').click();await tick();
  assert.equal(d.getElementById('analyze').disabled,true);d.getElementById('analyze').click();
  assert.equal(calls.some(url=>url.endsWith('analyze')),false);
 }finally{dom.window.close();}
});
