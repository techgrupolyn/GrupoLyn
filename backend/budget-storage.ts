import type { Pool } from 'pg';
import { UUID } from './contracts/presupuestos-v1/contract.ts';
import type { BudgetLog } from './budget-agent.ts';
import { saveProtocolQuery } from './protocol-storage.ts';

// Identity comes from the authenticated server session, never from a browser ID.
export async function resolveClubBudgetIdentity(pool: Pool, sessionId: number): Promise<string | null> {
  if (!Number.isSafeInteger(sessionId) || sessionId < 1) return null;
  const result = await pool.query<{ external_auth_user_id: string }>(
    "select external_auth_user_id from usuarios where id=$1 and activo=true and auth_provider='supabase'", [sessionId]);
  const id = result.rows[0]?.external_auth_user_id;
  return UUID.test(id || '') ? id : null;
}

export async function loadBudgetPrivacyPeople(pool: Pool) {
  const result = await pool.query<{ id: string; name: string; alias: string }>(
    "SELECT 'cliente:'||id::text AS id,CONCAT_WS(' ',nombre,apellido) AS name,nombre AS alias FROM clientes UNION ALL SELECT 'empleado:'||id::text AS id,CONCAT_WS(' ',nombre,apellido) AS name,nombre AS alias FROM empleados");
  return result.rows.filter(p => p.name?.trim()).map(p => ({ id: p.id, name: p.name, aliases: p.alias ? [p.alias] : [] }));
}

export async function saveBudgetQuery(pool: Pool, log: BudgetLog): Promise<void> {
  // Keep the existing consultation audit and the budget provenance atomic.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await saveProtocolQuery(client as unknown as Pool, log);
    await client.query(`UPDATE agente_protocolos_consultas SET tipo_consulta='presupuesto',fuente_presupuesto=$2,
      proyecto_id=$3,presupuesto_version_id=$4,resultado_presupuesto=$5,lineas_citadas=$6::jsonb WHERE id=$1`,
      [log.id, log.fuentePresupuesto, log.proyectoId, log.presupuestoVersionId, log.resultadoPresupuesto, JSON.stringify(log.lineasCitadas)]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
