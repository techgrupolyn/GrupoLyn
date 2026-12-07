import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {ensureProtocolSchema} from '../protocol-storage.ts';
import {saveBudgetQuery} from '../budget-storage.ts';
import {loadProtocolReport,parseProtocolReportFilters} from '../protocol-report.ts';
import {loadProtocolWeeklySnapshot} from '../protocol-weekly.ts';
import type {BudgetLog} from '../budget-agent.ts';
const url=process.env.QA_TEST_DATABASE_URL;
describe.skipIf(!url)('budget audit in isolated PostgreSQL',()=>{
 let admin:Pool,pool:Pool;const schema='budget_audit_qa_'+randomUUID().replaceAll('-','');
 beforeAll(async()=>{
  const u=new URL(url!);if(u.hostname!=='127.0.0.1'||u.pathname!=='/lyn_qa_retest')throw Error('Only isolated loopback QA');
  admin=new Pool({connectionString:url});await admin.query(`create schema ${schema}`);
  pool=new Pool({connectionString:url,options:`-c search_path=${schema},public`});
  await pool.query('create table usuarios(id integer primary key);insert into usuarios values(7)');
  await ensureProtocolSchema(pool);
  await pool.query("insert into agente_protocolos_corpus values($1,now(),'[]',0,true)",['a'.repeat(64)]);
 });
 afterAll(async()=>{await pool?.end();if(admin){await admin.query(`drop schema ${schema} cascade`);await admin.end();}});
 const log=():BudgetLog=>({id:randomUUID(),userId:7,role:'Interiorista',channel:'club_lyn',question:'¿Incluye tabique [PROYECTO:P1]?',answer:'Consulta con el PMC.',classification:'no_urgente',reason:null,area:'presupuestos',topic:'inclusion en presupuesto',sources:[],derivationRole:'PMC',contradiction:null,validation:'ok',corpusVersionId:'a'.repeat(64),model:'synthetic',inputTokens:1,outputTokens:1,latencyMs:2,error:null,tipoConsulta:'presupuesto',fuentePresupuesto:'clublyn',proyectoId:randomUUID(),presupuestoVersionId:'b'.repeat(64),plantillaFileId:null,plantillaRevision:null,resultadoPresupuesto:'no_encontrado',lineasCitadas:[]});
 it('persists the budget discriminator and provenance atomically and excludes it from protocol reports',async()=>{
  const entry=log();await saveBudgetQuery(pool,entry);
  const row=(await pool.query('select tipo_consulta,fuente_presupuesto,proyecto_id,lineas_citadas from agente_protocolos_consultas where id=$1',[entry.id])).rows[0];
  expect(row).toEqual({tipo_consulta:'presupuesto',fuente_presupuesto:'clublyn',proyecto_id:entry.proyectoId,lineas_citadas:[]});
  const filters=parseProtocolReportFilters({minCount:1});expect((await loadProtocolReport(pool,filters)).total).toBe(0);
  const from=new Date(Date.now()-86400000).toISOString(),to=new Date(Date.now()+1000).toISOString();
  const weekly=await loadProtocolWeeklySnapshot(pool,from,to);expect(weekly.preguntas).toEqual([]);expect(weekly.metricas).toEqual([]);
 });
 it('rolls back the base audit insert when the budget metadata cannot be persisted',async()=>{
  const entry=log();entry.proyectoId='invalid-uuid';await expect(saveBudgetQuery(pool,entry)).rejects.toThrow();
  expect((await pool.query('select 1 from agente_protocolos_consultas where id=$1',[entry.id])).rowCount).toBe(0);
 });
});
