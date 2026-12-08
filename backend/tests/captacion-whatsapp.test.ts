// Aviso por WhatsApp de Captación (lead en «e1 EN ESPERA»): piezas sin base de datos. ClickUp y la Cloud API van
// simuladas con las formas de sus respuestas (API v2 de ClickUp y Graph API de Meta).
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { cambiosDeEtapa, crearClienteClickUp, firmaClickUpValida, nombreOpcion } from '../captacion-whatsapp/clickup.ts';
import { crearEnviador, ErrorCloud, estadosDelWebhook, firmaMetaValida } from '../captacion-whatsapp/cloud-api.ts';
import { configCaptacionDesdeEnv, dentroDeHorario, elegirRemitente, limiteInferiorPresupuesto, nombreDePila, nombreParaCopia, parseHorario, parseParametrosPlantilla, parseSoloTelefonos, valoresPlantilla } from '../captacion-whatsapp/config.ts';
import { esLeadDePrueba, telefonoParaWhatsApp } from '../captacion-whatsapp/proceso.ts';
import { crearCiclo, TIEMPO_MAXIMO_CICLO_MS, type ResultadoCiclo } from '../captacion-whatsapp/ciclos.ts';
import { crearPoolCaptacion } from '../captacion-whatsapp/index.ts';

const OPCIONES = [{ id: 'o1', name: 'e1 EN ESPERA', orderindex: 0 }, { id: 'o2', name: 'e2 CONTACTADO', orderindex: 1 }];
const ETAPA = { id: 'f-etapa', name: 'ETAPA_CRM', type: 'drop_down', type_config: { options: OPCIONES } };
const respuesta = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('configuración', () => {
  it('apagado por defecto y sin token de ClickUp no arranca', () => {
    expect(configCaptacionDesdeEnv({ CLICKUP_API_TOKEN: 'pk' })).toBeNull();
    expect(configCaptacionDesdeEnv({ CAPTACION_WHATSAPP_ENABLED: 'true' })).toBeNull();
  });
  it('valores del ticket por defecto; Cloud API solo con token, número y plantilla', () => {
    const c = configCaptacionDesdeEnv({ CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk' })!;
    expect(c.clickup).toMatchObject({ lista: '901211441576', campoEtapa: 'ETAPA_CRM', etapaEspera: 'e1. EN ESPERA', campoTelefono: 'contact_phone_number' });
    expect(c.cloud).toBeNull();
    expect(c.horario).toBeNull();
    const conCloud = configCaptacionDesdeEnv({ CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk', WHATSAPP_CLOUD_TOKEN: 't', WHATSAPP_CLOUD_PHONE_NUMBER_ID: '123', CAPTACION_WHATSAPP_PLANTILLA: 'aviso_llamada' })!;
    expect(conCloud.cloud).toMatchObject({ plantilla: 'aviso_llamada', idioma: 'es_ES', versionApi: 'v23.0' });
    // Sin número propio, cada remitente usa el común.
    expect(conCloud.remitentes).toEqual({ umbral: 100000,
      alto: { clave: 'alto', nombre: 'Ernesto', numeroId: '123', telefonoLlamada: null, copiaA: null }, base: { clave: 'base', nombre: 'Victor', numeroId: '123', telefonoLlamada: null, copiaA: null } });
    expect(conCloud.cloud!.parametros).toEqual([]);
    const propios = configCaptacionDesdeEnv({ CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk',
      CAPTACION_WHATSAPP_REMITENTE_ALTO_NUMERO_ID: 'n-ernesto', CAPTACION_WHATSAPP_REMITENTE_BASE_NOMBRE: 'Víctor' })!;
    expect(propios.remitentes.alto.numeroId).toBe('n-ernesto');
    expect(propios.remitentes.base).toEqual({ clave: 'base', nombre: 'Víctor', numeroId: null, telefonoLlamada: null, copiaA: null });
  });

  it('plantilla con el fijo de Netelip del comercial (Jean, 17/11/2026): variables y valores por remitente', () => {
    const c = configCaptacionDesdeEnv({ CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk', WHATSAPP_CLOUD_TOKEN: 't',
      WHATSAPP_CLOUD_PHONE_NUMBER_ID: '123', CAPTACION_WHATSAPP_PLANTILLA: 'aviso_solicitud_llamada_comercial',
      CAPTACION_WHATSAPP_PLANTILLA_PARAMETROS: 'nombre, telefono',
      CAPTACION_WHATSAPP_REMITENTE_ALTO_TELEFONO: '+34 865 60 83 43', CAPTACION_WHATSAPP_REMITENTE_BASE_TELEFONO: '+34 865 45 61 34' })!;
    expect(c.cloud!.parametros).toEqual(['nombre', 'telefono']);
    expect(c.remitentes.alto).toMatchObject({ numeroId: '123', telefonoLlamada: '+34 865 60 83 43' });
    expect(valoresPlantilla(['nombre', 'telefono'], c.remitentes.base)).toEqual(['Victor', '+34 865 45 61 34']);
    expect(valoresPlantilla(['telefono'], c.remitentes.alto)).toEqual(['+34 865 60 83 43']);
    expect(valoresPlantilla([], c.remitentes.alto)).toEqual([]);
    expect(valoresPlantilla(['telefono'], { ...c.remitentes.base, telefonoLlamada: null })).toBeNull();
    expect(valoresPlantilla(['cliente', 'nombre', 'telefono'], c.remitentes.base, 'LYDIA GARCIA')).toEqual(['Lydia', 'Victor', '+34 865 45 61 34']);
    expect(valoresPlantilla(['cliente'], c.remitentes.base, null)).toEqual(['buenas']);
    expect(parseParametrosPlantilla('cliente,nombre,telefono')).toEqual(['cliente', 'nombre', 'telefono']);
    expect(parseParametrosPlantilla('')).toEqual([]);
    expect(() => parseParametrosPlantilla('nombre, email')).toThrow(/PLANTILLA_PARAMETROS/);
  });

  it('copia al comercial (Jean, 19/11/2026): por defecto a su fijo en E.164, o a otro WhatsApp; sin plantilla, sin copia', () => {
    const base = { CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk', WHATSAPP_CLOUD_TOKEN: 't', CAPTACION_WHATSAPP_PLANTILLA: 'aviso',
      CAPTACION_WHATSAPP_REMITENTE_ALTO_TELEFONO: '+34 865 60 83 43', CAPTACION_WHATSAPP_REMITENTE_BASE_TELEFONO: '+34 865 45 61 34' };
    const c = configCaptacionDesdeEnv({ ...base, CAPTACION_WHATSAPP_PLANTILLA_COPIA: 'copia_aviso', CAPTACION_WHATSAPP_REMITENTE_ALTO_COPIA: '600 11 22 33' })!;
    expect(c.cloud!.plantillaCopia).toBe('copia_aviso');
    expect(c.remitentes.base.copiaA).toBe('+34865456134');
    expect(c.remitentes.alto.copiaA).toBe('+34600112233');
    expect(configCaptacionDesdeEnv(base)!.cloud!.plantillaCopia).toBeNull();
    expect(configCaptacionDesdeEnv(base)!.cloud!.plantillaAtrasados).toBeNull();
    expect(configCaptacionDesdeEnv({ ...base, CAPTACION_WHATSAPP_PLANTILLA_ATRASADOS: ' captacion_leads_atrasados ' })!.cloud!.plantillaAtrasados).toBe('captacion_leads_atrasados');
    expect(() => configCaptacionDesdeEnv({ ...base, CAPTACION_WHATSAPP_REMITENTE_BASE_COPIA: 'abc' })).toThrow(/BASE_COPIA/);
    expect(nombreParaCopia('Ana Mir - LLAMAR 11/11 - 17.00 H')).toBe('Ana Mir');
    expect(nombreParaCopia('Dori_Campillo')).toBe('Dori Campillo');
    expect(nombreParaCopia('  ')).toBe('sin nombre');
  });

  it('nombre de pila del lead a partir del nombre de la tarea (nombres reales de «Contacto de Reforma»)', () => {
    expect(nombreDePila('Victor Manuel Cebrian Morales - pendiente agendar fase 2')).toBe('Victor');
    expect(nombreDePila('LYDIA GARCIA')).toBe('Lydia');
    expect(nombreDePila('mohamed gueye')).toBe('Mohamed');
    expect(nombreDePila('Dori_Campillo')).toBe('Dori');
    expect(nombreDePila('María José Pelegrín')).toBe('María');
    expect(nombreDePila('chusa - fase 2 23/11 - 10.00 h')).toBe('Chusa');
    expect(nombreDePila('McDonald')).toBe('McDonald');
    expect(nombreDePila('Y')).toBeNull();
    expect(nombreDePila('El Viajero')).toBeNull();
    expect(nombreDePila('123')).toBeNull();
    expect(nombreDePila(null)).toBeNull();
  });

  it('remitente por presupuesto: desde 100.000 € Ernesto; por debajo o sin presupuesto, Victor', () => {
    const r = configCaptacionDesdeEnv({ CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk' })!.remitentes;
    // Las cuatro opciones reales de «Presupuesto formulario» en «Contacto de Reforma».
    expect(limiteInferiorPresupuesto('Menos de 40.000 €')).toBe(0);
    expect(limiteInferiorPresupuesto('40.000 € - 100.000 €')).toBe(40000);
    expect(limiteInferiorPresupuesto('100.000 € - 200.000 €')).toBe(100000);
    expect(limiteInferiorPresupuesto('Más de 200.000 €')).toBe(200000);
    expect(limiteInferiorPresupuesto('Pendiente: preguntar en la 1ª llamada')).toBeNull();
    expect(elegirRemitente('Menos de 40.000 €', r).nombre).toBe('Victor');
    expect(elegirRemitente('40.000 € - 100.000 €', r).nombre).toBe('Victor');
    expect(elegirRemitente('100.000 € - 200.000 €', r).nombre).toBe('Ernesto');
    expect(elegirRemitente('Más de 200.000 €', r).nombre).toBe('Ernesto');
    expect(elegirRemitente(null, r).nombre).toBe('Victor');
  });
  it('franja horaria en hora de Madrid, también cruzando la medianoche', () => {
    expect(() => parseHorario('9-21')).toThrow();
    const dia = parseHorario('09:00-21:00');
    // 13/11/2026: Madrid en UTC+1.
    expect(dentroDeHorario(dia, new Date('2026-11-13T07:59:00Z'))).toBe(false);   // 08:59
    expect(dentroDeHorario(dia, new Date('2026-11-13T08:00:00Z'))).toBe(true);    // 09:00
    expect(dentroDeHorario(dia, new Date('2026-11-13T20:00:00Z'))).toBe(false);   // 21:00
    const noche = parseHorario('22:00-02:00');
    expect(dentroDeHorario(noche, new Date('2026-11-13T23:30:00Z'))).toBe(true);  // 00:30
    expect(dentroDeHorario(null, new Date())).toBe(true);
  });
  it('modo QA: lista de teléfonos permitidos normalizada a E.164; vacía = producción', () => {
    expect(parseSoloTelefonos('')).toBeNull();
    expect(parseSoloTelefonos(undefined)).toBeNull();
    expect(parseSoloTelefonos('+34 600 00 00 01, 600000002')).toEqual(['+34600000001', '+34600000002']);
    expect(() => parseSoloTelefonos('+34600000001, abc')).toThrow(/SOLO_TELEFONOS/);
    expect(configCaptacionDesdeEnv({ CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk' })!.soloTelefonos).toBeNull();
  });
});

describe('webhooks de ClickUp', () => {
  it('firma HMAC-SHA256 del cuerpo crudo', () => {
    const cuerpo = Buffer.from('{"event":"taskUpdated"}');
    const firma = createHmac('sha256', 'secreto').update(cuerpo).digest('hex');
    expect(firmaClickUpValida(cuerpo, firma, 'secreto')).toBe(true);
    expect(firmaClickUpValida(cuerpo, firma, 'otro')).toBe(false);
    expect(firmaClickUpValida(cuerpo, undefined, 'secreto')).toBe(false);
    expect(firmaClickUpValida(cuerpo, 'zz', 'secreto')).toBe(false);
  });

  it('nombre de la opción por id, orderindex u objeto', () => {
    expect(nombreOpcion('o1', OPCIONES)).toBe('e1 EN ESPERA');
    expect(nombreOpcion(1, OPCIONES)).toBe('e2 CONTACTADO');
    expect(nombreOpcion({ id: 'o1' }, OPCIONES)).toBe('e1 EN ESPERA');
    expect(nombreOpcion(null, OPCIONES)).toBeNull();
    expect(nombreOpcion('0b8f0c1e-1111-2222-3333-444455556666', OPCIONES)).toBeNull();
  });

  it('la etapa se compara sin puntos, espacios ni mayúsculas (en la lista real es «e1. EN ESPERA»)', () => {
    const real = { ...ETAPA, type_config: { options: [{ id: 'o1', name: 'e1. EN ESPERA', orderindex: 0 }, { id: 'o2', name: 'e2. RECOLECTANDO INFORMACIÓN', orderindex: 1 }] } };
    const cambios = cambiosDeEtapa({ history_items: [{ id: 'h1', date: '1763020800000', before: 'o2', after: 'o1', custom_field: { id: 'f-etapa' } }] }, real, 'e1 EN ESPERA');
    expect(cambios).toMatchObject([{ historyId: 'h1', entra: true }]);
  });

  it('solo cuentan los cambios de ETAPA_CRM que entran en e1 o salen de e1', () => {
    const cambios = cambiosDeEtapa({ event: 'taskUpdated', task_id: 't1', history_items: [
      { id: 'h1', date: '1763020800000', field: 'custom_field', before: 'o2', after: 'o1', custom_field: { id: 'f-etapa', name: 'ETAPA_CRM' } },
      { id: 'h2', date: '1763020900000', field: 'custom_field', before: 'o1', after: 'o2', custom_field: { id: 'f-etapa', name: 'ETAPA_CRM' } },
      { id: 'h3', date: '1763021000000', field: 'custom_field', before: null, after: 'o2', custom_field: { id: 'f-etapa', name: 'ETAPA_CRM' } },
      { id: 'h4', date: '1763021100000', field: 'status', before: 'a', after: 'b' },
      { id: 'h5', date: '1763021200000', field: 'custom_field', before: null, after: 0, custom_field: { id: 'otro', name: 'Origen' } },
    ] }, ETAPA, 'e1 EN ESPERA');
    expect(cambios).toEqual([
      { historyId: 'h1', fecha: new Date(1763020800000), entra: true, sale: false },
      { historyId: 'h2', fecha: new Date(1763020900000), entra: false, sale: true },
    ]);
  });
});

describe('cliente de ClickUp', () => {
  const config = { token: 'pk', lista: '901211441576', campoEtapa: 'ETAPA_CRM', etapaEspera: 'e1 EN ESPERA', campoTelefono: 'contact_phone_number', campoPresupuesto: 'Presupuesto formulario', webhookSecret: null };
  const CAMPOS = { fields: [ETAPA, { id: 'f-tel', name: 'contact_phone_number', type: 'phone' }] };
  const tarea = (id: string, etapa: string | null, parent: string | null = null) =>
    ({ id, name: `Lead ${id}`, parent, custom_fields: [{ id: 'f-etapa', name: 'ETAPA_CRM', value: etapa }, { id: 'f-tel', name: 'contact_phone_number', value: '+34 612 34 56 78' }] });

  it('lista los leads en e1 por todas las páginas, solo tareas padre, y lee nombre y teléfono', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(respuesta(CAMPOS))
      .mockResolvedValueOnce(respuesta({ tasks: [tarea('a', 'o1'), tarea('sub', 'o1', 'a'), tarea('b', 'o2')], last_page: false }))
      .mockResolvedValueOnce(respuesta({ tasks: [tarea('c', 'o1')], last_page: true }));
    const cliente = crearClienteClickUp(config, fetcher as unknown as typeof fetch);
    const tareas = await cliente.enEspera();
    expect(tareas.map((t) => t.id)).toEqual(['a', 'c']);
    const url = new URL(fetcher.mock.calls[1][0]);
    expect(url.pathname).toBe('/api/v2/list/901211441576/task');
    expect(JSON.parse(url.searchParams.get('custom_fields')!)).toEqual([{ field_id: 'f-etapa', operator: '=', value: 'o1' }]);
    expect(url.searchParams.get('page')).toBe('0');
    expect(new URL(fetcher.mock.calls[2][0]).searchParams.get('page')).toBe('1');
    expect(fetcher.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);   // solo lectura
    expect(await cliente.lead(tareas[0])).toEqual({ taskId: 'a', nombre: 'Lead a', telefono: '+34 612 34 56 78', etapa: 'e1 EN ESPERA', presupuesto: null });
  });

  it('sin la opción de espera en el campo, falla en vez de no encontrar nada', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(respuesta({ fields: [{ ...ETAPA, type_config: { options: [OPCIONES[1]] } }] }));
    await expect(crearClienteClickUp(config, fetcher as unknown as typeof fetch).enEspera()).rejects.toThrow('e1 EN ESPERA');
  });

  // 07/12/2026: la lista de e1 tardaba a veces más de 30 s y se perdían barridos enteros.
  const agotado = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

  it('reintenta una vez si ClickUp tarda demasiado, falla la red o responde 429/5xx', async () => {
    for (const fallo of [() => Promise.reject(agotado()), () => Promise.reject(new TypeError('fetch failed')), () => Promise.resolve(respuesta({}, 429)), () => Promise.resolve(respuesta({}, 503))]) {
      const fetcher = vi.fn().mockImplementationOnce(fallo).mockResolvedValueOnce(respuesta(CAMPOS));
      const cliente = crearClienteClickUp(config, fetcher as unknown as typeof fetch, { esperaReintentoMs: 0 });
      await expect(cliente.campos()).resolves.toMatchObject({ etapa: { id: 'f-etapa' } });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
  });

  it('no reintenta más de una vez, ni ante un 4xx que no va a cambiar', async () => {
    const lento = vi.fn().mockRejectedValue(agotado());
    await expect(crearClienteClickUp(config, lento as unknown as typeof fetch, { esperaReintentoMs: 0 }).campos()).rejects.toThrow('timeout');
    expect(lento).toHaveBeenCalledTimes(2);
    const prohibido = vi.fn().mockResolvedValue(respuesta({}, 401));
    await expect(crearClienteClickUp(config, prohibido as unknown as typeof fetch, { esperaReintentoMs: 0 }).campos()).rejects.toThrow('401');
    expect(prohibido).toHaveBeenCalledTimes(1);
  });

  it('cada petición lleva su propio límite de tiempo (60 s por defecto)', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetcher = vi.fn().mockResolvedValueOnce(respuesta(CAMPOS));
    await crearClienteClickUp(config, fetcher as unknown as typeof fetch).campos();
    expect(timeout).toHaveBeenCalledWith(60_000);
    timeout.mockRestore();
  });
});

describe('ciclos en segundo plano', () => {
  const resultados = () => {
    const lista: ResultadoCiclo[] = [];
    return { lista, alTerminar: (r: ResultadoCiclo) => { lista.push(r); } };
  };

  it('se salta el ciclo mientras el anterior sigue en curso, y vuelve a lanzar al terminar', async () => {
    let terminar = () => {};
    const tarea = vi.fn(() => new Promise<void>((resolve) => { terminar = resolve; }));
    const r = resultados();
    const lanzar = crearCiclo('prueba', tarea, { alTerminar: r.alTerminar });
    lanzar(); lanzar();
    await vi.waitFor(() => expect(tarea).toHaveBeenCalledTimes(1));
    terminar();
    await vi.waitFor(() => expect(r.lista).toHaveLength(1));
    expect(r.lista[0]).toMatchObject({ nombre: 'prueba', ok: true, colgado: false, error: null });
    lanzar();
    await vi.waitFor(() => expect(tarea).toHaveBeenCalledTimes(2));
  });

  it('CA-1: un ciclo cuya llamada a ClickUp no responde se aborta al tiempo máximo, queda registrado y el siguiente corre a su hora', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // ClickUp que nunca responde: la tarea se queda esperando, pero recibe la señal de aborto.
      const senales: AbortSignal[] = [];
      const tarea = vi.fn((signal: AbortSignal) => { senales.push(signal); return new Promise<void>(() => {}); });
      const r = resultados();
      const lanzar = crearCiclo('barrido de leads en espera', tarea, { alTerminar: r.alTerminar });
      expect(TIEMPO_MAXIMO_CICLO_MS).toBeLessThan(5 * 60_000);
      lanzar();
      await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_CICLO_MS - 1);
      lanzar();                                                      // aún dentro del margen: se salta
      expect(tarea).toHaveBeenCalledTimes(1);
      expect(r.lista).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(senales[0].aborted).toBe(true);
      expect(r.lista).toEqual([expect.objectContaining({ ok: false, colgado: true, error: expect.stringContaining('superó 4 min') })]);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Error en barrido de leads en espera: barrido de leads en espera superó 4 min'));
      await vi.advanceTimersByTimeAsync(5 * 60_000 - TIEMPO_MAXIMO_CICLO_MS);
      lanzar();                                                      // el siguiente, a los 5 min, corre
      await vi.advanceTimersByTimeAsync(0);
      expect(tarea).toHaveBeenCalledTimes(2);
    } finally {
      error.mockRestore();
      vi.useRealTimers();
    }
  });

  it('un ciclo abortado que despierta tarde no libera al que lo sustituyó ni vuelve a informar', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const pendientes: Array<() => void> = [];
      const tarea = vi.fn(() => new Promise<void>((resolve) => { pendientes.push(resolve); }));
      const r = resultados();
      const lanzar = crearCiclo('envío de avisos', tarea, { maxMs: 1_000, alTerminar: r.alTerminar });
      lanzar();
      await vi.advanceTimersByTimeAsync(1_000);                      // el primero se aborta
      lanzar();                                                      // arranca el segundo
      await vi.advanceTimersByTimeAsync(0);
      expect(tarea).toHaveBeenCalledTimes(2);
      pendientes[0]();                                               // el primero despierta tarde…
      await vi.advanceTimersByTimeAsync(0);
      lanzar();
      expect(tarea).toHaveBeenCalledTimes(2);                        // …y el segundo sigue bloqueando
      expect(r.lista).toHaveLength(1);                               // y no informa dos veces
    } finally {
      error.mockRestore();
      vi.useRealTimers();
    }
  });

  it('un ciclo que falla queda registrado con su error, sin contar como colgado', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = resultados();
    crearCiclo('bandeja de ClickUp', async () => { throw new Error('ClickUp respondió 503'); }, { alTerminar: r.alTerminar })();
    await vi.waitFor(() => expect(r.lista).toHaveLength(1));
    expect(r.lista[0]).toMatchObject({ ok: false, colgado: false, error: 'ClickUp respondió 503' });
    error.mockRestore();
  });
});

describe('pool de Captación', () => {
  it('CA-1: toda espera a PostgreSQL tiene límite (cliente libre, consulta, bloqueo) y el pool es pequeño', async () => {
    const pool = crearPoolCaptacion('postgresql://qa:qa@127.0.0.1:1/nada');
    expect(pool.options).toMatchObject({ max: 3, connectionTimeoutMillis: 10_000, keepAlive: true, statement_timeout: 30_000, lock_timeout: 10_000, query_timeout: 35_000 });
    await pool.end();
  });
});

describe('teléfono del lead', () => {
  it('móvil válido → E.164; sin teléfono, no válido o fijo → no se envía, con su motivo', () => {
    expect(telefonoParaWhatsApp('612 34 56 78')).toEqual({ e164: '+34612345678' });
    expect(telefonoParaWhatsApp('0034612345678')).toEqual({ e164: '+34612345678' });
    expect(telefonoParaWhatsApp(null)).toEqual({ motivo: expect.stringMatching(/^sin_telefono/) });
    expect(telefonoParaWhatsApp('  ')).toEqual({ motivo: expect.stringMatching(/^sin_telefono/) });
    expect(telefonoParaWhatsApp('12345')).toEqual({ motivo: expect.stringMatching(/^telefono_no_valido/) });
    expect(telefonoParaWhatsApp('910 00 00 00')).toEqual({ motivo: expect.stringMatching(/^telefono_fijo/) });
  });
});

describe('tareas de prueba del equipo', () => {
  it('reconoce «NO USAR» y la palabra «prueba», sin tocar nombres reales', () => {
    for (const nombre of ['prueba Mateo-Roger(NO USAR)', 'PRUEBA captación ABCD 9 (no usar)', 'Lead NO USAR', 'Pruéba interna', 'test (nousar)']) {
      expect(esLeadDePrueba(nombre), nombre).toBe(true);
    }
    for (const nombre of ['Pruebas Martínez', 'Victor Manuel Cebrian Morales', 'Toñi', '', null, undefined]) {
      expect(esLeadDePrueba(nombre), String(nombre)).toBe(false);
    }
  });
});

describe('Cloud API', () => {
  const cloud = { token: 'EAAT', versionApi: 'v23.0', plantilla: 'aviso_llamada', idioma: 'es_ES', appSecret: 's', verifyToken: 'v' };

  it('envía la plantilla aprobada al número sin «+» y devuelve el wamid', async () => {
    const fetcher = vi.fn().mockResolvedValue(respuesta({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.ABC' }] }));
    await expect(crearEnviador(cloud, fetcher as unknown as typeof fetch)('+34612345678', '1098')).resolves.toEqual({ wamid: 'wamid.ABC' });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v23.0/1098/messages');
    expect(init.headers.Authorization).toBe('Bearer EAAT');
    expect(JSON.parse(init.body)).toEqual({ messaging_product: 'whatsapp', recipient_type: 'individual', to: '34612345678', type: 'template',
      template: { name: 'aviso_llamada', language: { code: 'es_ES' } } });
  });

  it('plantilla con variables: nombre y fijo del comercial en el cuerpo, en orden', async () => {
    const fetcher = vi.fn().mockResolvedValue(respuesta({ messages: [{ id: 'wamid.P' }] }));
    await crearEnviador(cloud, fetcher as unknown as typeof fetch)('+34612345678', '1098', ['Victor', '+34 865 45 61 34']);
    expect(JSON.parse(fetcher.mock.calls[0][1].body).template).toEqual({ name: 'aviso_llamada', language: { code: 'es_ES' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'Victor' }, { type: 'text', text: '+34 865 45 61 34' }] }] });
  });

  it('caída, 5xx y límites de Meta se reintentan; un error de plantilla o de destinatario no', async () => {
    const enviar = (r: Response | Error) => crearEnviador(cloud, vi.fn().mockImplementation(async () => { if (r instanceof Error) throw r; return r; }) as unknown as typeof fetch)('+34612345678', '1098');
    const error = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as ErrorCloud; } throw new Error('no falló'); };
    expect((await error(enviar(new Error('ECONNRESET')))).reintentable).toBe(true);
    expect((await error(enviar(respuesta({ error: { code: 131000, message: 'Something went wrong' } }, 500)))).reintentable).toBe(true);
    expect((await error(enviar(respuesta({ error: { code: 130429, message: 'Rate limit hit' } }, 400)))).reintentable).toBe(true);
    const plantilla = await error(enviar(respuesta({ error: { code: 132001, message: 'Template name does not exist in the translation' } }, 400)));
    expect(plantilla.reintentable).toBe(false);
    expect(plantilla.codigo).toBe('132001');
    expect(plantilla.message).toContain('Template name does not exist');
  });

  it('firma de Meta (X-Hub-Signature-256) y estados del webhook', () => {
    const body = { object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
      statuses: [
        { id: 'wamid.A', status: 'delivered', timestamp: '1763020800', recipient_id: '34612345678' },
        { id: 'wamid.B', status: 'failed', timestamp: '1763020801', errors: [{ code: 131026, title: 'Message undeliverable' }] },
        { id: 'wamid.C', status: 'deleted', timestamp: '1763020802' },
      ],
      messages: [{ from: '34612345678', id: 'wamid.IN', type: 'text', text: { body: 'ok' } }],
    } }] }] };
    const crudo = Buffer.from(JSON.stringify(body));
    expect(firmaMetaValida(crudo, `sha256=${createHmac('sha256', 's').update(crudo).digest('hex')}`, 's')).toBe(true);
    expect(firmaMetaValida(crudo, `sha256=${createHmac('sha256', 'x').update(crudo).digest('hex')}`, 's')).toBe(false);
    expect(firmaMetaValida(crudo, 'sha1=abc', 's')).toBe(false);
    expect(estadosDelWebhook(body)).toEqual([
      { wamid: 'wamid.A', estado: 'delivered', fecha: new Date(1763020800000), error: null },
      { wamid: 'wamid.B', estado: 'failed', fecha: new Date(1763020801000), error: 'código 131026 · Message undeliverable' },
    ]);
    expect(estadosDelWebhook({})).toEqual([]);
  });
});

describe('receptores de webhooks', async () => {
  const request = (await import('supertest')).default;
  const express = (await import('express')).default;
  const { crearRouterWebhooks } = await import('../captacion-whatsapp/rutas.ts');
  const env = { CAPTACION_WHATSAPP_ENABLED: 'true', CLICKUP_API_TOKEN: 'pk', CAPTACION_CLICKUP_WEBHOOK_SECRET: 'sc',
    WHATSAPP_CLOUD_TOKEN: 't', WHATSAPP_CLOUD_PHONE_NUMBER_ID: '1', CAPTACION_WHATSAPP_PLANTILLA: 'p', WHATSAPP_CLOUD_APP_SECRET: 'sm', WHATSAPP_CLOUD_VERIFY_TOKEN: 'vt' };
  const montar = (config: ReturnType<typeof configCaptacionDesdeEnv>) => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const kick = vi.fn();
    const app = express();
    app.use(crearRouterWebhooks({ query } as never, config, kick));
    app.use(express.json());   // como en server.ts: después de los receptores
    return { app, query, kick };
  };

  it('apagado: 404 en todo', async () => {
    const { app } = montar(null);
    expect((await request(app).post('/webhook/captacion/clickup').send({})).status).toBe(404);
    expect((await request(app).post('/webhook/whatsapp-cloud').send({})).status).toBe(404);
    expect((await request(app).get('/webhook/whatsapp-cloud')).status).toBe(404);
  });

  it('ClickUp: sin firma válida 401; con firma, a la bandeja y aviso al proceso', async () => {
    const { app, query, kick } = montar(configCaptacionDesdeEnv(env));
    const cuerpo = JSON.stringify({ event: 'taskUpdated', task_id: 't1', history_items: [] });
    expect((await request(app).post('/webhook/captacion/clickup').set('content-type', 'application/json').set('x-signature', 'ab').send(cuerpo)).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
    const firma = createHmac('sha256', 'sc').update(cuerpo).digest('hex');
    const ok = await request(app).post('/webhook/captacion/clickup').set('content-type', 'application/json').set('x-signature', firma).send(cuerpo);
    expect(ok.status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('captacion_clickup_inbox'), [cuerpo]);
    expect(kick).toHaveBeenCalled();
  });

  it('/health/captacion: 404 apagado; 200 o 503 según el vigilante, sin datos de leads', async () => {
    expect((await request(montar(null).app).get('/health/captacion')).status).toBe(404);
    const query = vi.fn();
    let ok = true;
    const app = express();
    app.use(crearRouterWebhooks({ query } as never, configCaptacionDesdeEnv(env), vi.fn(), () => ({ ok, ciclos: { barrido: { ultimo_ok_en: null, errores_seguidos: 0 } } })));
    expect((await request(app).get('/health/captacion')).status).toBe(200);
    ok = false;
    const caido = await request(app).get('/health/captacion');
    expect(caido.status).toBe(503);
    expect(caido.body).toEqual({ ok: false, ciclos: { barrido: { ultimo_ok_en: null, errores_seguidos: 0 } } });
    expect(query).not.toHaveBeenCalled();
  });

  it('ClickUp sin secreto configurado: 503, nunca un receptor abierto', async () => {
    const { app } = montar(configCaptacionDesdeEnv({ ...env, CAPTACION_CLICKUP_WEBHOOK_SECRET: '' }));
    expect((await request(app).post('/webhook/captacion/clickup').send({})).status).toBe(503);
  });

  it('Meta: verificación GET con el verify token y estados firmados con el App Secret', async () => {
    const { app, query } = montar(configCaptacionDesdeEnv(env));
    expect((await request(app).get('/webhook/whatsapp-cloud').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vt', 'hub.challenge': '42' })).text).toBe('42');
    expect((await request(app).get('/webhook/whatsapp-cloud').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '42' })).status).toBe(403);
    const cuerpo = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.A', status: 'delivered', timestamp: '1763020800' }] } }] }] });
    expect((await request(app).post('/webhook/whatsapp-cloud').set('content-type', 'application/json').set('x-hub-signature-256', 'sha256=00').send(cuerpo)).status).toBe(401);
    const firma = `sha256=${createHmac('sha256', 'sm').update(cuerpo).digest('hex')}`;
    expect((await request(app).post('/webhook/whatsapp-cloud').set('content-type', 'application/json').set('x-hub-signature-256', firma).send(cuerpo)).status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('entregado'), ['wamid.A', new Date(1763020800000)]);
  });
});
