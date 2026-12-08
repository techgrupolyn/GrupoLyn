// Aviso por WhatsApp de Captación contra PostgreSQL de QA local: el SQL real de esquema, solicitudes, barrido, envío
// y estados de Meta. Los escenarios del ticket, uno por bloque. ClickUp y la Cloud API van simulados.
// Trabaja en un esquema propio que se borra al terminar; no toca las tablas del esquema public.
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClienteClickUp, Tarea } from '../captacion-whatsapp/clickup.ts';
import { ErrorCloud, type Enviar } from '../captacion-whatsapp/cloud-api.ts';
import type { ConfigCaptacion } from '../captacion-whatsapp/config.ts';
import { aplicarEstados, aplicarWebhookClickUp, barrer, procesarAtrasados, procesarAvisos, procesarCopias } from '../captacion-whatsapp/proceso.ts';
import { ensureCaptacionWhatsApp } from '../captacion-whatsapp/schema.ts';
import { crearVigilante } from '../captacion-whatsapp/vigilante.ts';

vi.mock('../netelip/processing.ts', () => ({ notifyTech: vi.fn(async () => undefined) }));

const databaseUrl = process.env.QA_TEST_DATABASE_URL;
const ESQUEMA = `captacion_whatsapp_test_${process.pid}`;
const ETAPA = { id: 'f-etapa', name: 'ETAPA_CRM', type: 'drop_down', type_config: { options: [
  { id: 'o1', name: 'e1 EN ESPERA', orderindex: 0 }, { id: 'o2', name: 'e2 CONTACTADO', orderindex: 1 }] } };

const config: ConfigCaptacion = {
  clickup: { token: 'pk', lista: '901211441576', campoEtapa: 'ETAPA_CRM', etapaEspera: 'e1 EN ESPERA', campoTelefono: 'contact_phone_number', campoPresupuesto: 'Presupuesto formulario', webhookSecret: 's' },
  cloud: { token: 't', versionApi: 'v23.0', plantilla: 'aviso_llamada', idioma: 'es_ES', appSecret: 's', verifyToken: 'v', parametros: [], plantillaCopia: null, plantillaAtrasados: null },
  remitentes: { umbral: 100000, alto: { clave: 'alto', nombre: 'Ernesto', numeroId: 'n-ernesto', telefonoLlamada: '+34 865 60 83 43', copiaA: '+34865608343' }, base: { clave: 'base', nombre: 'Victor', numeroId: 'n-victor', telefonoLlamada: '+34 865 45 61 34', copiaA: '+34865456134' } },
  horario: null,
  caducidadMinutos: 720,
  soloTelefonos: null,
};

type Lt = { etapa: string; telefono: string | null; actualizada: number; parent?: string; presupuesto?: string; nombre?: string };

/** ClickUp simulado: un mapa de tareas con su etapa y teléfono. */
function clickupFalso(tareas: Map<string, Lt>): ClienteClickUp {
  const aTarea = (id: string): Tarea => {
    const t = tareas.get(id)!;
    return { id, name: t.nombre ?? `Lead ${id}`, parent: t.parent ?? null, list: { id: '901211441576' }, date_updated: String(t.actualizada),
      custom_fields: [{ id: 'f-etapa', name: 'ETAPA_CRM', value: t.etapa }, { id: 'f-tel', name: 'contact_phone_number', value: t.telefono }] };
  };
  return {
    etapaEspera: 'e1 EN ESPERA',
    campos: async () => ({ etapa: ETAPA, telefono: { id: 'f-tel', name: 'contact_phone_number' }, presupuesto: null }),
    tarea: async (id) => (tareas.has(id) ? aTarea(id) : null),
    esDeLaLista: () => true,
    enEspera: async () => [...tareas.keys()].filter((id) => tareas.get(id)!.etapa === 'o1' && !tareas.get(id)!.parent).map(aTarea),
    lead: async (t) => ({ taskId: t.id, nombre: t.name ?? null, telefono: tareas.get(t.id)!.telefono, etapa: tareas.get(t.id)!.etapa === 'o1' ? 'e1 EN ESPERA' : 'e2 CONTACTADO', presupuesto: tareas.get(t.id)!.presupuesto ?? null }),
  };
}

const cambio = (taskId: string, historyId: string, fecha: number, antes: string | null, despues: string) => ({
  event: 'taskUpdated', task_id: taskId,
  history_items: [{ id: historyId, date: String(fecha), field: 'custom_field', before: antes, after: despues, custom_field: { id: 'f-etapa', name: 'ETAPA_CRM' } }],
});

describe.skipIf(!databaseUrl)('Captación · WhatsApp a leads en espera en PostgreSQL QA local', () => {
  let pool: Pool;
  let tareas: Map<string, Lt>;
  let clickup: ClienteClickUp;
  const avisos = async (taskId?: string) => (await pool.query(
    `SELECT solicitud, clickup_task_id, origen, estado, motivo, telefono_e164, wamid, intentos, enviado_en, entregado_en, leido_en, fallido_en
     FROM captacion_whatsapp_avisos ${taskId ? 'WHERE clickup_task_id = $1' : ''} ORDER BY id`, taskId ? [taskId] : [])).rows;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    const localPort = url.port === '15439' || (process.env.CI === 'true' && url.port === '5432');
    if (url.hostname !== '127.0.0.1' || !localPort || url.pathname !== '/lyn_qa_retest') throw new Error('Solo QA local');
    const admin = new Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${ESQUEMA}`);
    await admin.end();
    pool = new Pool({ connectionString: databaseUrl, max: 4, options: `-c search_path=${ESQUEMA}` });
    await ensureCaptacionWhatsApp(pool);
    await ensureCaptacionWhatsApp(pool);   // idempotente
  });

  afterAll(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${ESQUEMA} CASCADE`);
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE captacion_whatsapp_avisos, captacion_lead_espera, captacion_clickup_inbox; UPDATE captacion_estado SET linea_base_en = NULL, ultimo_barrido_en = NULL, ultimo_ciclo_ok_en = NULL, reinicio_vigilante_en = NULL, alerta_abierta_en = NULL');
    tareas = new Map();
    clickup = clickupFalso(tareas);
  });

  it('línea base: los leads que ya estaban en e1 al activar el módulo no reciben nada', async () => {
    tareas.set('viejo', { etapa: 'o1', telefono: '612345678', actualizada: Date.parse('2026-10-01T10:00:00Z') });
    expect(await barrer(pool, clickup, new Date('2026-11-13T09:00:00Z'))).toEqual({ nuevas: 0, salidas: 0, linea_base: 1 });
    expect(await barrer(pool, clickup, new Date('2026-11-13T09:05:00Z'))).toEqual({ nuevas: 0, salidas: 0, linea_base: 0 });
    expect(await avisos()).toEqual([]);
  });

  it('CA-1: un barrido abortado por el tiempo máximo deja de registrar entradas y no se da por hecho', async () => {
    await barrer(pool, clickup, new Date('2026-11-13T09:00:00Z'));   // línea base vacía
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
    const control = new AbortController();
    control.abort(new Error('barrido superó 4 min'));
    await expect(barrer(pool, clickup, new Date(), control.signal)).rejects.toThrow('superó 4 min');
    expect(await avisos()).toEqual([]);
    const { rows: [estado] } = await pool.query('SELECT ultimo_barrido_en FROM captacion_estado');
    expect(estado.ultimo_barrido_en).toEqual(new Date('2026-11-13T09:00:00Z'));
  });

  it('vigilante: guarda el latido, reinicia como mucho una vez por hora y recuerda la alerta abierta tras el reinicio', async () => {
    let t = Date.now();
    const alertas: string[] = [];
    const salidas: number[] = [];
    const nuevo = () => crearVigilante({ pool, alertar: async (x) => { alertas.push(x); }, salir: (c) => { salidas.push(c); }, ahora: () => t });
    const ciclos = ['barrido de leads en espera'];
    const primero = nuevo();
    await primero.arrancar(ciclos);
    await primero.fin({ nombre: ciclos[0], ok: true, colgado: false, error: null, inicio: new Date(t), fin: new Date(t) });
    const estado = async () => (await pool.query('SELECT ultimo_ciclo_ok_en, reinicio_vigilante_en, alerta_abierta_en FROM captacion_estado')).rows[0];
    expect((await estado()).ultimo_ciclo_ok_en).not.toBeNull();

    t += 16 * 60_000;
    await primero.revisar();
    expect(salidas).toEqual([1]);
    expect((await estado()).alerta_abierta_en).not.toBeNull();

    // El backend vuelve a arrancar: no repite la alerta (ya la mandó el vigilante) y no reinicia otra vez en la misma hora.
    alertas.length = 0;
    const segundo = nuevo();
    await segundo.arrancar(ciclos);
    expect(alertas).toEqual([]);
    t += 16 * 60_000;
    await segundo.revisar();
    expect(salidas).toEqual([1]);

    // Cuando vuelve a ir bien avisa de la recuperación y cierra la alerta en la base.
    await segundo.fin({ nombre: ciclos[0], ok: true, colgado: false, error: null, inicio: new Date(t), fin: new Date(t) });
    expect(alertas).toEqual([expect.stringMatching(/recuperad/i)]);
    expect((await estado()).alerta_abierta_en).toBeNull();
  });

  describe('leads atrasados (más de 2 h en espera sin aviso por una incidencia)', () => {
    const HORA = 3_600_000;
    const conLista: ConfigCaptacion = { ...config, cloud: { ...config.cloud!, plantillaCopia: 'copia', plantillaAtrasados: 'captacion_leads_atrasados' } };
    const capturar = () => { const alertas: string[] = []; return { alertas, alertar: async (t: string) => { alertas.push(t); } }; };

    it('CA-5/CA-8: no reciben el WhatsApp; Tech LyN y el comercial reciben la lista con enlaces de ClickUp, una sola vez', async () => {
      await barrer(pool, clickup);   // línea base vacía
      // Entró hace 3 h y el barrido lo descubre ahora (la caída se tragó el webhook)…
      tareas.set('tarde', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() - 3 * HORA, nombre: 'Ana Mir' });
      await barrer(pool, clickup);
      // …y otro cuyo webhook de hace 3 h se procesa ahora.
      tareas.set('tarde2', { etapa: 'o1', telefono: '612345679', actualizada: Date.now() - 3 * HORA });
      await aplicarWebhookClickUp(pool, clickup, cambio('tarde2', 'h1', Date.now() - 3 * HORA, 'o2', 'o1'));
      const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.lista' });
      await procesarAvisos(pool, conLista, enviar);
      expect(enviar).not.toHaveBeenCalled();
      expect(await avisos()).toEqual([
        expect.objectContaining({ clickup_task_id: 'tarde', estado: 'no_enviado', motivo: expect.stringMatching(/^atrasado:/) }),
        expect.objectContaining({ clickup_task_id: 'tarde2', estado: 'no_enviado', motivo: expect.stringMatching(/^atrasado:/) }),
      ]);

      const { alertas, alertar } = capturar();
      await procesarAtrasados(pool, conLista, enviar, alertar);
      expect(alertas).toHaveLength(1);
      expect(alertas[0]).toContain('https://app.clickup.com/t/tarde');
      expect(alertas[0]).toContain('https://app.clickup.com/t/tarde2');
      expect(alertas[0]).toContain('Victor');
      expect(alertas[0]).not.toMatch(/612|Ana Mir/);
      expect(enviar).toHaveBeenCalledTimes(1);
      expect(enviar).toHaveBeenCalledWith('+34865456134', 'n-victor', ['2', 'https://app.clickup.com/t/tarde · https://app.clickup.com/t/tarde2'], 'captacion_leads_atrasados');

      // Otra vuelta (o un reinicio): no se repite nada.
      await pool.query('UPDATE captacion_whatsapp_avisos SET atrasado_siguiente_intento = NOW()');
      await procesarAtrasados(pool, conLista, enviar, alertar);
      expect(alertas).toHaveLength(1);
      expect(enviar).toHaveBeenCalledTimes(1);
      expect((await pool.query('SELECT atrasado_estado FROM captacion_whatsapp_avisos ORDER BY id')).rows).toEqual([{ atrasado_estado: 'avisado' }, { atrasado_estado: 'avisado' }]);
    });

    it('CA-6: el que lleva 1 h 50 min sí recibe el aviso y el comercial la copia; no va a la lista', async () => {
      await barrer(pool, clickup);
      tareas.set('justo', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() - 110 * 60_000 });
      await barrer(pool, clickup);
      const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.1' });
      await procesarAvisos(pool, conLista, enviar);
      await procesarCopias(pool, conLista, enviar);
      expect(enviar).toHaveBeenCalledWith('+34612345678', 'n-victor', []);
      expect(enviar).toHaveBeenCalledWith('+34865456134', 'n-victor', ['Lead justo', '+34612345678'], 'copia');
      const { alertas, alertar } = capturar();
      expect(await procesarAtrasados(pool, conLista, enviar, alertar)).toBe(0);
      expect(alertas).toEqual([]);
    });

    it('esperar por el horario no es atrasarse: el que entró a las 19:00 y esperó la noche sale a las 7:00', async () => {
      await barrer(pool, clickup);
      tareas.set('noche', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() - 3 * HORA });
      await aplicarWebhookClickUp(pool, clickup, cambio('noche', 'h1', Date.now() - 3 * HORA, 'o2', 'o1'));
      await pool.query(`UPDATE captacion_whatsapp_avisos SET motivo = 'fuera_de_horario: se enviará al abrir la franja de envío'`);
      const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.1' });
      await procesarAvisos(pool, conLista, enviar);
      expect(enviar).toHaveBeenCalledWith('+34612345678', 'n-victor', []);
    });

    it('fuera de horario, Tech LyN recibe la lista al momento y el comercial espera a que abra la franja', async () => {
      await barrer(pool, clickup);
      tareas.set('tarde', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() - 3 * HORA });
      await barrer(pool, clickup);
      const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.lista' });
      await procesarAvisos(pool, conLista, enviar);
      const { alertas, alertar } = capturar();
      await procesarAtrasados(pool, { ...conLista, horario: { desde: 0, hasta: 0 } }, enviar, alertar);
      expect(alertas).toHaveLength(1);
      expect(enviar).not.toHaveBeenCalled();
      await procesarAtrasados(pool, conLista, enviar, alertar);
      expect(enviar).toHaveBeenCalledWith('+34865456134', 'n-victor', ['1', 'https://app.clickup.com/t/tarde'], 'captacion_leads_atrasados');
      expect(alertas).toHaveLength(1);
    });

    it('sin plantilla de atrasados, Tech LyN recibe la lista y se le pide reenviarla; si el WhatsApp al comercial falla, también avisa', async () => {
      await barrer(pool, clickup);
      tareas.set('tarde', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() - 3 * HORA });
      await barrer(pool, clickup);
      const enviar = vi.fn<Enviar>().mockRejectedValue(new ErrorCloud('HTTP 400 · código 132001 · plantilla inexistente para +34612345678', false, '132001'));
      await procesarAvisos(pool, config, enviar);
      const sinPlantilla = capturar();
      await procesarAtrasados(pool, config, enviar, sinPlantilla.alertar);
      expect(enviar).not.toHaveBeenCalled();
      expect(sinPlantilla.alertas).toEqual([expect.stringMatching(/reenvi/i)]);

      tareas.set('tarde2', { etapa: 'o1', telefono: '612345679', actualizada: Date.now() - 3 * HORA });
      await barrer(pool, clickup);
      await procesarAvisos(pool, conLista, enviar);
      const falla = capturar();
      await procesarAtrasados(pool, conLista, enviar, falla.alertar);
      expect(enviar).toHaveBeenCalledTimes(1);
      expect(falla.alertas).toHaveLength(2);
      expect(falla.alertas[1]).toMatch(/no se pudo avisar/i);
      expect(falla.alertas[1]).toContain('https://app.clickup.com/t/tarde2');
      expect(falla.alertas.join(' ')).not.toContain('612');
      expect((await pool.query(`SELECT atrasado_estado FROM captacion_whatsapp_avisos WHERE clickup_task_id = 'tarde2'`)).rows).toEqual([{ atrasado_estado: 'fallido' }]);
    });
  });

  describe('CA-7: sin duplicados tras un reinicio', () => {
    const conCopia: ConfigCaptacion = { ...config, cloud: { ...config.cloud!, plantillaCopia: 'copia' } };
    const nuevoLead = async (id: string) => {
      await barrer(pool, clickup);
      tareas.set(id, { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
      await barrer(pool, clickup);
    };
    /** Como si el proceso se reiniciara y pasara el plazo de reserva: la fila vuelve a estar disponible. */
    const reinicio = () => pool.query('UPDATE captacion_whatsapp_avisos SET siguiente_intento = NOW(), copia_siguiente_intento = NOW()');

    it('aviso y copia ya enviados: otra vuelta tras el reinicio no reenvía nada', async () => {
      await nuevoLead('t1');
      const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.1' });
      await procesarAvisos(pool, conCopia, enviar);
      enviar.mockResolvedValue({ wamid: 'wamid.copia' });
      await procesarCopias(pool, conCopia, enviar);
      expect(enviar).toHaveBeenCalledTimes(2);
      await reinicio();
      await procesarAvisos(pool, conCopia, enviar);
      await procesarCopias(pool, conCopia, enviar);
      expect(enviar).toHaveBeenCalledTimes(2);
    });

    it('se cae justo mientras envía: al volver queda «en duda», no se reenvía y Tech LyN recibe el enlace', async () => {
      await nuevoLead('t1');
      let terminar!: (r: { wamid: string }) => void;
      const colgado = vi.fn<Enviar>().mockImplementation(() => new Promise((ok) => { terminar = ok; }));
      const enCurso = procesarAvisos(pool, conCopia, colgado);
      await vi.waitFor(() => expect(colgado).toHaveBeenCalledTimes(1));
      await reinicio();
      const alertas: string[] = [];
      const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.2' });
      await procesarAvisos(pool, conCopia, enviar, new Date(), 10, async (t) => { alertas.push(t); });
      expect(enviar).not.toHaveBeenCalled();
      expect(await avisos('t1')).toMatchObject([{ estado: 'no_enviado', motivo: expect.stringMatching(/^en_duda:/) }]);
      expect(alertas).toEqual([expect.stringContaining('https://app.clickup.com/t/t1')]);
      expect(alertas[0]).not.toContain('612');
      // Si el envío colgado termina después, manda la verdad: salió.
      terminar({ wamid: 'wamid.1' });
      await enCurso;
      expect(await avisos('t1')).toMatchObject([{ estado: 'enviado', wamid: 'wamid.1' }]);
    });

    it('la copia al comercial igual: si se cae mientras la envía, no se repite', async () => {
      await nuevoLead('t1');
      const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.1' });
      await procesarAvisos(pool, conCopia, enviar);
      const colgado = vi.fn<Enviar>().mockImplementation(() => new Promise(() => undefined));
      void procesarCopias(pool, conCopia, colgado);
      await vi.waitFor(() => expect(colgado).toHaveBeenCalledTimes(1));
      await reinicio();
      await procesarCopias(pool, conCopia, enviar);
      expect(enviar).toHaveBeenCalledTimes(1);   // solo el aviso
      expect((await pool.query('SELECT copia_estado, copia_motivo FROM captacion_whatsapp_avisos')).rows)
        .toEqual([{ copia_estado: 'fallida', copia_motivo: expect.stringMatching(/^en_duda:/) }]);
    });

    it('un fallo de Meta no deja la marca de envío en curso: se reintenta normal', async () => {
      await nuevoLead('t1');
      const enviar = vi.fn<Enviar>().mockRejectedValueOnce(new ErrorCloud('HTTP 503', true, null)).mockResolvedValue({ wamid: 'wamid.1' });
      await procesarAvisos(pool, conCopia, enviar);
      await reinicio();
      await procesarAvisos(pool, conCopia, enviar);
      expect(enviar).toHaveBeenCalledTimes(2);
      expect(await avisos('t1')).toMatchObject([{ estado: 'enviado' }]);
    });
  });

  it('Lead nuevo en espera: recibe la plantilla aprobada y queda registrado como enviado', async () => {
    await barrer(pool, clickup);   // línea base vacía
    tareas.set('t1', { etapa: 'o1', telefono: '+34 612 34 56 78', actualizada: Date.now() });
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h1', Date.now(), 'o2', 'o1'))).toBe(1);
    const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.1' });
    expect(await procesarAvisos(pool, config, enviar)).toBe(1);
    expect(enviar).toHaveBeenCalledWith('+34612345678', 'n-victor', []);   // sin presupuesto: Victor
    expect(await avisos('t1')).toMatchObject([{ solicitud: 'clickup:t1:h1', origen: 'webhook', estado: 'enviado', wamid: 'wamid.1', telefono_e164: '+34612345678', intentos: 1 }]);
  });

  it('Sin duplicados: la misma solicitud procesada otra vez (webhook repetido o barrido) no reenvía', async () => {
    await barrer(pool, clickup);
    const entrada = Date.now() - 60_000;
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: entrada });
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h1', entrada, 'o2', 'o1'))).toBe(1);
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h1', entrada, 'o2', 'o1'))).toBe(0);
    expect((await barrer(pool, clickup)).nuevas).toBe(0);
    expect(await avisos('t1')).toHaveLength(1);
  });

  it('Sin duplicados: el barrido la ve antes que el webhook (atrasado) y sigue siendo una sola', async () => {
    await barrer(pool, clickup, new Date(Date.now() - 600_000));
    const entrada = Date.now() - 30_000;
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: entrada });
    expect((await barrer(pool, clickup)).nuevas).toBe(1);
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h1', entrada, 'o2', 'o1'))).toBe(0);
    expect(await avisos('t1')).toMatchObject([{ origen: 'barrido' }]);
  });

  it('el lead sale de e1 y vuelve con una solicitud nueva: sí se envía otra vez', async () => {
    await barrer(pool, clickup);
    const t0 = Date.now() - 300_000;
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: t0 });
    await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h1', t0, 'o2', 'o1'));
    await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h2', t0 + 60_000, 'o1', 'o2'));
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h3', t0 + 120_000, 'o2', 'o1'))).toBe(1);
    expect((await avisos('t1')).map((a) => a.solicitud)).toEqual(['clickup:t1:h1', 'clickup:t1:h3']);
  });

  it('se perdió el webhook de salida: una entrada posterior con otro history_item es una solicitud nueva', async () => {
    await barrer(pool, clickup);
    const t0 = Date.now() - 300_000;
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: t0 });
    await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h1', t0, 'o2', 'o1'));
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h3', t0 + 120_000, 'o2', 'o1'))).toBe(1);
    // Y un webhook viejo que llega tarde no crea nada.
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h0', t0 - 120_000, 'o2', 'o1'))).toBe(0);
    expect(await avisos('t1')).toHaveLength(2);
  });

  it('el barrido detecta la salida y la vuelta a e1 sin webhooks', async () => {
    await barrer(pool, clickup, new Date(Date.now() - 900_000));
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() - 600_000 });
    expect((await barrer(pool, clickup, new Date(Date.now() - 600_000))).nuevas).toBe(1);
    tareas.get('t1')!.etapa = 'o2';
    expect((await barrer(pool, clickup, new Date(Date.now() - 300_000))).salidas).toBe(1);
    tareas.get('t1')!.etapa = 'o1';
    expect((await barrer(pool, clickup)).nuevas).toBe(1);
    expect(await avisos('t1')).toHaveLength(2);
  });

  it('subtareas y tareas de otras listas no cuentan', async () => {
    await barrer(pool, clickup);
    tareas.set('sub', { etapa: 'o1', telefono: '612345678', actualizada: Date.now(), parent: 't1' });
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('sub', 'h1', Date.now(), 'o2', 'o1'))).toBe(0);
    expect((await barrer(pool, clickup)).nuevas).toBe(0);
    expect(await avisos()).toEqual([]);
  });

  it('Lead sin teléfono válido: no se envía y queda como no enviado con su motivo', async () => {
    await barrer(pool, clickup);
    tareas.set('sin', { etapa: 'o1', telefono: null, actualizada: Date.now() });
    tareas.set('malo', { etapa: 'o1', telefono: '12345', actualizada: Date.now() });
    tareas.set('fijo', { etapa: 'o1', telefono: '910000000', actualizada: Date.now() });
    expect((await barrer(pool, clickup)).nuevas).toBe(3);
    const enviar = vi.fn<Enviar>();
    await procesarAvisos(pool, config, enviar);
    expect(enviar).not.toHaveBeenCalled();
    const porLead = Object.fromEntries((await avisos()).map((a) => [a.clickup_task_id, a]));
    expect(porLead.sin).toMatchObject({ estado: 'no_enviado', motivo: expect.stringMatching(/^sin_telefono/) });
    expect(porLead.malo).toMatchObject({ estado: 'no_enviado', motivo: expect.stringMatching(/^telefono_no_valido/) });
    expect(porLead.fijo).toMatchObject({ estado: 'no_enviado', motivo: expect.stringMatching(/^telefono_fijo/) });
  });

  it('tareas de prueba del equipo («NO USAR», «prueba»): no se les escribe aunque el móvil sea válido', async () => {
    await barrer(pool, clickup);
    tareas.set('p1', { etapa: 'o1', telefono: '+34600000099', actualizada: Date.now(), nombre: 'prueba Mateo-Roger(NO USAR)', presupuesto: '40.000 € - 100.000 €' });
    tareas.set('p2', { etapa: 'o1', telefono: '612345678', actualizada: Date.now(), nombre: 'PRUEBA captación ABCD 9 (no usar)' });
    tareas.set('real', { etapa: 'o1', telefono: '612345679', actualizada: Date.now(), nombre: 'Pruebas Martínez' });
    expect((await barrer(pool, clickup)).nuevas).toBe(3);
    const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.real' });
    await procesarAvisos(pool, config, enviar);
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar).toHaveBeenCalledWith('+34612345679', 'n-victor', []);
    const porLead = Object.fromEntries((await avisos()).map((a) => [a.clickup_task_id, a]));
    expect(porLead.p1).toMatchObject({ estado: 'no_enviado', motivo: expect.stringMatching(/^prueba:/), wamid: null });
    expect(porLead.p2).toMatchObject({ estado: 'no_enviado', motivo: expect.stringMatching(/^prueba:/) });
    expect(porLead.real).toMatchObject({ estado: 'enviado' });
  });

  it('modo QA (CAPTACION_WHATSAPP_SOLO_TELEFONOS): solo a los teléfonos de la lista, aunque la tarea sea de prueba', async () => {
    await barrer(pool, clickup);
    tareas.set('qa', { etapa: 'o1', telefono: '612 34 56 70', actualizada: Date.now(), nombre: 'PRUEBA QA Henry (NO USAR)' });
    tareas.set('lead', { etapa: 'o1', telefono: '612345679', actualizada: Date.now(), nombre: 'Victor Manuel Cebrian Morales' });
    expect((await barrer(pool, clickup)).nuevas).toBe(2);
    const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.qa' });
    await procesarAvisos(pool, { ...config, soloTelefonos: ['+34612345670'] }, enviar);
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar).toHaveBeenCalledWith('+34612345670', 'n-victor', []);
    const porLead = Object.fromEntries((await avisos()).map((a) => [a.clickup_task_id, a]));
    expect(porLead.qa).toMatchObject({ estado: 'enviado', wamid: 'wamid.qa' });
    expect(porLead.lead).toMatchObject({ estado: 'no_enviado', motivo: expect.stringMatching(/^qa:/), telefono_e164: '+34612345679', wamid: null });
  });

  it('Fallo de la API de WhatsApp: se reintenta y, si sigue fallando, queda fallido sin tocar el lead', async () => {
    await barrer(pool, clickup);
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
    await barrer(pool, clickup);
    const enviar = vi.fn<Enviar>().mockRejectedValue(new ErrorCloud('La API de WhatsApp no responde', true, null));
    let ahora = Date.now();
    for (let i = 0; i < 4; i++) {
      await pool.query('UPDATE captacion_whatsapp_avisos SET siguiente_intento = NOW()');   // sin esperar al reintento
      await procesarAvisos(pool, config, enviar, new Date(ahora));
      ahora += 1000;
    }
    expect(enviar).toHaveBeenCalledTimes(4);
    expect(await avisos('t1')).toMatchObject([{ estado: 'fallido', intentos: 4, motivo: expect.stringMatching(/^envio_fallido/) }]);
    // El lead sigue en espera para el resto del sistema: ninguna escritura en ClickUp, que es de solo lectura.
    expect(tareas.get('t1')!.etapa).toBe('o1');
  });

  it('un error definitivo (plantilla inexistente) no se reintenta', async () => {
    await barrer(pool, clickup);
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
    await barrer(pool, clickup);
    const enviar = vi.fn<Enviar>().mockRejectedValue(new ErrorCloud('HTTP 400 · código 132001', false, '132001'));
    await procesarAvisos(pool, config, enviar);
    expect(await avisos('t1')).toMatchObject([{ estado: 'fallido', intentos: 1 }]);
  });

  it('fuera de horario espera, sin Cloud API espera, y si pasa la caducidad ya no se envía', async () => {
    await barrer(pool, clickup);
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
    await barrer(pool, clickup);
    const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.1' });
    await procesarAvisos(pool, { ...config, horario: { desde: 0, hasta: 0 } }, enviar);
    expect(await avisos('t1')).toMatchObject([{ estado: 'pendiente', motivo: expect.stringMatching(/^fuera_de_horario/) }]);
    await pool.query('UPDATE captacion_whatsapp_avisos SET siguiente_intento = NOW()');
    await procesarAvisos(pool, { ...config, cloud: null }, null);
    expect(await avisos('t1')).toMatchObject([{ estado: 'pendiente', motivo: expect.stringMatching(/^sin_configuracion/) }]);
    await pool.query(`UPDATE captacion_whatsapp_avisos SET siguiente_intento = NOW(), entrada_en = NOW() - INTERVAL '13 hours'`);
    await procesarAvisos(pool, config, enviar);
    expect(enviar).not.toHaveBeenCalled();
    expect(await avisos('t1')).toMatchObject([{ estado: 'no_enviado', motivo: expect.stringMatching(/^caducado/) }]);
  });

  it('Registro del envío: entregado y leído con su fecha, sin retroceder; failed de Meta lo marca fallido', async () => {
    await barrer(pool, clickup);
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
    tareas.set('t2', { etapa: 'o1', telefono: '612345679', actualizada: Date.now() });
    await barrer(pool, clickup);
    const enviar = vi.fn<Enviar>().mockResolvedValueOnce({ wamid: 'wamid.1' }).mockResolvedValueOnce({ wamid: 'wamid.2' });
    await procesarAvisos(pool, config, enviar);
    const entregado = new Date('2026-11-13T10:00:00Z');
    const leido = new Date('2026-11-13T10:05:00Z');
    await aplicarEstados(pool, [{ wamid: 'wamid.1', estado: 'read', fecha: leido, error: null }]);
    await aplicarEstados(pool, [{ wamid: 'wamid.1', estado: 'delivered', fecha: entregado, error: null }]);   // atrasado
    await aplicarEstados(pool, [{ wamid: 'wamid.2', estado: 'failed', fecha: entregado, error: 'código 131026 · Message undeliverable' }]);
    await aplicarEstados(pool, [{ wamid: 'wamid.desconocido', estado: 'read', fecha: leido, error: null }]);
    const porLead = Object.fromEntries((await avisos()).map((a) => [a.clickup_task_id, a]));
    expect(porLead.t1).toMatchObject({ estado: 'leido', leido_en: leido, entregado_en: leido });
    expect(porLead.t2).toMatchObject({ estado: 'fallido', motivo: 'meta_failed: código 131026 · Message undeliverable', fallido_en: entregado });
  });

  it('remitente: desde 100.000 € sale del número de Ernesto; por debajo, del de Victor; queda registrado quién lo envió', async () => {
    await barrer(pool, clickup);
    tareas.set('alto', { etapa: 'o1', telefono: '612345678', actualizada: Date.now(), presupuesto: '100.000 € - 200.000 €' });
    tareas.set('bajo', { etapa: 'o1', telefono: '612345679', actualizada: Date.now(), presupuesto: '40.000 € - 100.000 €' });
    await barrer(pool, clickup);
    const enviar = vi.fn<Enviar>().mockImplementation(async (_t, numeroId) => ({ wamid: `wamid.${numeroId}` }));
    await procesarAvisos(pool, config, enviar);
    expect(enviar).toHaveBeenCalledWith('+34612345678', 'n-ernesto', []);
    expect(enviar).toHaveBeenCalledWith('+34612345679', 'n-victor', []);
    const filas = (await pool.query('SELECT clickup_task_id, presupuesto, remitente, remitente_numero_id FROM captacion_whatsapp_avisos ORDER BY clickup_task_id')).rows;
    expect(filas).toEqual([
      { clickup_task_id: 'alto', presupuesto: '100.000 € - 200.000 €', remitente: 'Ernesto', remitente_numero_id: 'n-ernesto' },
      { clickup_task_id: 'bajo', presupuesto: '40.000 € - 100.000 €', remitente: 'Victor', remitente_numero_id: 'n-victor' },
    ]);
  });

  it('plantilla con el fijo de Netelip (Jean, 17/11/2026): sale del número general y anuncia el fijo del comercial', async () => {
    await barrer(pool, clickup);
    tareas.set('alto', { etapa: 'o1', telefono: '612345678', actualizada: Date.now(), presupuesto: 'Más de 200.000 €' });
    tareas.set('bajo', { etapa: 'o1', telefono: '612345679', actualizada: Date.now(), presupuesto: 'Menos de 40.000 €' });
    await barrer(pool, clickup);
    const general = { numeroId: 'n-general' };
    const conFijo: ConfigCaptacion = { ...config, cloud: { ...config.cloud!, plantilla: 'aviso_solicitud_llamada_comercial', parametros: ['nombre', 'telefono'] },
      remitentes: { ...config.remitentes, alto: { ...config.remitentes.alto, ...general }, base: { ...config.remitentes.base, ...general } } };
    const enviar = vi.fn<Enviar>().mockImplementation(async (t) => ({ wamid: `wamid.${t}` }));
    await procesarAvisos(pool, conFijo, enviar);
    expect(enviar).toHaveBeenCalledWith('+34612345678', 'n-general', ['Ernesto', '+34 865 60 83 43']);
    expect(enviar).toHaveBeenCalledWith('+34612345679', 'n-general', ['Victor', '+34 865 45 61 34']);
    const filas = (await pool.query('SELECT clickup_task_id, estado, plantilla, remitente, telefono_anunciado FROM captacion_whatsapp_avisos ORDER BY clickup_task_id')).rows;
    expect(filas).toEqual([
      { clickup_task_id: 'alto', estado: 'enviado', plantilla: 'aviso_solicitud_llamada_comercial', remitente: 'Ernesto', telefono_anunciado: '+34 865 60 83 43' },
      { clickup_task_id: 'bajo', estado: 'enviado', plantilla: 'aviso_solicitud_llamada_comercial', remitente: 'Victor', telefono_anunciado: '+34 865 45 61 34' },
    ]);
  });

  it('la plantilla pide el fijo y el comercial no lo tiene configurado: el aviso espera, nunca sale incompleto', async () => {
    await barrer(pool, clickup);
    tareas.set('sin', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
    await barrer(pool, clickup);
    const sinFijo: ConfigCaptacion = { ...config, cloud: { ...config.cloud!, parametros: ['telefono'] },
      remitentes: { ...config.remitentes, base: { ...config.remitentes.base, telefonoLlamada: null } } };
    const enviar = vi.fn<Enviar>();
    await procesarAvisos(pool, sinFijo, enviar);
    expect(enviar).not.toHaveBeenCalled();
    expect((await avisos('sin'))[0]).toMatchObject({ estado: 'pendiente', motivo: expect.stringMatching(/REMITENTE_BASE_TELEFONO/) });
  });

  it('remitente sin número en la Cloud API: el aviso espera, no sale de otro número', async () => {
    await barrer(pool, clickup);
    tareas.set('alto', { etapa: 'o1', telefono: '612345678', actualizada: Date.now(), presupuesto: 'Más de 200.000 €' });
    await barrer(pool, clickup);
    const enviar = vi.fn<Enviar>();
    await procesarAvisos(pool, { ...config, remitentes: { ...config.remitentes, alto: { ...config.remitentes.alto, numeroId: null } } }, enviar);
    expect(enviar).not.toHaveBeenCalled();
    expect(await avisos('alto')).toMatchObject([{ estado: 'pendiente', motivo: 'sin_configuracion: Ernesto aún no tiene número en la Cloud API' }]);
  });

  it('plantilla de Alex y copia al comercial (Jean, 19/11/2026): nombre del cliente, y el comercial recibe a quién se escribió', async () => {
    await barrer(pool, clickup);
    tareas.set('ana', { etapa: 'o1', telefono: '612345678', actualizada: Date.now(), nombre: 'ANA MIR - LLAMAR 11/11 - 17.00 H' });
    tareas.set('y', { etapa: 'o1', telefono: '612345679', actualizada: Date.now(), nombre: 'Y', presupuesto: 'Más de 200.000 €' });
    await barrer(pool, clickup);
    const general = { numeroId: 'n-general' };
    const alex: ConfigCaptacion = { ...config,
      cloud: { ...config.cloud!, plantilla: 'aviso_llamada_comercial_cliente', parametros: ['cliente', 'nombre', 'telefono'], plantillaCopia: 'copia_aviso_comercial' },
      remitentes: { ...config.remitentes, alto: { ...config.remitentes.alto, ...general }, base: { ...config.remitentes.base, ...general } } };
    const enviar = vi.fn<Enviar>().mockImplementation(async (t, _n, _p, plantilla) => ({ wamid: `wamid.${plantilla ?? 'aviso'}.${t}` }));
    await procesarAvisos(pool, alex, enviar);
    expect(enviar).toHaveBeenCalledWith('+34612345678', 'n-general', ['Ana', 'Victor', '+34 865 45 61 34']);
    expect(enviar).toHaveBeenCalledWith('+34612345679', 'n-general', ['buenas', 'Ernesto', '+34 865 60 83 43']);
    // Un fallo temporal de la copia se reintenta sin tocar el aviso al lead, que ya salió.
    enviar.mockRejectedValueOnce(new ErrorCloud('La API de WhatsApp no responde', true, null));
    await procesarCopias(pool, alex, enviar);
    await pool.query('UPDATE captacion_whatsapp_avisos SET copia_siguiente_intento = NOW()');
    await procesarCopias(pool, alex, enviar);
    expect(enviar).toHaveBeenCalledWith('+34865456134', 'n-general', ['ANA MIR', '+34612345678'], 'copia_aviso_comercial');
    expect(enviar).toHaveBeenCalledWith('+34865608343', 'n-general', ['Y', '+34612345679'], 'copia_aviso_comercial');
    const filas = (await pool.query('SELECT clickup_task_id, estado, copia_destino, copia_estado, copia_intentos FROM captacion_whatsapp_avisos ORDER BY clickup_task_id')).rows;
    expect(filas).toEqual([
      { clickup_task_id: 'ana', estado: 'enviado', copia_destino: '+34865456134', copia_estado: 'enviada', copia_intentos: expect.any(Number) },
      { clickup_task_id: 'y', estado: 'enviado', copia_destino: '+34865608343', copia_estado: 'enviada', copia_intentos: expect.any(Number) },
    ]);
    expect(filas.map((f) => f.copia_intentos).sort()).toEqual([1, 2]);
    expect(await procesarCopias(pool, alex, enviar)).toBe(0);   // sin duplicados
  });

  it('copia al comercial: sin plantilla de copia no se manda; en modo QA solo si su WhatsApp está en la lista', async () => {
    await barrer(pool, clickup);
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: Date.now() });
    await barrer(pool, clickup);
    const enviar = vi.fn<Enviar>().mockResolvedValue({ wamid: 'wamid.1' });
    await procesarAvisos(pool, { ...config, soloTelefonos: ['+34612345678'], cloud: { ...config.cloud!, plantillaCopia: 'copia' } }, enviar);
    expect((await pool.query('SELECT estado, copia_estado FROM captacion_whatsapp_avisos')).rows).toEqual([{ estado: 'enviado', copia_estado: null }]);
    expect(await procesarCopias(pool, config, enviar)).toBe(0);
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it('un lead creado directamente en e1 (taskCreated) y su webhook de cambio cuentan como una sola solicitud', async () => {
    await barrer(pool, clickup);
    const creado = Date.now() - 5_000;
    tareas.set('t1', { etapa: 'o1', telefono: '612345678', actualizada: creado + 1_000 });
    expect(await aplicarWebhookClickUp(pool, clickup, { event: 'taskCreated', task_id: 't1' })).toBe(1);
    expect(await aplicarWebhookClickUp(pool, clickup, cambio('t1', 'h1', creado + 1_000, null, 'o1'))).toBe(0);
    expect(await avisos('t1')).toHaveLength(1);
  });
});
