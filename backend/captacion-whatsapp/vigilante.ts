// Vigilante de los ciclos de Captación: latido, reinicio automático, alertas a Tech LyN y /health/captacion.
//
// El 03/12/2026 el barrido se colgó y nadie se enteró en cuatro días. Ahora:
//  - Cada ciclo deja su latido al terminar (en memoria, y cada minuto en captacion_estado.ultimo_ciclo_ok_en para saber,
//    tras un reinicio, cuándo fue el último bueno).
//  - Si un ciclo lleva 15 min sin terminar por sí mismo (los colgados se abortan a los 4 min, ver ciclos.ts), avisa y
//    sale con código 1: systemd (Restart=always) levanta el backend en segundos. Como mucho un reinicio por hora. Un
//    ciclo que falla rápido no reinicia: reiniciar no arregla ClickUp caído; eso lo cubre la alerta de errores.
//  - Al 3.er error seguido de un ciclo avisa; cuando todos vuelven a terminar bien, avisa de que se ha recuperado.
//  - Al arrancar tras más de 15 min sin ciclos buenos (backend parado), avisa.
import type { Pool } from 'pg';
import { sinDatosPersonales, type Alertar } from './alertas.ts';
import type { ResultadoCiclo } from './ciclos.ts';

export const SIN_CICLO_MAX_MS = 15 * 60_000;
export const ERRORES_PARA_AVISAR = 3;
const REINICIOS_CADA_MS = 60 * 60_000;
const LATIDO_CADA_MS = 60_000;

type EstadoCiclo = { ultimoFin: number; ultimoOk: number | null; errores: number };
export type Salud = { ok: boolean; ciclos: Record<string, { ultimo_ok_en: string | null; errores_seguidos: number }> };
export type Vigilante = ReturnType<typeof crearVigilante>;

const FORMATO_MADRID = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** «07/12, 11:00 (Madrid)», armado pieza a pieza: toLocaleString cambia de formato según la versión de ICU. */
function hora(ms: number | null): string {
  if (ms === null) return 'ninguno desde que arrancó';
  const p = Object.fromEntries(FORMATO_MADRID.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.day.padStart(2, '0')}/${p.month.padStart(2, '0')}, ${p.hour.padStart(2, '0')}:${p.minute} (Madrid)`;
}

export function crearVigilante(o: { pool: Pick<Pool, 'query'>; alertar: Alertar; salir?: (codigo: number) => void; ahora?: () => number }) {
  const ahora = o.ahora ?? Date.now;
  const salir = o.salir ?? ((codigo: number) => process.exit(codigo));
  const ciclos = new Map<string, EstadoCiclo>();
  let desde: number | null = null;
  let alertaDesde: number | null = null;   // alerta abierta: falta avisar de que se ha recuperado
  let latidoGuardado = 0;
  let reiniciando = false;
  const guardar = (sql: string) => o.pool.query(sql).then(() => undefined, (error) => {
    console.error('[captacion] El vigilante no pudo escribir en la base:', (error as Error).message);
  });

  return {
    async arrancar(nombres: string[]): Promise<void> {
      desde = ahora();
      for (const nombre of nombres) ciclos.set(nombre, { ultimoFin: desde, ultimoOk: null, errores: 0 });
      try {
        const { rows } = await o.pool.query<{ ultimo_ciclo_ok_en: Date | null; alerta_abierta_en: Date | null }>(
          'SELECT ultimo_ciclo_ok_en, alerta_abierta_en FROM captacion_estado');
        const ultimoOk = rows[0]?.ultimo_ciclo_ok_en?.getTime() ?? null;
        if (rows[0]?.alerta_abierta_en) alertaDesde = desde;   // la abrió el vigilante antes de reiniciar: ya avisó
        else if (ultimoOk !== null && desde - ultimoOk > SIN_CICLO_MAX_MS) {
          alertaDesde = desde;
          await guardar('UPDATE captacion_estado SET alerta_abierta_en = NOW()');
          await o.alertar(`🔄 Captación ha vuelto a arrancar tras ${Math.round((desde - ultimoOk) / 60_000)} min sin ciclos. Último ciclo bueno: ${hora(ultimoOk)}. Aviso cuando todo vuelva a ir bien.`);
        }
      } catch (error) {
        console.error('[captacion] El vigilante no pudo leer el estado al arrancar:', (error as Error).message);
      }
    },

    /** Latido: se llama al terminar cada ciclo (crearCiclo → alTerminar). */
    async fin(r: ResultadoCiclo): Promise<void> {
      const t = r.fin.getTime();
      const c = ciclos.get(r.nombre) ?? { ultimoFin: t, ultimoOk: null, errores: 0 };
      ciclos.set(r.nombre, c);
      if (!r.colgado) c.ultimoFin = t;
      if (!r.ok) {
        c.errores += 1;
        if (c.errores === ERRORES_PARA_AVISAR) {
          alertaDesde = t;
          await guardar('UPDATE captacion_estado SET alerta_abierta_en = NOW()');
          await o.alertar(`⚠️ Captación: ${ERRORES_PARA_AVISAR} errores seguidos en «${r.nombre}». Último: ${sinDatosPersonales(r.error ?? 'sin detalle').slice(0, 300)}`);
        }
        return;
      }
      c.errores = 0;
      c.ultimoOk = t;
      if (t - latidoGuardado >= LATIDO_CADA_MS) {
        latidoGuardado = t;
        await guardar('UPDATE captacion_estado SET ultimo_ciclo_ok_en = NOW()');
      }
      const desdeAlerta = alertaDesde;
      if (desdeAlerta !== null && [...ciclos.values()].every((x) => x.errores === 0 && x.ultimoOk !== null && x.ultimoOk >= desdeAlerta)) {
        alertaDesde = null;
        await guardar('UPDATE captacion_estado SET alerta_abierta_en = NULL');
        await o.alertar(`✅ Captación recuperada: los ${ciclos.size} ciclos vuelven a terminar bien.`);
      }
    },

    /** Cada minuto: si algún ciclo lleva 15 min sin terminar por sí mismo, avisa y reinicia el backend. */
    async revisar(): Promise<void> {
      if (reiniciando || desde === null) return;
      const t = ahora();
      const parados = [...ciclos].filter(([, c]) => t - c.ultimoFin > SIN_CICLO_MAX_MS);
      if (!parados.length) return;
      reiniciando = true;
      let puede: boolean;
      try {
        const r = await o.pool.query(`UPDATE captacion_estado SET reinicio_vigilante_en = NOW(), alerta_abierta_en = NOW()
          WHERE reinicio_vigilante_en IS NULL OR reinicio_vigilante_en < NOW() - INTERVAL '1 hour'`);
        puede = r.rowCount === 1;
      } catch (error) {
        console.error('[captacion] El vigilante no pudo leer el último reinicio:', (error as Error).message);
        puede = t - desde >= REINICIOS_CADA_MS;   // sin base: tampoco más de uno por hora
      }
      const lista = parados.map(([nombre, c]) => `«${nombre}» (último ciclo bueno: ${hora(c.ultimoOk)})`).join(', ');
      if (!puede) {
        console.error(`[captacion] ${lista} lleva más de 15 min sin terminar, pero ya hubo un reinicio automático en la última hora`);
        reiniciando = false;
        return;
      }
      await o.alertar(`🔄 Captación: reinicio automático del backend. ${lista} lleva más de 15 min sin terminar ningún ciclo.`);
      salir(1);
    },

    salud(): Salud {
      const t = ahora();
      const detalle: Salud['ciclos'] = {};
      for (const [nombre, c] of ciclos) detalle[nombre] = { ultimo_ok_en: c.ultimoOk === null ? null : new Date(c.ultimoOk).toISOString(), errores_seguidos: c.errores };
      const ok = desde !== null && ciclos.size > 0 && [...ciclos.values()].every((c) => t - (c.ultimoOk ?? desde!) <= SIN_CICLO_MAX_MS);
      return { ok, ciclos: detalle };
    },
  };
}
