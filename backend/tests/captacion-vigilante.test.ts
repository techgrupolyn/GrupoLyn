// Vigilante de Captación: latido, reinicio automático, alertas a Tech LyN y /health/captacion. La base va simulada;
// el SQL real se prueba en captacion-whatsapp.integration.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crearAlertaTech, sinDatosPersonales } from '../captacion-whatsapp/alertas.ts';
import type { ResultadoCiclo } from '../captacion-whatsapp/ciclos.ts';
import { crearVigilante, ERRORES_PARA_AVISAR, SIN_CICLO_MAX_MS } from '../captacion-whatsapp/vigilante.ts';

const CICLOS = ['envío de avisos', 'bandeja de ClickUp', 'barrido de leads en espera'];
const BARRIDO = 'barrido de leads en espera';

/** Reloj manual, base simulada y alertas y salidas capturadas. */
function montar(estado: { ultimo_ciclo_ok_en?: Date | null; alerta_abierta_en?: Date | null } = {}, opciones: { reservaReinicio?: number | Error } = {}) {
  let t = Date.parse('2026-12-07T10:00:00Z');
  const alertas: string[] = [];
  const salidas: number[] = [];
  const sql: string[] = [];
  const pool = {
    query: vi.fn(async (texto: string) => {
      sql.push(texto);
      if (/^SELECT/.test(texto.trim())) return { rows: [{ ultimo_ciclo_ok_en: null, alerta_abierta_en: null, ...estado }], rowCount: 1 };
      if (/reinicio_vigilante_en = NOW\(\)/.test(texto)) {
        if (opciones.reservaReinicio instanceof Error) throw opciones.reservaReinicio;
        return { rows: [], rowCount: opciones.reservaReinicio ?? 1 };
      }
      return { rows: [], rowCount: 1 };
    }),
  };
  const vigilante = crearVigilante({ pool: pool as never, alertar: async (texto) => { alertas.push(texto); }, salir: (codigo) => { salidas.push(codigo); }, ahora: () => t });
  const avanzar = (ms: number) => { t += ms; };
  const fin = (nombre: string, r: Partial<ResultadoCiclo> = {}) =>
    vigilante.fin({ nombre, ok: true, colgado: false, error: null, inicio: new Date(t), fin: new Date(t), ...r });
  const todosBien = async () => { for (const n of CICLOS) await fin(n); };
  return { vigilante, alertas, salidas, sql, avanzar, fin, todosBien };
}

describe('alertas a Tech LyN', () => {
  afterEach(() => vi.restoreAllMocks());

  it('CA-8: quita teléfonos y correos del texto de un error', () => {
    const texto = sinDatosPersonales('Meta 400: +34 612 34 56 78 no válido; 612345678; ana.perez@correo.es; ClickUp 503 tras 4 min');
    expect(texto).not.toMatch(/612|ana\.perez/);
    expect(texto).toContain('ClickUp 503 tras 4 min');
  });

  it('con bot de Telegram, manda el texto al chat de Tech LyN sin vista previa', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    await crearAlertaTech({ TECH_LYN_BOT_TOKEN: 'tok', TECH_LYN_CHAT_ID: '-100', NETELIP_ALERT_WEBHOOK_URL: 'https://hook' }, f as never)('hola');
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.telegram.org/bottok/sendMessage');
    expect(JSON.parse(String(init.body))).toEqual({ chat_id: '-100', text: 'hola', disable_web_page_preview: true });
  });

  it('sin bot, usa el webhook de alertas; sin nada, solo el log; y nunca lanza ni escribe el token en el log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const f = vi.fn(async () => new Response('', { status: 200 }));
    await crearAlertaTech({ NETELIP_ALERT_WEBHOOK_URL: 'https://hook' }, f as never)('hola');
    expect(f).toHaveBeenCalledWith('https://hook', expect.objectContaining({ body: JSON.stringify({ text: 'hola' }) }));
    const caido = vi.fn(async () => { throw new Error('sin red'); });
    await expect(crearAlertaTech({ TECH_LYN_BOT_TOKEN: 'secreto', TECH_LYN_CHAT_ID: '1' }, caido as never)('hola')).resolves.toBeUndefined();
    await crearAlertaTech({}, f as never)('solo log');
    expect(f).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.flat().join(' ')).not.toContain('secreto');
  });
});

describe('vigilante de los ciclos', () => {
  it(`CA-4: al ${ERRORES_PARA_AVISAR}.º error seguido de un ciclo avisa una vez, sin datos personales`, async () => {
    const { vigilante, alertas, fin } = montar();
    await vigilante.arrancar(CICLOS);
    await fin(BARRIDO, { ok: false, error: 'ClickUp 503' });
    await fin(BARRIDO, { ok: false, error: 'ClickUp 503' });
    expect(alertas).toEqual([]);
    await fin(BARRIDO, { ok: false, error: 'lead +34 612 34 56 78 sin respuesta' });
    await fin(BARRIDO, { ok: false, error: 'ClickUp 503' });
    expect(alertas).toHaveLength(1);
    expect(alertas[0]).toContain('3 errores seguidos');
    expect(alertas[0]).toContain(BARRIDO);
    expect(alertas[0]).not.toContain('612');
  });

  it('un error suelto entre ciclos buenos no avisa: el contador vuelve a cero', async () => {
    const { vigilante, alertas, fin } = montar();
    await vigilante.arrancar(CICLOS);
    for (let i = 0; i < 5; i++) {
      await fin(BARRIDO, { ok: false, error: 'x' });
      await fin(BARRIDO, { ok: false, error: 'x' });
      await fin(BARRIDO);
    }
    expect(alertas).toEqual([]);
  });

  it('CA-3: tras la alerta, avisa de que se ha recuperado cuando todos los ciclos vuelven a terminar bien', async () => {
    const { vigilante, alertas, fin, avanzar, todosBien } = montar();
    await vigilante.arrancar(CICLOS);
    await todosBien();
    avanzar(1000);
    for (let i = 0; i < 3; i++) await fin(BARRIDO, { ok: false, error: 'x' });
    avanzar(1000);
    await fin(BARRIDO);
    await fin('bandeja de ClickUp');
    expect(alertas).toHaveLength(1);   // «envío de avisos» aún no ha terminado bien desde la alerta
    await fin('envío de avisos');
    expect(alertas).toHaveLength(2);
    expect(alertas[1]).toMatch(/recuperad/i);
    await todosBien();
    expect(alertas).toHaveLength(2);   // una sola vez
  });

  it('CA-1/CA-2: un ciclo que lleva 15 min sin terminar por sí mismo reinicia el backend y avisa con el último ciclo bueno', async () => {
    const { vigilante, alertas, salidas, fin, avanzar, todosBien, sql } = montar();
    await vigilante.arrancar(CICLOS);
    await todosBien();
    // El barrido se cuelga: cada intento se aborta por tiempo máximo; los otros dos siguen bien.
    for (let m = 1; m <= 15; m++) {
      avanzar(60_000);
      await fin('bandeja de ClickUp');
      await fin('envío de avisos');
      if (m % 5 === 4) await fin(BARRIDO, { ok: false, colgado: true, error: 'superó 4 min' });
      await vigilante.revisar();
    }
    expect(salidas).toEqual([]);
    avanzar(60_000);
    await vigilante.revisar();
    expect(salidas).toEqual([1]);
    const reinicio = alertas.find((a) => /reinicio/i.test(a));
    expect(reinicio).toContain(BARRIDO);
    expect(reinicio).toMatch(/último ciclo bueno: 07\/12, 11:00/i);
    expect(sql.some((s) => /reinicio_vigilante_en = NOW\(\)/.test(s))).toBe(true);
  });

  it('un ciclo que falla rápido (sin colgarse) no reinicia: reiniciar no arregla ClickUp caído', async () => {
    const { vigilante, salidas, fin, avanzar } = montar();
    await vigilante.arrancar(CICLOS);
    for (let m = 1; m <= 30; m++) {
      avanzar(60_000);
      for (const n of CICLOS) await fin(n, { ok: false, error: 'ClickUp 503' });
      await vigilante.revisar();
    }
    expect(salidas).toEqual([]);
  });

  it('como mucho un reinicio por hora: si la base dice que ya hubo uno, no sale', async () => {
    const { vigilante, salidas, avanzar } = montar({}, { reservaReinicio: 0 });
    await vigilante.arrancar(CICLOS);
    avanzar(SIN_CICLO_MAX_MS + 60_000);
    await vigilante.revisar();
    expect(salidas).toEqual([]);
  });

  it('sin base, reinicia solo si el proceso lleva más de una hora en marcha', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { vigilante, salidas, avanzar } = montar({}, { reservaReinicio: new Error('sin conexión') });
    await vigilante.arrancar(CICLOS);
    avanzar(SIN_CICLO_MAX_MS + 60_000);
    await vigilante.revisar();
    expect(salidas).toEqual([]);
    avanzar(60 * 60_000);
    await vigilante.revisar();
    expect(salidas).toEqual([1]);
    vi.restoreAllMocks();
  });

  it('CA-2: al arrancar tras más de 15 min sin ciclos buenos avisa una vez; si fue el vigilante, no repite', async () => {
    const parado = montar({ ultimo_ciclo_ok_en: new Date('2026-12-07T09:00:00Z') });
    await parado.vigilante.arrancar(CICLOS);
    expect(parado.alertas).toHaveLength(1);
    expect(parado.alertas[0]).toMatch(/vuelto a arrancar/i);
    expect(parado.alertas[0]).toMatch(/07\/12, 10:00/);
    await parado.todosBien();
    expect(parado.alertas[1]).toMatch(/recuperad/i);

    const reiniciado = montar({ ultimo_ciclo_ok_en: new Date('2026-12-07T09:00:00Z'), alerta_abierta_en: new Date('2026-12-07T09:59:00Z') });
    await reiniciado.vigilante.arrancar(CICLOS);
    expect(reiniciado.alertas).toEqual([]);
    await reiniciado.todosBien();
    expect(reiniciado.alertas).toHaveLength(1);
    expect(reiniciado.alertas[0]).toMatch(/recuperad/i);

    const despliegue = montar({ ultimo_ciclo_ok_en: new Date('2026-12-07T09:58:00Z') });
    await despliegue.vigilante.arrancar(CICLOS);
    expect(despliegue.alertas).toEqual([]);
  });

  it('/health/captacion: falla si algún ciclo lleva más de 15 min sin terminar bien, y no da textos de error', async () => {
    const { vigilante, fin, avanzar, todosBien } = montar();
    expect(vigilante.salud().ok).toBe(false);   // aún no ha arrancado
    await vigilante.arrancar(CICLOS);
    expect(vigilante.salud().ok).toBe(true);    // margen de arranque
    await todosBien();
    avanzar(SIN_CICLO_MAX_MS - 1000);
    await fin('bandeja de ClickUp');
    await fin('envío de avisos');
    await fin(BARRIDO, { ok: false, error: 'lead +34 612 34 56 78' });
    expect(vigilante.salud().ok).toBe(true);
    avanzar(2000);
    const salud = vigilante.salud();
    expect(salud.ok).toBe(false);
    expect(salud.ciclos[BARRIDO]).toEqual({ ultimo_ok_en: '2026-12-07T10:00:00.000Z', errores_seguidos: 1 });
    expect(JSON.stringify(salud)).not.toContain('612');
  });

  it('el latido se guarda en la base como mucho una vez por minuto', async () => {
    const { vigilante, sql, avanzar, todosBien } = montar();
    await vigilante.arrancar(CICLOS);
    for (let i = 0; i < 12; i++) { await todosBien(); avanzar(10_000); }
    expect(sql.filter((s) => /ultimo_ciclo_ok_en = NOW\(\)/.test(s))).toHaveLength(2);
  });
});
