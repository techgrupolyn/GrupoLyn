// Captación · WhatsApp automático cuando un lead entra en «e1 EN ESPERA». Ver docs/CAPTACION_WHATSAPP_ESPERA.md.
//
//   ensureCaptacionWhatsApp(pool)          esquema aditivo (en ensureDatabaseSchema)
//   createCaptacionWhatsApp(pool, env)     receptores (router, antes de express.json) y procesos en segundo plano
//   registrarApiCaptacion(app, deps)       historial de avisos para el Dashboard
//
// Apagado por defecto: sin CAPTACION_WHATSAPP_ENABLED=true y CLICKUP_API_TOKEN, los receptores responden 404 y no
// arranca ningún proceso.
import pg, { type Pool } from 'pg';
import { crearAlertaTech, type Alertar } from './alertas.ts';
import { crearCiclo, type OpcionesCiclo } from './ciclos.ts';
import { crearClienteClickUp, type ClienteClickUp } from './clickup.ts';
import { crearEnviador, type Enviar } from './cloud-api.ts';
import { configCaptacionDesdeEnv } from './config.ts';
import { barrer, procesarAtrasados, procesarAvisos, procesarCopias, procesarInbox } from './proceso.ts';
import { crearRouterWebhooks } from './rutas.ts';
import { crearVigilante, type Vigilante } from './vigilante.ts';

export { ensureCaptacionWhatsApp } from './schema.ts';
export { registrarApiCaptacion } from './rutas.ts';

const INTERVALO_INBOX_MS = 5_000;
const INTERVALO_AVISOS_MS = 10_000;
const INTERVALO_VIGILANTE_MS = 60_000;

/**
 * Pool de PostgreSQL propio de Captación, con límites. El pool general del backend no tiene ninguno: esperar un cliente
 * libre, una consulta bloqueada por un FOR UPDATE o un socket medio caído podía colgar un ciclo para siempre (causa
 * más probable del 03/12/2026). Con pool propio, Captación tampoco puede dejar sin conexiones al resto del backend.
 */
export function crearPoolCaptacion(connectionString: string): Pool {
  return new pg.Pool({
    connectionString,
    max: 3,
    connectionTimeoutMillis: 10_000,   // esperar un cliente libre
    idleTimeoutMillis: 30_000,
    keepAlive: true,                   // detecta sockets medio caídos
    statement_timeout: 30_000,         // lo corta PostgreSQL
    lock_timeout: 10_000,              // esperar un FOR UPDATE de otro
    query_timeout: 35_000,             // lo corta el cliente si el servidor no contesta
  });
}

export function createCaptacionWhatsApp(pool: Pool, env: NodeJS.ProcessEnv = process.env, deps: { clickup?: ClienteClickUp; enviar?: Enviar | null; vigilante?: Vigilante; alertar?: Alertar } = {}) {
  const config = configCaptacionDesdeEnv(env);
  const minutosBarrido = Number(env.CAPTACION_BARRIDO_MINUTOS || 5);
  const clickup = config ? deps.clickup ?? crearClienteClickUp(config.clickup) : null;
  const enviar = deps.enviar !== undefined ? deps.enviar : config?.cloud ? crearEnviador(config.cloud) : null;
  const alertar = deps.alertar ?? crearAlertaTech(env);
  const vigilante = deps.vigilante ?? crearVigilante({ pool, alertar });
  // Latido: cada ciclo informa al vigilante al terminar, fallar o abortarse.
  const latido: OpcionesCiclo = { alTerminar: (r) => void vigilante.fin(r).catch((e) => console.error('[captacion] Vigilante:', (e as Error).message)) };

  const avisos = crearCiclo('envío de avisos', async (signal) => {
    if (!config) return;
    while (!signal.aborted && (await procesarAvisos(pool, config, enviar, new Date(), 10, alertar)) > 0) { /* siguiente lote */ }
    while (!signal.aborted && (await procesarCopias(pool, config, enviar)) > 0) { /* siguiente lote */ }
    while (!signal.aborted && (await procesarAtrasados(pool, config, enviar, alertar)) > 0) { /* siguiente lote */ }
  }, latido);
  const inbox = crearCiclo('bandeja de ClickUp', async (signal) => {
    if (!clickup) return;
    while (!signal.aborted && (await procesarInbox(pool, clickup)) > 0) { /* siguiente lote */ }
    avisos();
  }, latido);
  const barrido = crearCiclo('barrido de leads en espera', async (signal) => {
    if (!clickup) return;
    const r = await barrer(pool, clickup, new Date(), signal);
    if (r.nuevas || r.salidas || r.linea_base) console.log(JSON.stringify({ msg: 'captacion_barrido', ...r }));
    if (r.nuevas) avisos();
  }, latido);

  return {
    router: crearRouterWebhooks(pool, config, inbox, () => vigilante.salud()),
    start() {
      if (!config) {
        if (env.CAPTACION_WHATSAPP_ENABLED === 'true') console.warn('[captacion] CAPTACION_WHATSAPP_ENABLED=true sin CLICKUP_API_TOKEN: el aviso por WhatsApp no arranca');
        return;
      }
      if (!config.cloud) console.warn('[captacion] Sin WHATSAPP_CLOUD_TOKEN / CAPTACION_WHATSAPP_PLANTILLA: los avisos se registran pero no se envían');
      for (const r of [config.remitentes.alto, config.remitentes.base]) {
        if (!r.numeroId) console.warn(`[captacion] ${r.nombre} sin número en la Cloud API (CAPTACION_WHATSAPP_REMITENTE_${r.clave.toUpperCase()}_NUMERO_ID): sus avisos esperan`);
      }
      if (config.cloud?.plantillaCopia) {
        for (const r of [config.remitentes.alto, config.remitentes.base]) {
          if (!r.copiaA) console.warn(`[captacion] ${r.nombre} sin WhatsApp para la copia (CAPTACION_WHATSAPP_REMITENTE_${r.clave.toUpperCase()}_COPIA o _TELEFONO): sus avisos salen sin copia`);
        }
      }
      if (config.soloTelefonos) console.warn(`[captacion] MODO QA: solo se escribe a ${config.soloTelefonos.length} teléfono(s) de CAPTACION_WHATSAPP_SOLO_TELEFONOS`);
      if (!config.clickup.webhookSecret) console.warn('[captacion] Sin CAPTACION_CLICKUP_WEBHOOK_SECRET: solo el barrido detecta las entradas en e1');
      if (config.cloud && !config.cloud.appSecret) console.warn('[captacion] Sin WHATSAPP_CLOUD_APP_SECRET: no se reciben los estados de entrega');
      if (!Number.isFinite(minutosBarrido) || minutosBarrido < 1) throw new Error('CAPTACION_BARRIDO_MINUTOS debe ser >= 1');
      void vigilante.arrancar(['envío de avisos', 'bandeja de ClickUp', 'barrido de leads en espera']).finally(() => {
        for (const [tarea, ms] of [[inbox, INTERVALO_INBOX_MS], [avisos, INTERVALO_AVISOS_MS], [barrido, minutosBarrido * 60_000]] as const) {
          tarea();
          setInterval(tarea, ms).unref();
        }
        setInterval(() => void vigilante.revisar(), INTERVALO_VIGILANTE_MS).unref();
      });
    },
  };
}
