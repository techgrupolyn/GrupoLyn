import { describe, expect, it, vi } from 'vitest';
import { askProtocolAgent, type ProtocolLog } from '../protocol-agent.ts';
import { createProtocolCorpus, protocolCorpusPrompt, protocolFileAllowed } from '../protocol-corpus.ts';
import { canReadProtocolLog, containsUnmaskedPersonalData, hasClubAdminRole, maskProtocolQuestion } from '../protocol-privacy.ts';
import { callProtocolGemini } from '../protocol-gemini.ts';
import { syntheticCorpus } from './protocol-qa-cases.ts';

const corpus = createProtocolCorpus([{
  id: 'documento-1', name: 'Control de presupuestos', mimeType: 'application/pdf',
  modifiedTime: '2026-10-25T00:00:00Z', revision: 'rev-1', warnings: [],
  sections: [{ ref: 'página 3', text: 'El PMC revisa el presupuesto antes de subirlo a Club LYN.' }],
}], 1000);

const modelAnswer = JSON.stringify({
  clasificacion: 'resuelta', respuesta: 'El PMC revisa el presupuesto antes de subirlo a Club LYN.',
  fuentes: [{ doc_id: 'documento-1', seccion: 'página 3', cita: 'El PMC revisa el presupuesto antes de subirlo' }],
  motivo_no_respuesta: null, cargo_derivacion: null, contradiccion: null,
  area: 'presupuestos', tema: 'Revisión  del presupuesto',
});

function dependencies(responses: string[]) {
  const logs: ProtocolLog[] = [];
  const generate = vi.fn().mockImplementation(async () => ({ text: responses.shift() || '', model: 'flash' }));
  return { logs, generate, loadCorpus: async () => corpus, clientNames: async () => ['María López'], roles: async () => [{ name: 'PMC', person: 'Persona asignada' }], save: async (log: ProtocolLog) => { logs.push(log); } };
}

describe('agente de protocolos', () => {
  it('enmascara el contexto del widget y registra el canal de Club LYN', async () => {
    const services = dependencies([modelAnswer]);
    await askProtocolAgent({
      userId: 1, role: 'Interiorista', question: '¿Quién revisa el presupuesto?', channel: 'club_lyn',
      context: [{ author: 'user', text: 'Mi correo es maria@example.com y mi teléfono es +34600123456' }],
    }, services);
    expect(services.generate.mock.calls[0].join(' ')).not.toMatch(/maria@example\.com|\+34600123456/iu);
    expect(services.logs[0].channel).toBe('club_lyn');
  });

  it('enmascara datos antes del modelo y del registro, valida y guarda versión y revisión', async () => {
    const services = dependencies([modelAnswer]);
    const result = await askProtocolAgent({ userId: 1, role: 'Interiorista', question: 'María López, maria@example.com, +34600123456: ¿quién revisa el presupuesto?', channel: 'superagente' }, services);
    expect(result.validation).toBe('ok');
    expect(result.sources[0].revision).toBe('rev-1');
    expect(services.generate.mock.calls[0].join(' ')).not.toMatch(/maria@example\.com|\+34600123456|María López/iu);
    expect(services.generate.mock.calls[0].join(' ')).toContain('PMC: Persona asignada');
    expect(services.logs[0].question).toContain('[EMAIL]');
    expect(services.logs[0].question).toContain('[TELÉFONO]');
    expect(services.logs[0].question).toContain('[NOMBRE]');
  });

  it('reintenta una cita inventada y nunca la muestra', async () => {
    const invalidAnswer = JSON.parse(modelAnswer);
    invalidAnswer.fuentes[0].cita = 'El PMC aprueba el presupuesto antes de subirlo';
    const invalid = JSON.stringify(invalidAnswer);
    const services = dependencies([invalid, modelAnswer]);
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Quién revisa el presupuesto?', channel: 'superagente' }, services);
    expect(result.validation).toBe('reintento');
    expect(services.generate).toHaveBeenCalledTimes(2);
    expect(services.generate.mock.calls[1][1]).toContain('Cita no literal');
    expect(services.logs).toHaveLength(1);
  });

  it('registra los tokens de una respuesta válida', async () => {
    const services = dependencies([modelAnswer]);
    services.generate.mockResolvedValue({ text: modelAnswer, model: 'flash', inputTokens: 120, outputTokens: 34 });
    await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Quién revisa el presupuesto?', channel: 'superagente' }, services);
    expect(services.logs[0].inputTokens).toBe(120);
    expect(services.logs[0].outputTokens).toBe(34);
  });

  it('acorta un tema largo sin rechazar una respuesta validada', async () => {
    const services = dependencies([JSON.stringify({ ...JSON.parse(modelAnswer), tema: 'revisión semanal completa del presupuesto del cliente' })]);
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Quién revisa el presupuesto?', channel: 'superagente' }, services);
    expect(result.validation).toBe('ok');
    expect(services.logs[0].topic).toBe('revision semanal completa del presupuesto');
  });

  it('envía el corpus íntegro al modelo con un prefijo estable', async () => {
    const services = dependencies([modelAnswer]);
    const fullCorpus = createProtocolCorpus([...corpus.files, {
      id: 'documento-2', name: 'Control de materiales', mimeType: 'application/pdf', modifiedTime: '2026-10-25T00:00:00Z',
      revision: 'rev-1', warnings: [], sections: [{ ref: 'página 4', text: 'Cada pedido tiene un responsable.' }],
    }], 1000);
    services.loadCorpus = async () => fullCorpus;
    await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Quién revisa el presupuesto?', channel: 'superagente' }, services);
    const system = services.generate.mock.calls[0][0];
    expect(system).toContain('El PMC revisa el presupuesto');
    expect(system).toContain('Cada pedido tiene un responsable');
    expect(system.indexOf('Cada pedido tiene un responsable')).toBeLessThan(system.lastIndexOf('<organigrama>'));
    const otherServices = dependencies([modelAnswer]);
    otherServices.loadCorpus = services.loadCorpus;
    otherServices.roles = async () => [{ name: 'PMC', person: 'Otra persona' }];
    await askProtocolAgent({ userId: 2, role: 'PMC', question: '¿Quién revisa el presupuesto?', channel: 'superagente' }, otherServices);
    const otherSystem = otherServices.generate.mock.calls[0][0];
    const corpusEnd = system.indexOf('</corpus>') + '</corpus>'.length;
    expect(otherSystem.slice(0, corpusEnd)).toBe(system.slice(0, corpusEnd));
  });

  it('no envía documentos restringidos ni sus datos personales al modelo para ningún rol', async () => {
    const services = dependencies([modelAnswer]);
    services.loadCorpus = async () => createProtocolCorpus([...corpus.files, {
      id: 'documento-restringido', name: 'Notas privadas', mimeType: 'application/vnd.google-apps.document',
      audience: 'restricted', modifiedTime: '2026-11-11T00:00:00Z', revision: 'rev-1', warnings: [],
      sections: [{ ref: 'página 1', text: 'Cliente: maria@example.com. Presupuesto privado de obra.' }],
    }], 1000);
    for (const role of ['Interiorista', 'admin', 'superadmin', 'employee:director']) {
      services.generate.mockClear();
      await askProtocolAgent({ userId: 1, role, question: '¿Quién revisa el presupuesto?', channel: 'superagente' }, services);
      expect(services.generate.mock.calls[0][0]).toContain('El PMC revisa el presupuesto');
      expect(services.generate.mock.calls[0][0]).not.toContain('maria@example.com');
      expect(services.generate.mock.calls[0][0]).not.toContain('Notas privadas');
    }
  });

  it('responde quién revisa el presupuesto desde el protocolo general, no desde un extracto privado incidental', async () => {
    const services = { ...dependencies([modelAnswer]), loadRestrictedFiles: vi.fn(async () => [{
      id: 'documento-restringido', name: 'Notas de compras', mimeType: 'text/plain',
      audience: 'restricted' as const, modifiedTime: '2026-11-11T00:00:00Z', revision: 'rev-1', warnings: [],
      sections: [{ ref: 'página 1', text: 'Compras revisa el suministro antes del presupuesto definitivo.' }],
    }]) };
    const result = await askProtocolAgent({
      userId: 1, role: 'admin', mayReadRestricted: true,
      question: '¿Quién revisa el presupuesto?', channel: 'club_lyn',
    }, services);
    expect(result.classification).toBe('resuelta');
    expect(result.answer).toContain('El PMC revisa el presupuesto');
    expect(result.sources.map(source => source.name)).toEqual(['Control de presupuestos']);
    expect(services.loadRestrictedFiles).not.toHaveBeenCalled();
    expect(services.generate).toHaveBeenCalledOnce();
  });

  it('rechaza generar un prompt directamente con documentos restringidos', () => {
    const privateCorpus = createProtocolCorpus([...corpus.files, {
      id: 'secreto', name: 'Cotizador', mimeType: 'text/plain', audience: 'restricted',
      modifiedTime: '2026-11-11T00:00:00Z', revision: '1', warnings: [],
      sections: [{ ref: 'hoja 1', text: 'Importe privado' }],
    }], 1000);
    expect(() => protocolCorpusPrompt(privateCorpus)).toThrow('corpus restringido');
  });

  it('entrega extractos restringidos solo a Dirección y administradores sin usar el modelo ni registrarlos en claro', async () => {
    const privateFile = {
      id: 'cotizador-dana', name: 'Cotizador Dana', mimeType: 'application/vnd.google-apps.spreadsheet',
      audience: 'restricted' as const, modifiedTime: '2026-11-11T00:00:00Z', revision: 'rev-1', warnings: [],
      sections: [{ ref: 'hoja Cocina!B12', text: 'La cocina de Dana tiene un importe de 1200 euros.' }],
    };
    const admin = { ...dependencies([]), loadRestrictedFiles: vi.fn(async () => [privateFile]) };
    const result = await askProtocolAgent({ userId: 1, role: 'admin', mayReadRestricted: true, question: '¿Cuánto cuesta la cocina de Dana?', channel: 'club_lyn' }, admin);
    expect(result.answer).toContain('1200 euros');
    expect(result.sources[0].cita).toContain('1200 euros');
    expect(admin.generate).not.toHaveBeenCalled();
    expect(admin.loadRestrictedFiles).toHaveBeenCalledOnce();
    expect(JSON.stringify(admin.logs[0])).not.toMatch(/Dana|1200 euros/u);
    for (const role of ['Interiorista', 'PMC']) {
      const regular = { ...dependencies([modelAnswer]), loadRestrictedFiles: vi.fn(async () => [privateFile]) };
      const response = await askProtocolAgent({ userId: 2, role, question: '¿Cuánto cuesta la cocina de Dana?', channel: 'club_lyn' }, regular);
      expect(response.answer).not.toContain('1200');
      expect(regular.loadRestrictedFiles).not.toHaveBeenCalled();
      expect(regular.generate).not.toHaveBeenCalled();
      expect(regular.logs[0].reason).toBe('tema_sensible');
      expect(regular.logs[0].question).toBe('[CONSULTA RESTRINGIDA]');
    }
  });

  it('no toma una coincidencia de una hoja entera como evidencia de la misma partida', async () => {
    const services = { ...dependencies([]), loadRestrictedFiles: vi.fn(async () => [{
      id: 'cotizador', name: 'Cotizador', mimeType: 'text/plain', audience: 'restricted' as const,
      modifiedTime: '2026-11-11T00:00:00Z', revision: '1', warnings: [],
      sections: [{ ref: 'hoja Cocina', text: '| Dana | Fregadero | 300 euros |\n| Argeo | Cocina | 1200 euros |' }],
    }]) };
    const result = await askProtocolAgent({ userId: 1, role: 'admin', mayReadRestricted: true, question: '¿Cuánto cuesta la cocina de Dana?', channel: 'club_lyn' }, services);
    expect(result.classification).not.toBe('resuelta');
    expect(result.answer).not.toContain('1200');
    expect(services.generate).not.toHaveBeenCalled();
  });

  it('niega sin consultar Gemini los sinónimos de importes a perfiles ordinarios', async () => {
    for (const question of ['¿Cuánto sale la cocina de Dana?', '¿Cuál es el valor del cotizador de Dana?']) {
      const services = dependencies([modelAnswer]);
      const result = await askProtocolAgent({ userId: 2, role: 'Interiorista', question, channel: 'club_lyn' }, services);
      expect(result.answer).toContain('No tienes acceso');
      expect(services.generate).not.toHaveBeenCalled();
      expect(services.logs[0].question).toBe('[CONSULTA RESTRINGIDA]');
    }
  });

  it('no envía al modelo una pregunta privada sin coincidencia inequívoca', async () => {
    const services = { ...dependencies([]), loadRestrictedFiles: vi.fn(async () => [{
      id: 'cotizador', name: 'Cotizador Dana', mimeType: 'text/plain', audience: 'restricted' as const,
      modifiedTime: '2026-11-11T00:00:00Z', revision: '1', warnings: [],
      sections: [{ ref: 'hoja 1', text: 'La cocina de Dana tiene un importe de 1200 euros.' }],
    }]) };
    const result = await askProtocolAgent({ userId: 1, role: 'admin', mayReadRestricted: true, question: '¿Cuál es el precio del baño de Dana?', channel: 'club_lyn' }, services);
    expect(result.answer).toContain('No encuentro un extracto inequívoco');
    expect(services.generate).not.toHaveBeenCalled();
    expect(services.logs[0].question).toBe('[CONSULTA RESTRINGIDA]');
  });

  it('interpreta una descripción indirecta sin exigir palabras exactas del protocolo', async () => {
    const services = dependencies([modelAnswer]);
    const question = 'Ya tengo listo el Excel, pero no sé quién debe darle el visto bueno antes de compartirlo.';
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question, channel: 'superagente' }, services);
    expect(result.classification).toBe('resuelta');
    expect(result.sources).toHaveLength(1);
    expect(services.generate.mock.calls[0][0]).toContain('Relaciona la situación con el procedimiento');
    expect(services.generate.mock.calls[0][1]).toContain(question);
  });

  it('permite aclarar el impacto de un retraso genérico sin clasificarlo como emergencia', async () => {
    const services = dependencies([JSON.stringify({
      clasificacion: 'aclaracion', respuesta: '¿Qué entrega se retrasa y afecta a una fecha Máxima o Crítica?', fuentes: [],
      motivo_no_respuesta: null, cargo_derivacion: null, contradiccion: null, area: 'obra', tema: 'retraso de entrega',
    })]);
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: 'Tengo una entrega encima y vamos tarde.', channel: 'superagente' }, services);
    expect(result.classification).toBe('aclaracion');
    expect(result.answer).toContain('¿Qué entrega');
    expect(services.generate).toHaveBeenCalledTimes(1);
  });

  it('no acepta una sola versión de una regla contradictoria aunque el usuario no mencione los niveles', async () => {
    const oneSided = JSON.stringify({ ...JSON.parse(modelAnswer), respuesta: 'El PMC puede mover los niveles 2 y 3 si mantiene las fechas del nivel 1.', fuentes: [{ doc_id: 'OBRA', seccion: 'diapositiva 5', cita: 'puede mover los niveles 2 y 3 si mantiene las fechas del nivel 1' }], area: 'obra', tema: 'retraso de entrega' });
    const clarification = JSON.stringify({ clasificacion: 'aclaracion', respuesta: '¿El retraso afecta una tarea de nivel 2 o 3 o una fecha protegida?', fuentes: [], motivo_no_respuesta: null, cargo_derivacion: null, contradiccion: null, area: 'obra', tema: 'retraso de entrega' });
    const services = dependencies([oneSided, clarification]);
    services.loadCorpus = async () => syntheticCorpus;
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: 'Vamos tarde con una entrega y no sé cómo proceder.', channel: 'superagente' }, services);
    expect(result.classification).toBe('aclaracion');
    expect(services.generate.mock.calls[1][1]).toContain('protocolos contradictorios');
    expect(services.logs[0].answer).not.toContain('puede mover');
  });

  it('tras dos fallos devuelve y registra una respuesta segura', async () => {
    const services = dependencies(['no es JSON', 'tampoco']);
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Cuándo revisamos?', channel: 'superagente' }, services);
    expect(result.validation).toBe('rechazada');
    expect(result.answer).toContain('No tengo una respuesta fiable');
    expect(services.logs[0].sources).toEqual([]);
  });

  it('no reintenta una indisponibilidad del proveedor', async () => {
    const services = dependencies([]);
    services.generate.mockRejectedValue(new Error('Modelo no disponible'));
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Cuándo revisamos?', channel: 'superagente' }, services);
    expect(result.validation).toBe('rechazada');
    expect(result.answer).toContain('no está disponible');
    expect(services.generate).toHaveBeenCalledTimes(1);
  });

  it('no muestra pasos inventados aunque el modelo los incluya en una respuesta sin protocolo', async () => {
    const unsafe = JSON.stringify({ clasificacion: 'no_urgente', respuesta: 'Hay que pagar 500 euros en tres días.', fuentes: [], motivo_no_respuesta: 'sin_protocolo', cargo_derivacion: 'PMC', contradiccion: null, area: 'otro', tema: 'consulta sin protocolo' });
    const services = dependencies([unsafe]);
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Qué hago sin protocolo?', channel: 'superagente' }, services);
    expect(result.answer).toContain('No encuentro una respuesta');
    expect(result.answer).not.toContain('500');
    expect(services.logs[0].answer).toBe(result.answer);
    expect(services.generate).toHaveBeenCalledTimes(1);
  });

  it('reintenta una omisión cuando una frase del corpus coincide claramente con la pregunta', async () => {
    const quoted = 'Atención al Cliente organiza las reuniones quincenales en obra con el cliente y controla los compromisos acordados.';
    const services = dependencies([
      JSON.stringify({ clasificacion: 'no_urgente', respuesta: 'No encuentro una respuesta.', fuentes: [], motivo_no_respuesta: 'sin_protocolo', cargo_derivacion: 'PMC', contradiccion: null, area: 'revisiones_y_reuniones', tema: 'reuniones con cliente' }),
      JSON.stringify({ clasificacion: 'resuelta', respuesta: 'Atención al Cliente organiza las reuniones quincenales en obra con el cliente.', fuentes: [{ doc_id: 'reuniones', seccion: 'página 1', cita: 'Atención al Cliente organiza las reuniones quincenales' }], motivo_no_respuesta: null, cargo_derivacion: null, contradiccion: null, area: 'revisiones_y_reuniones', tema: 'reuniones con cliente' }),
    ]);
    services.loadCorpus = async () => createProtocolCorpus([{ id: 'reuniones', name: 'Manual de Responsables', mimeType: 'application/pdf', modifiedTime: '2026-11-02T00:00:00Z', revision: '1', warnings: [], sections: [{ ref: 'página 1', text: quoted }] }], 1000);
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Quién organiza las reuniones quincenales en obra con el cliente?', channel: 'superagente' }, services);
    expect(result.classification).toBe('resuelta');
    expect(result.validation).toBe('reintento');
    expect(services.generate).toHaveBeenCalledTimes(2);
    expect(services.generate.mock.calls[1][1]).toContain('Manual de Responsables');
    expect(services.logs).toHaveLength(1);
  });

  it('atiende el riesgo de seguridad sin esperar al modelo', async () => {
    const services = dependencies([]);
    const result = await askProtocolAgent({ userId: 1, role: 'PMC', question: 'Hay olor a gas en la obra', channel: 'superagente' }, services);
    expect(result.classification).toBe('urgente');
    expect(result.answer).toContain('112');
    expect(services.generate).not.toHaveBeenCalled();
  });

  it('no incluye subcarpetas y mantiene un id inmutable por revisión', () => {
    expect(protocolFileAllowed('Control', 'protocolos', 'protocolos')).toBe(true);
    expect(protocolFileAllowed('Plantillas Quantifier', 'quantifier', 'protocolos')).toBe(false);
    expect(createProtocolCorpus(corpus.files, 1000).id).toBe(corpus.id);
    expect(createProtocolCorpus([{ ...corpus.files[0], revision: 'rev-2' }], 1000).id).not.toBe(corpus.id);
    expect(() => createProtocolCorpus(corpus.files, 1)).toThrow('supera el límite');
  });

  it('enmascara teléfonos nacionales y bloquea datos personales residuales', () => {
    expect(maskProtocolQuestion('Llama al 600 123 456; DNI 12345678Z')).toBe('Llama al [TELÉFONO]; DNI [DNI]');
    expect(containsUnmaskedPersonalData('maria@example.com')).toBe(true);
    expect(containsUnmaskedPersonalData('[EMAIL]')).toBe(false);
  });

  it('deniega el registro por defecto y solo admite nombres configurados exactamente', () => {
    expect(canReadProtocolLog('employee:director')).toBe(true);
    expect(canReadProtocolLog('employee:director_general')).toBe(true);
    expect(canReadProtocolLog('employee:direccion_de_operaciones')).toBe(true);
    expect(canReadProtocolLog('superadmin')).toBe(true);
    expect(canReadProtocolLog('admin')).toBe(true);
    expect(canReadProtocolLog('employee:pmc_proyectos')).toBe(false);
  });

  it('comprueba el rol administrativo de Club en el servidor y no acepta un identificador inválido', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ allowed: true }] });
    expect(await hasClubAdminRole(query, 7)).toBe(true);
    expect(query.mock.calls[0][1]).toEqual([7]);
    expect(query.mock.calls[0][0]).toContain("account.auth_provider = 'supabase'");
    expect(query.mock.calls[0][0]).toContain("assignment.rol_id IN ('admin', 'superadmin')");
    expect(await hasClubAdminRole(query, undefined)).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('no envía al modelo un documento con datos personales de clientes', async () => {
    const services = dependencies([modelAnswer]);
    services.loadCorpus = async () => createProtocolCorpus([{ ...corpus.files[0], name: 'Caso María López' }], 1000);
    await expect(askProtocolAgent({ userId: 1, role: 'PMC', question: '¿Quién revisa?', channel: 'superagente' }, services)).rejects.toThrow('datos personales');
    expect(services.generate).not.toHaveBeenCalled();
  });

  it('envía JSON estructurado con temperatura cero sin guardar la interacción en Google', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ output_text: modelAnswer }));
    const result = await callProtocolGemini('reglas', 'pregunta enmascarada', { apiKey: 'test-key', model: 'test-model', fetcher });
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(result.text).toBe(modelAnswer);
    expect(body.store).toBe(false);
    expect(body.generation_config.temperature).toBe(0);
    expect(body.response_format.mime_type).toBe('application/json');
    expect(body.system_instruction).toBe('reglas');
  });
});
