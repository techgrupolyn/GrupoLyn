// Procesado en segundo plano del aviso de Captación, todo sobre PostgreSQL con SKIP LOCKED:
//
//   procesarInbox     webhooks de ClickUp → entradas y salidas de e1 (crea el aviso pendiente)
//   barrer            leads en e1 según ClickUp → entradas que no llegaron por webhook, y salidas
//   procesarAvisos    avisos pendientes → teléfono, horario, envío de la plantilla con reintentos
//   procesarCopias    avisos enviados → copia al WhatsApp del comercial (a quién se escribió), con reintentos
//   procesarAtrasados avisos que llegaron tarde (incidencia) → lista con enlaces de ClickUp a Tech LyN y al comercial
//   aplicarEstados    webhooks de estado de Meta → entregado, leído o fallido
//
// Nada de esto modifica el lead en ClickUp ni bloquea su avance: un aviso fallido solo queda registrado.
import type { Pool } from 'pg';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { notifyTech } from '../netelip/processing.ts';
import { sinDatosPersonales, type Alertar } from './alertas.ts';
import { InvalidPhone, toE164 } from '../netelip/phone.ts';
import { cambiosDeEtapa, mismaEtapa, type ClienteClickUp, type Tarea, type WebhookClickUp } from './clickup.ts';
import { ErrorCloud, type Enviar, type EstadoMeta } from './cloud-api.ts';
import { dentroDeHorario, elegirRemitente, nombreParaCopia, valoresPlantilla, type ConfigCaptacion } from './config.ts';
import { fijarLineaBase, registrarEntrada, registrarSalida } from './solicitudes.ts';

type Db = Pick<Pool, 'query' | 'connect'>;

const INBOX_MAX_INTENTOS = 10;
/** Esperas entre intentos de envío: 4 intentos en total en unos 20 minutos. */
export const ESPERAS_REINTENTO_SEGUNDOS = [60, 300, 900];
const ESPERA_FUERA_DE_HORARIO_MS = 10 * 60_000;
const ESPERA_SIN_CLOUD_MS = 5 * 60_000;
/** Un aviso que nunca se intentó y lleva más de esto desde la entrada en e1 llega tarde: no se manda al lead. */
export const ATRASO_MAXIMO_MS = 2 * 3_600_000;
const ATRASADOS_POR_MENSAJE = 10;   // los enlaces van en una variable de la plantilla (sin saltos de línea)
const enlaceClickUp = (taskId: string) => `https://app.clickup.com/t/${taskId}`;
/** UPDATE … RETURNING no respeta el ORDER BY de la subconsulta: devuelve las filas en el orden del disco. */
const EN_DUDA = 'en_duda: el proceso cayó mientras se enviaba; pudo salir o no, así que no se reenvía';
const alertarPorWebhook: Alertar = (texto) => notifyTech(texto, {});
const porId = <T extends { id: string }>(filas: T[]) => filas.sort((a, b) => Number(a.id) - Number(b.id));

const fechaTarea = (t: Tarea, ...extra: (string | number | undefined)[]) =>
  new Date(Math.max(...[t.date_updated, ...extra].map(Number).filter(Number.isFinite), 0));

// --- Webhooks de ClickUp -------------------------------------------------------------------------

export async function aceptarWebhookClickUp(pool: Pick<Pool, 'query'>, payload: unknown): Promise<void> {
  await pool.query('INSERT INTO captacion_clickup_inbox (payload) VALUES ($1)', [JSON.stringify(payload)]);
}

/** Aplica un webhook de ClickUp. Devuelve cuántas solicitudes nuevas creó. */
export async function aplicarWebhookClickUp(pool: Db, clickup: ClienteClickUp, payload: WebhookClickUp & { date_created?: string }): Promise<number> {
  const taskId = payload.task_id ? String(payload.task_id) : null;
  if (!taskId) return 0;
  const leadEnLista = async () => {
    const tarea = await clickup.tarea(taskId);
    if (!tarea || tarea.parent || !clickup.esDeLaLista(tarea)) return null;   // solo tareas padre de la lista
    return { tarea, lead: await clickup.lead(tarea) };
  };

  if (payload.event === 'taskCreated') {
    // Un lead creado ya en e1. La fecha es la de la última actualización leída: cualquier webhook de ese mismo
    // cambio de etapa que llegue después tendrá una fecha anterior o igual y contará como la misma solicitud.
    const encontrado = await leadEnLista();
    if (!encontrado || !mismaEtapa(encontrado.lead.etapa, clickup.etapaEspera)) return 0;
    const r = await registrarEntrada(pool, { taskId, solicitud: `clickup:${taskId}:creada`, origen: 'webhook',
      fecha: fechaTarea(encontrado.tarea, (encontrado.tarea as { date_created?: string }).date_created), lead: encontrado.lead });
    return r === 'nueva' ? 1 : 0;
  }
  if (payload.event !== 'taskUpdated') return 0;

  const { etapa } = await clickup.campos();
  const cambios = cambiosDeEtapa(payload, etapa, clickup.etapaEspera).sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
  let nuevas = 0;
  for (const cambio of cambios) {
    if (cambio.sale) await registrarSalida(pool, taskId, cambio.fecha);
    if (!cambio.entra) continue;
    const encontrado = await leadEnLista();
    if (!encontrado) return nuevas;
    const r = await registrarEntrada(pool, { taskId, solicitud: `clickup:${taskId}:${cambio.historyId}`, origen: 'webhook', fecha: cambio.fecha, lead: encontrado.lead });
    if (r === 'nueva') nuevas++;
  }
  return nuevas;
}


type FilaInbox = { id: string; payload: WebhookClickUp; intentos: number };

/** Procesa un lote de la bandeja. Devuelve cuántas filas se terminaron (bien o mal). */
export async function procesarInbox(pool: Db, clickup: ClienteClickUp, limite = 20): Promise<number> {
  const { rows } = await pool.query<FilaInbox>(
    `UPDATE captacion_clickup_inbox SET intentos = intentos + 1, siguiente_intento = NOW() + INTERVAL '2 minutes'
     WHERE id IN (SELECT id FROM captacion_clickup_inbox WHERE estado = 'pendiente' AND siguiente_intento <= NOW()
                  ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, payload, intentos`, [limite]);
  for (const row of rows) {
    try {
      const nuevas = await aplicarWebhookClickUp(pool, clickup, row.payload);
      await pool.query(`UPDATE captacion_clickup_inbox SET estado = 'hecho', procesado_en = NOW(), ultimo_error = NULL, payload = '{}'::jsonb WHERE id = $1`, [row.id]);
      if (nuevas) console.log(JSON.stringify({ msg: 'captacion_solicitudes_nuevas', origen: 'webhook', task_id: row.payload.task_id, nuevas }));
    } catch (error) {
      const mensaje = (error as Error).message.slice(0, 500);
      const final = row.intentos >= INBOX_MAX_INTENTOS;
      // Espera creciente: 1, 2, 4… minutos (máx. 1 h). Mientras tanto, el barrido recoge la entrada si la hay.
      await pool.query(
        `UPDATE captacion_clickup_inbox SET estado = $2, ultimo_error = $3, siguiente_intento = NOW() + make_interval(mins => $4) WHERE id = $1`,
        [row.id, final ? 'fallido' : 'pendiente', mensaje, Math.min(2 ** (row.intentos - 1), 60)]);
      if (final) await notifyTech('Captación: webhook de ClickUp sin procesar', { inbox_id: row.id, error: mensaje });
    }
  }
  return rows.length;
}

// --- Barrido -------------------------------------------------------------------------------------

/** `signal`: abortado por el tiempo máximo del ciclo, deja de registrar entradas y no marca el barrido como hecho. */
export async function barrer(pool: Db, clickup: ClienteClickUp, ahora = new Date(), signal?: AbortSignal): Promise<{ nuevas: number; salidas: number; linea_base: number }> {
  const inicio = ahora;
  const tareas = await clickup.enEspera();
  const { rows: [estado] } = await pool.query<{ linea_base_en: Date | null }>('SELECT linea_base_en FROM captacion_estado');
  if (!estado?.linea_base_en) {
    await fijarLineaBase(pool, tareas.map((t) => t.id), inicio);
    return { nuevas: 0, salidas: 0, linea_base: tareas.length };
  }
  const enClickUp = new Set(tareas.map((t) => t.id));
  const { rows } = await pool.query<{ clickup_task_id: string; cambio_en: Date }>(
    'SELECT clickup_task_id, cambio_en FROM captacion_lead_espera WHERE en_espera');
  const yaEnEspera = new Set(rows.map((r) => r.clickup_task_id));
  let nuevas = 0;
  for (const tarea of tareas) {
    signal?.throwIfAborted();
    if (yaEnEspera.has(tarea.id)) continue;
    // Fecha: la mayor entre el inicio del barrido y la última actualización de la tarea (reloj de ClickUp), para
    // que el webhook de esta misma entrada, si llega después, cuente como la misma solicitud.
    const fecha = fechaTarea(tarea, inicio.getTime());
    // Cuándo entró de verdad: la última actualización de la tarea (si después la tocaron, sale más tarde y como mucho
    // se manda un aviso que podía ir en la lista, nunca al revés).
    const actualizada = fechaTarea(tarea);
    const estimada = actualizada.getTime() > 0 && actualizada < inicio ? actualizada : null;
    const r = await registrarEntrada(pool, { taskId: tarea.id, solicitud: `barrido:${tarea.id}:${fecha.getTime()}`, origen: 'barrido', fecha, estimada, lead: await clickup.lead(tarea) });
    if (r === 'nueva') nuevas++;
  }
  let salidas = 0;
  for (const row of rows) {
    signal?.throwIfAborted();
    // Solo si ya estaba en espera antes de empezar el barrido: una entrada aplicada mientras tanto no se deshace.
    if (enClickUp.has(row.clickup_task_id) || row.cambio_en.getTime() >= inicio.getTime()) continue;
    if (await registrarSalida(pool, row.clickup_task_id, inicio)) salidas++;
  }
  await pool.query('UPDATE captacion_estado SET ultimo_barrido_en = $1', [inicio]);
  return { nuevas, salidas, linea_base: 0 };
}

// --- Envío ---------------------------------------------------------------------------------------

export type Telefono = { e164: string } | { motivo: string };

/** Teléfono para WhatsApp: E.164 válido y que no sea un fijo (los fijos no tienen WhatsApp). */
export function telefonoParaWhatsApp(original: string | null): Telefono {
  if (!original || !original.trim()) return { motivo: 'sin_telefono: el lead no tiene teléfono en ClickUp' };
  let e164: string;
  try {
    e164 = toE164(original);
  } catch (error) {
    if (error instanceof InvalidPhone) return { motivo: 'telefono_no_valido: el teléfono del lead no es un número válido' };
    throw error;
  }
  if (parsePhoneNumberFromString(e164)?.getType() === 'FIXED_LINE') return { motivo: 'telefono_fijo: el teléfono del lead es un fijo, sin WhatsApp' };
  return { e164 };
}

/**
 * Lead de prueba del equipo: el nombre de la tarea lleva «NO USAR» o la palabra «prueba» (convención de Captación:
 * «PRUEBA captación ABCD 9 (no usar)», «prueba Mateo-Roger(NO USAR)»). Sus teléfonos suelen ser inventados y
 * podrían ser de alguien real, así que nunca se les escribe.
 */
export function esLeadDePrueba(nombre: string | null | undefined): boolean {
  const texto = String(nombre || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return /no\s*usar/.test(texto) || /(^|[^a-z])prueba([^a-z]|$)/.test(texto);
}

type FilaAviso = { id: string; clickup_task_id: string; entrada_en: Date; entrada_estimada_en: Date | null; lead_nombre: string | null; telefono_original: string | null; presupuesto: string | null; intentos: number; motivo: string | null; envio_en_curso_en: Date | null };

/** Envía los avisos pendientes. Devuelve cuántos se trataron. */
export async function procesarAvisos(pool: Db, config: ConfigCaptacion, enviar: Enviar | null, ahora = new Date(), limite = 10, alertar: Alertar = alertarPorWebhook): Promise<number> {
  const { rows } = await pool.query<FilaAviso>(
    `UPDATE captacion_whatsapp_avisos SET siguiente_intento = NOW() + INTERVAL '5 minutes'
     WHERE id IN (SELECT id FROM captacion_whatsapp_avisos WHERE estado = 'pendiente' AND siguiente_intento <= NOW()
                  ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, clickup_task_id, entrada_en, entrada_estimada_en, lead_nombre, telefono_original, presupuesto, intentos, motivo, envio_en_curso_en`, [limite]);
  const actualizar = (id: string, sql: string, params: unknown[]) =>
    pool.query(`UPDATE captacion_whatsapp_avisos SET ${sql}, actualizado_en = NOW() WHERE id = $1`, [id, ...params]);
  const esperar = (id: string, ms: number, motivo: string) =>
    actualizar(id, 'siguiente_intento = $2, motivo = $3', [new Date(ahora.getTime() + ms), motivo]);

  for (const aviso of porId(rows)) {
    // CA-7: el proceso cayó (o se colgó más que la reserva) a mitad del envío. Mejor un lead sin aviso, que Tech LyN
    // revisa, que dos avisos iguales.
    if (aviso.envio_en_curso_en) {
      await actualizar(aviso.id, `estado = 'no_enviado', motivo = $2, envio_en_curso_en = NULL`, [EN_DUDA]);
      await alertar(`⚠️ Captación: un aviso quedó a medias por una caída y no se reenvía para no duplicarlo. Comprobad si el lead lo recibió: ${enlaceClickUp(aviso.clickup_task_id)}`);
      continue;
    }
    // Modo QA: con lista de teléfonos permitidos, las tareas de prueba sí se procesan (la lista ya protege).
    if (!config.soloTelefonos && esLeadDePrueba(aviso.lead_nombre)) {
      await actualizar(aviso.id, `estado = 'no_enviado', motivo = $2`, ['prueba: tarea de prueba del equipo («NO USAR» o «prueba» en el nombre)']);
      continue;
    }
    const telefono = telefonoParaWhatsApp(aviso.telefono_original);
    if ('motivo' in telefono) {
      await actualizar(aviso.id, `estado = 'no_enviado', motivo = $2`, [telefono.motivo]);
      continue;
    }
    if (config.soloTelefonos && !config.soloTelefonos.includes(telefono.e164)) {
      await actualizar(aviso.id, `estado = 'no_enviado', telefono_e164 = $2, motivo = $3`,
        [telefono.e164, 'qa: el teléfono no está en CAPTACION_WHATSAPP_SOLO_TELEFONOS']);
      continue;
    }
    // Llega tarde por una incidencia (nunca se intentó: ni reintentos ni espera por horario o configuración): no se le
    // escribe al lead; va en la lista de atrasados a Tech LyN y al comercial (procesarAtrasados).
    const entrada = aviso.entrada_estimada_en ?? aviso.entrada_en;
    if (aviso.intentos === 0 && aviso.motivo === null && ahora.getTime() - entrada.getTime() > ATRASO_MAXIMO_MS) {
      const comercial = elegirRemitente(aviso.presupuesto, config.remitentes);
      const destino = config.cloud?.plantillaAtrasados && comercial.numeroId && comercial.copiaA
        && (!config.soloTelefonos || config.soloTelefonos.includes(comercial.copiaA)) ? comercial.copiaA : null;
      await actualizar(aviso.id, `estado = 'no_enviado', telefono_e164 = $2, motivo = $3, remitente = $4, remitente_numero_id = $5, atrasado_en = $6,
        atrasado_destino = $7, atrasado_estado = CASE WHEN $7::text IS NULL THEN NULL ELSE 'pendiente' END, atrasado_siguiente_intento = $6`,
        [telefono.e164, `atrasado: ${Math.round((ahora.getTime() - entrada.getTime()) / 60_000)} min en espera sin aviso por una incidencia; va en la lista al comercial`,
          comercial.nombre, comercial.numeroId, ahora, destino]);
      continue;
    }
    if (ahora.getTime() - aviso.entrada_en.getTime() > config.caducidadMinutos * 60_000) {
      await actualizar(aviso.id, `estado = 'no_enviado', telefono_e164 = $2, motivo = $3`,
        [telefono.e164, `caducado: más de ${config.caducidadMinutos} min desde la entrada en espera sin poder enviarlo`]);
      continue;
    }
    // Comercial que llamará: Ernesto con presupuesto >= umbral, Victor por debajo o sin él. El WhatsApp sale de su numeroId
    // (por defecto el número general) y, si la plantilla lo pide, anuncia su nombre y su fijo de Netelip.
    const remitente = elegirRemitente(aviso.presupuesto, config.remitentes);
    if (!enviar || !config.cloud) {
      await esperar(aviso.id, ESPERA_SIN_CLOUD_MS, 'sin_configuracion: falta la configuración de la Cloud API de WhatsApp');
      continue;
    }
    if (!remitente.numeroId) {
      await esperar(aviso.id, ESPERA_SIN_CLOUD_MS, `sin_configuracion: ${remitente.nombre} aún no tiene número en la Cloud API`);
      continue;
    }
    // Variables de la plantilla (nombre del cliente, nombre y fijo del comercial). Si falta alguna del comercial,
    // espera: nunca sale incompleta.
    const parametros = valoresPlantilla(config.cloud.parametros, remitente, aviso.lead_nombre);
    if (!parametros) {
      await esperar(aviso.id, ESPERA_SIN_CLOUD_MS, `sin_configuracion: ${remitente.nombre} no tiene CAPTACION_WHATSAPP_REMITENTE_${remitente.clave.toUpperCase()}_TELEFONO para la plantilla`);
      continue;
    }
    if (!dentroDeHorario(config.horario, ahora)) {
      await esperar(aviso.id, ESPERA_FUERA_DE_HORARIO_MS, 'fuera_de_horario: se enviará al abrir la franja de envío');
      continue;
    }
    const anunciado = config.cloud.parametros.includes('telefono') ? remitente.telefonoLlamada : null;
    // Copia al comercial: solo si hay plantilla de copia y a dónde mandarla (por defecto, su fijo con WhatsApp Business).
    // En modo QA, solo si su WhatsApp también está en la lista: así las pruebas no le llegan al comercial sin querer.
    const copiaA = config.cloud.plantillaCopia && remitente.copiaA && (!config.soloTelefonos || config.soloTelefonos.includes(remitente.copiaA))
      ? remitente.copiaA : null;
    const intento = aviso.intentos + 1;
    try {
      await actualizar(aviso.id, 'envio_en_curso_en = NOW()', []);
      const { wamid } = await enviar(telefono.e164, remitente.numeroId, parametros);
      await actualizar(aviso.id, `estado = 'enviado', envio_en_curso_en = NULL, intentos = $2, telefono_e164 = $3, wamid = $4, plantilla = $5, enviado_en = $6, motivo = NULL,
        remitente = $7, remitente_numero_id = $8, telefono_anunciado = $9,
        copia_destino = $10, copia_estado = CASE WHEN $10::text IS NULL THEN NULL ELSE 'pendiente' END, copia_siguiente_intento = NOW()`,
        [intento, telefono.e164, wamid, config.cloud.plantilla, ahora, remitente.nombre, remitente.numeroId, anunciado, copiaA]);
      console.log(JSON.stringify({ msg: 'captacion_aviso_enviado', aviso_id: aviso.id, task_id: aviso.clickup_task_id }));
    } catch (error) {
      const reintentable = !(error instanceof ErrorCloud) || error.reintentable;
      const mensaje = (error as Error).message.slice(0, 500);
      if (reintentable && intento <= ESPERAS_REINTENTO_SEGUNDOS.length) {
        await actualizar(aviso.id, 'envio_en_curso_en = NULL, intentos = $2, telefono_e164 = $3, motivo = $4, siguiente_intento = $5',
          [intento, telefono.e164, `reintento: ${mensaje}`, new Date(ahora.getTime() + ESPERAS_REINTENTO_SEGUNDOS[intento - 1] * 1000)]);
      } else {
        await actualizar(aviso.id, `estado = 'fallido', envio_en_curso_en = NULL, intentos = $2, telefono_e164 = $3, motivo = $4, fallido_en = $5, remitente = $6, remitente_numero_id = $7`,
          [intento, telefono.e164, `envio_fallido: ${mensaje}`, ahora, remitente.nombre, remitente.numeroId]);
        await notifyTech('Captación: aviso de WhatsApp fallido', { aviso_id: aviso.id, task_id: aviso.clickup_task_id, intentos: intento, error: mensaje });
      }
    }
  }
  return rows.length;
}

// --- Copia al comercial ---------------------------------------------------------------------------

type FilaCopia = { id: string; clickup_task_id: string; lead_nombre: string | null; telefono_e164: string; remitente_numero_id: string; copia_destino: string; copia_intentos: number; copia_en_curso_en: Date | null };

/**
 * Manda al WhatsApp del comercial la copia de cada aviso enviado: «{{1}} ({{2}})», nombre y teléfono del lead. El número
 * general no lo ve nadie (Jean, 19/11/2026), así el comercial sabe a quién se escribió. Un fallo de la copia nunca
 * toca el aviso al lead: se reintenta como el aviso y, si sigue fallando, queda copia_estado = 'fallida' y avisa a
 * soporte técnico. Devuelve cuántas se trataron.
 */
export async function procesarCopias(pool: Db, config: ConfigCaptacion, enviar: Enviar | null, ahora = new Date(), limite = 10): Promise<number> {
  const plantilla = config.cloud?.plantillaCopia;
  if (!enviar || !plantilla) return 0;
  const { rows } = await pool.query<FilaCopia>(
    `UPDATE captacion_whatsapp_avisos SET copia_siguiente_intento = NOW() + INTERVAL '5 minutes'
     WHERE id IN (SELECT id FROM captacion_whatsapp_avisos WHERE copia_estado = 'pendiente' AND copia_siguiente_intento <= NOW()
                  ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, clickup_task_id, lead_nombre, telefono_e164, remitente_numero_id, copia_destino, copia_intentos, copia_en_curso_en`, [limite]);
  const actualizar = (id: string, sql: string, params: unknown[]) =>
    pool.query(`UPDATE captacion_whatsapp_avisos SET ${sql}, actualizado_en = NOW() WHERE id = $1`, [id, ...params]);

  for (const copia of porId(rows)) {
    if (copia.copia_en_curso_en) {   // CA-7: cayó a mitad del envío; no se repite
      await actualizar(copia.id, `copia_estado = 'fallida', copia_motivo = $2, copia_en_curso_en = NULL`, [EN_DUDA]);
      continue;
    }
    const intento = copia.copia_intentos + 1;
    try {
      await actualizar(copia.id, 'copia_en_curso_en = NOW()', []);
      const { wamid } = await enviar(copia.copia_destino, copia.remitente_numero_id, [nombreParaCopia(copia.lead_nombre), copia.telefono_e164], plantilla);
      await actualizar(copia.id, `copia_estado = 'enviada', copia_en_curso_en = NULL, copia_intentos = $2, copia_wamid = $3, copia_enviada_en = $4, copia_motivo = NULL`,
        [intento, wamid, ahora]);
    } catch (error) {
      const reintentable = !(error instanceof ErrorCloud) || error.reintentable;
      const mensaje = (error as Error).message.slice(0, 500);
      if (reintentable && intento <= ESPERAS_REINTENTO_SEGUNDOS.length) {
        await actualizar(copia.id, 'copia_en_curso_en = NULL, copia_intentos = $2, copia_motivo = $3, copia_siguiente_intento = $4',
          [intento, `reintento: ${mensaje}`, new Date(ahora.getTime() + ESPERAS_REINTENTO_SEGUNDOS[intento - 1] * 1000)]);
      } else {
        await actualizar(copia.id, `copia_estado = 'fallida', copia_en_curso_en = NULL, copia_intentos = $2, copia_motivo = $3`, [intento, `envio_fallido: ${mensaje}`]);
        await notifyTech('Captación: copia del aviso al comercial fallida', { aviso_id: copia.id, task_id: copia.clickup_task_id, intentos: intento, error: mensaje });
      }
    }
  }
  return rows.length;
}

// --- Leads atrasados ------------------------------------------------------------------------------

type FilaAtrasado = { id: string; clickup_task_id: string; remitente: string | null; remitente_numero_id: string | null; atrasado_destino: string | null; atrasado_intentos: number };

/**
 * Leads que llegaron tarde por una incidencia (más de 2 h sin aviso): no reciben el WhatsApp y alguien tiene que
 * llamarlos. Manda a Tech LyN la lista con sus enlaces de ClickUp (una sola vez por lead) y al comercial la plantilla
 * de atrasados, por el mismo WhatsApp que las copias, en su franja horaria y con reintentos. Sin teléfonos ni nombres
 * de leads: solo enlaces. Devuelve cuántos se trataron.
 */
export async function procesarAtrasados(pool: Db, config: ConfigCaptacion, enviar: Enviar | null, alertar: Alertar, ahora = new Date(), limite = 50): Promise<number> {
  // 1. Tech LyN: se marca antes de avisar (como mucho una vez; si la alerta no sale, queda en el log).
  const { rows: nuevos } = await pool.query<FilaAtrasado>(
    `UPDATE captacion_whatsapp_avisos SET atrasado_tech_en = NOW()
     WHERE id IN (SELECT id FROM captacion_whatsapp_avisos WHERE atrasado_en IS NOT NULL AND atrasado_tech_en IS NULL
                  ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, clickup_task_id, remitente, remitente_numero_id, atrasado_destino, atrasado_intentos`, [limite]);
  if (nuevos.length) {
    const grupos = new Map<string, string[]>();
    for (const f of porId(nuevos)) {
      const clave = `${f.remitente ?? 'sin comercial'} ${f.atrasado_destino ? '(se le avisa por WhatsApp)' : '(no se le puede avisar por WhatsApp: reenviádselo)'}`;
      grupos.set(clave, [...(grupos.get(clave) ?? []), enlaceClickUp(f.clickup_task_id)]);
    }
    await alertar([`🕑 Captación: ${nuevos.length} lead(s) llevan más de 2 h en espera sin aviso automático por una incidencia. No se les envía el WhatsApp: hay que llamarlos.`,
      ...[...grupos].map(([clave, enlaces]) => `• ${clave}:\n${enlaces.join('\n')}`)].join('\n'));
  }

  // 2. Comercial: plantilla de atrasados, con varios enlaces por mensaje.
  const plantilla = config.cloud?.plantillaAtrasados;
  if (!enviar || !plantilla || !dentroDeHorario(config.horario, ahora)) return nuevos.length;
  const { rows } = await pool.query<FilaAtrasado>(
    `UPDATE captacion_whatsapp_avisos SET atrasado_siguiente_intento = NOW() + INTERVAL '5 minutes'
     WHERE id IN (SELECT id FROM captacion_whatsapp_avisos WHERE atrasado_estado = 'pendiente' AND atrasado_siguiente_intento <= NOW()
                  ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, clickup_task_id, remitente, remitente_numero_id, atrasado_destino, atrasado_intentos`, [limite]);
  const grupos = new Map<string, FilaAtrasado[]>();
  for (const f of porId(rows)) {
    const clave = `${f.atrasado_destino}|${f.remitente_numero_id}`;
    grupos.set(clave, [...(grupos.get(clave) ?? []), f]);
  }
  for (const filas of grupos.values()) {
    for (let i = 0; i < filas.length; i += ATRASADOS_POR_MENSAJE) {
      const lote = filas.slice(i, i + ATRASADOS_POR_MENSAJE);
      const ids = lote.map((f) => f.id);
      const enlaces = lote.map((f) => enlaceClickUp(f.clickup_task_id));
      const intento = Math.max(...lote.map((f) => f.atrasado_intentos)) + 1;
      try {
        await enviar(lote[0].atrasado_destino!, lote[0].remitente_numero_id!, [String(lote.length), enlaces.join(' · ')], plantilla);
        await pool.query(`UPDATE captacion_whatsapp_avisos SET atrasado_estado = 'avisado', atrasado_intentos = $2, atrasado_avisado_en = $3, actualizado_en = NOW()
          WHERE id = ANY($1::bigint[])`, [ids, intento, ahora]);
      } catch (error) {
        const reintentable = !(error instanceof ErrorCloud) || error.reintentable;
        if (reintentable && intento <= ESPERAS_REINTENTO_SEGUNDOS.length) {
          await pool.query(`UPDATE captacion_whatsapp_avisos SET atrasado_intentos = $2, atrasado_siguiente_intento = $3, actualizado_en = NOW() WHERE id = ANY($1::bigint[])`,
            [ids, intento, new Date(ahora.getTime() + ESPERAS_REINTENTO_SEGUNDOS[intento - 1] * 1000)]);
        } else {
          await pool.query(`UPDATE captacion_whatsapp_avisos SET atrasado_estado = 'fallido', atrasado_intentos = $2, actualizado_en = NOW() WHERE id = ANY($1::bigint[])`, [ids, intento]);
          await alertar(`⚠️ Captación: no se pudo avisar por WhatsApp a ${lote[0].remitente ?? 'el comercial'} de ${lote.length} lead(s) atrasado(s) (${sinDatosPersonales((error as Error).message).slice(0, 200)}). Reenviádselo:\n${enlaces.join('\n')}`);
        }
      }
    }
  }
  return nuevos.length + rows.length;
}

// --- Estados de Meta -----------------------------------------------------------------------------

/**
 * Aplica los estados de entrega. Nunca retrocede (leído no vuelve a entregado aunque los webhooks lleguen
 * desordenados) y un fallo de Meta posterior al envío marca el aviso como fallido con su código.
 */
export async function aplicarEstados(pool: Pick<Pool, 'query'>, estados: EstadoMeta[]): Promise<number> {
  let aplicados = 0;
  for (const e of estados) {
    let sql: string;
    let params: unknown[];
    if (e.estado === 'failed') {
      sql = `UPDATE captacion_whatsapp_avisos SET estado = 'fallido', fallido_en = $2, motivo = $3, actualizado_en = NOW()
             WHERE wamid = $1 AND estado IN ('pendiente','enviado','entregado')`;
      params = [e.wamid, e.fecha, `meta_failed: ${e.error ?? 'sin detalle'}`];
    } else if (e.estado === 'delivered') {
      sql = `UPDATE captacion_whatsapp_avisos SET estado = CASE WHEN estado = 'enviado' THEN 'entregado' ELSE estado END,
               entregado_en = COALESCE(entregado_en, $2), actualizado_en = NOW()
             WHERE wamid = $1 AND estado IN ('enviado','entregado','leido')`;
      params = [e.wamid, e.fecha];
    } else if (e.estado === 'read') {
      sql = `UPDATE captacion_whatsapp_avisos SET estado = 'leido', leido_en = COALESCE(leido_en, $2),
               entregado_en = COALESCE(entregado_en, $2), actualizado_en = NOW()
             WHERE wamid = $1 AND estado IN ('enviado','entregado','leido')`;
      params = [e.wamid, e.fecha];
    } else continue;   // sent: ya está como enviado desde la respuesta de la API
    const r = await pool.query(sql, params);
    aplicados += r.rowCount ?? 0;
  }
  return aplicados;
}
