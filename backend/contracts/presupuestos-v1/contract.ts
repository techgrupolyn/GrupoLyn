// Shared verbatim by Club LYN and Superagente. No DB or provider dependencies.
export type Project = { id: string; codigo: string; nombre: string; tiene_base_vigente: boolean };
export type Line = { linea_id: string; origen: 'base' | 'ampliacion'; ampliacion_numero: number | null; ampliacion_estado: 'vigente' | 'aprobada' | 'pendiente'; partida: string; codigo: string; descripcion: string; cantidad: number; unidad: string; estancia: string };
export type Total = { codigo: string; unidad: string; cantidad: number };
export type Budget = { schema_version: 1; estado: 'ok'; proyecto_id: string; presupuesto_version_id: string; base_vigente_desde: string; lineas: Line[]; totales: Total[] } | { schema_version: 1; estado: 'sin_acceso' | 'sin_base_vigente' };
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v, k));
const str = (v: unknown, limit=10000): v is string => typeof v === 'string' && v.length <= limit;
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e14;
export function validateProjects(value: unknown): asserts value is { schema_version: 1; proyectos: Project[] } {
 if (!object(value) || !exact(value, ['schema_version','proyectos']) || value.schema_version !== 1 || !Array.isArray(value.proyectos) || value.proyectos.length > 1000 || !value.proyectos.every(p => object(p) && exact(p,['id','codigo','nombre','tiene_base_vigente']) && UUID.test(String(p.id)) && str(p.codigo,100) && str(p.nombre,300) && !!p.nombre.trim() && typeof p.tiene_base_vigente === 'boolean') || new Set(value.proyectos.map(p => p.id)).size !== value.proyectos.length) throw new Error('budget-contract');
}
export function validateBudget(value: unknown): asserts value is Budget {
 if (!object(value) || value.schema_version !== 1) throw new Error('budget-contract');
 if (['sin_acceso','sin_base_vigente'].includes(String(value.estado))) {
  if (!exact(value,['schema_version','estado'])) throw new Error('budget-contract'); return;
 }
 if (!exact(value,['schema_version','estado','proyecto_id','presupuesto_version_id','base_vigente_desde','lineas','totales']) || value.estado !== 'ok' || !UUID.test(String(value.proyecto_id)) || !str(value.presupuesto_version_id,128) || !/^[a-f0-9]{32,128}$/u.test(value.presupuesto_version_id) || !str(value.base_vigente_desde,40) || !/^\d{4}-\d{2}-\d{2}T/u.test(value.base_vigente_desde) || !Number.isFinite(Date.parse(value.base_vigente_desde)) || !Array.isArray(value.lineas) || !Array.isArray(value.totales) || value.lineas.length > 5000 || value.totales.length > 5000) throw new Error('budget-contract');
 for (const l of value.lineas) {
  if (!object(l) || !exact(l,['linea_id','origen','ampliacion_numero','ampliacion_estado','partida','codigo','descripcion','cantidad','unidad','estancia']) || !str(l.linea_id,200) || !l.linea_id || !str(l.partida,500) || !str(l.codigo,100) || !l.codigo.trim() || !str(l.descripcion) || !l.descripcion.trim() || !str(l.unidad,50) || !l.unidad.trim() || !str(l.estancia,500) || !number(l.cantidad)) throw new Error('budget-contract');
  if (l.origen === 'base') { if (l.ampliacion_numero !== null || l.ampliacion_estado !== 'vigente' || l.cantidad <= 0) throw new Error('budget-contract'); }
  else if (l.origen !== 'ampliacion' || !Number.isSafeInteger(l.ampliacion_numero) || Number(l.ampliacion_numero) < 1 || !['aprobada','pendiente'].includes(String(l.ampliacion_estado))) throw new Error('budget-contract');
 }
 for (const t of value.totales) if (!object(t) || !exact(t,['codigo','unidad','cantidad']) || !str(t.codigo,100) || !t.codigo.trim() || !str(t.unidad,50) || !t.unidad.trim() || !number(t.cantidad)) throw new Error('budget-contract');
 if (new Set(value.lineas.map(l=>l.linea_id)).size !== value.lineas.length || new Set(value.totales.map(t=>JSON.stringify([t.codigo,t.unidad]))).size !== value.totales.length) throw new Error('budget-contract');
 // Every effective code/unit must have a server total; pending-only rows need none.
 if ((value.lineas as Line[]).some(l=>l.ampliacion_estado!=='pendiente' && !(value.totales as Total[]).some(t=>t.codigo===l.codigo&&t.unidad===l.unidad))) throw new Error('budget-contract');
}
