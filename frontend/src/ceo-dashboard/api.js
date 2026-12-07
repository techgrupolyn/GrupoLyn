const BASE = '/api';

async function request(path, options = {}) {
  const token = localStorage.getItem('ceo_token');
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (res.status === 401) {
      localStorage.removeItem('lyn_ceo_user');
      localStorage.removeItem('ceo_token');
      window.location.assign('/?view=ceo');
    }
    let message = 'No se pudo completar la operación. Vuelve a intentarlo.';
    try {
      const payload = JSON.parse(text);
      if (payload && typeof payload.error === 'string') message = payload.error;
    } catch {}
    const err = new Error(`HTTP ${res.status}: ${message}`);
    err.status = res.status;
    err.body = message;
    throw err;
  }
  return res.json().catch(() => null);
}

/** Descarga de archivos (p. ej. .docx) con la sesión del Dashboard. */
async function requestBlob(path) {
  const token = localStorage.getItem('ceo_token');
  const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    err.body = 'No se pudo descargar el archivo. Vuelve a intentarlo.';
    throw err;
  }
  return res.blob();
}

export const api = {
  projectMeetings: {
    recording: (id) => request(`/project-meetings/${encodeURIComponent(id)}/recording`),
    resolution: (page = 1) => request(`/project-meetings/resolution?page=${page}`),
    resolutionDetail: (id) => request(`/project-meetings/resolution/${encodeURIComponent(id)}`),
    linkProjects: (id, body) => request(`/project-meetings/resolution/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
    reviewerProjects: () => request('/project-meetings/reviewers'),
    reviewers: (id) => request(`/project-meetings/reviewers/${encodeURIComponent(id)}`),
    saveReviewers: (id, body) => request(`/project-meetings/reviewers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
    mode: () => request('/project-meetings/mode'),
    list: (filters = {}) => request(`/project-meetings?${new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null))}`),
    get: (id) => request(`/project-meetings/${encodeURIComponent(id)}`),
    workflow: (id, body) => request(`/project-meetings/${encodeURIComponent(id)}/workflow`, { method: 'POST', body: JSON.stringify(body) }),
    saveAction: (id, actionId, body) => request(`/project-meetings/${encodeURIComponent(id)}/actions${actionId ? `/${encodeURIComponent(actionId)}` : ''}`, { method: actionId ? 'PUT' : 'POST', body: JSON.stringify(body) }),
    deleteAction: (id, actionId, reason) => request(`/project-meetings/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
    escalate: (id, actionId, escalated) => request(`/project-meetings/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/escalation`, { method: 'PUT', body: JSON.stringify({ escalated }) }),
    manageAdditionalResponsible: (id, actionId, body) => request(`/project-meetings/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/responsibles`, { method: 'PUT', body: JSON.stringify(body) }),
    removeAdditionalResponsible: (id, actionId, body) => request(`/project-meetings/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/responsibles`, { method: 'DELETE', body: JSON.stringify(body) }),
  },
  operations: {
    organization: () => request('/directory/organization'),
    assign: (body) => request('/directory/organization/assignments', { method: 'POST', body: JSON.stringify(body) }),
    removeAssignment: (id) => request(`/directory/organization/assignments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    escalations: () => request('/operations/escalations'),
    escalate: (id, reason) => request(`/operations/escalations/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ reason }) }),
    incidents: () => request('/operations/incidents'),
    resolveIncident: (id, resolved, note) => request(`/operations/incidents/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ resolved, note }) }),
    leads: () => request('/crm/leads'),
    saveLead: (id, body) => request(`/crm/leads/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
    identities: () => request('/crm/identities'),
    history: (entity, id) => request(`/operations/history/${encodeURIComponent(entity)}/${encodeURIComponent(id)}`),
  },
  metrics: () => request('/ceo/metrics'),
  chats: () => request('/chats'),
  ceoChats: () => request('/ceo/chats'),
  messages: (chatId) => request(`/chats/${encodeURIComponent(chatId)}/mensajes`),
  sendText: (chatId, texto) => request('/enviar', { method: 'POST', body: JSON.stringify({ chatId, texto }) }),
  askAI: (pregunta) => request('/ceo/ask', { method: 'POST', body: JSON.stringify({ pregunta }) }),
  protocols: {
    status: () => request('/protocolos/estado'),
    projects: () => request('/protocolos/proyectos'),
    ask: (pregunta, proyecto) => request('/protocolos/consultar', { method: 'POST', body: JSON.stringify({ pregunta, ...(proyecto?{proyecto}:{}) }) }),
    feedback: (id, resuelta) => request(`/protocolos/${encodeURIComponent(id)}/confirmar`, { method: 'POST', body: JSON.stringify({ resuelta }) }),
    sync: () => request('/protocolos/sincronizar', { method: 'POST' }),
    queries: (offset = 0) => request(`/protocolos/consultas?offset=${offset}`),
    report: (filters) => request(`/protocolos/reporte?${new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null))}`),
  },
  roles: () => request('/roles'),
  createRole: (rol) => request('/roles', { method: 'POST', body: JSON.stringify(rol) }),
  employees: () => request('/empleados'),
  createEmployee: (emp) => request('/empleados', { method: 'POST', body: JSON.stringify(emp) }),
  directory: {
    overview: () => request('/directory'),
    syncStatus: () => request('/directory/sync/status'),
    sync: () => request('/directory/sync', { method: 'POST' }),
    addProjectAlias: (projectId, alias) => request(`/directory/projects/${encodeURIComponent(projectId)}/aliases`, { method: 'POST', body: JSON.stringify({ alias }) }),
    removeProjectAlias: (projectId, aliasId) => request(`/directory/projects/${encodeURIComponent(projectId)}/aliases/${encodeURIComponent(aliasId)}`, { method: 'DELETE' }),
  },
  groupMembers: (groupJid) => request(`/group/participants?groupJid=${encodeURIComponent(groupJid)}`),
  groupInfos: (groupJid) => request(`/group/infos?groupJid=${encodeURIComponent(groupJid)}`),
  groupInviteCode: (groupJid) => request(`/group/inviteCode?groupJid=${encodeURIComponent(groupJid)}`),
  groupInviteInfo: (inviteCode) => request(`/group/inviteInfo?inviteCode=${encodeURIComponent(inviteCode)}`),
  createGroup: (subject, participants, description, promoteParticipants) => request('/group/create', { method: 'POST', body: JSON.stringify({ subject, participants, description, promoteParticipants }) }),
  sendGroupInvite: (groupJid, description, numbers) => request('/group/sendInvite', { method: 'POST', body: JSON.stringify({ groupJid, description, numbers }) }),
  addGroupParticipants: (groupJid, participants) => request('/group/updateParticipant', { method: 'POST', body: JSON.stringify({ groupJid, action: 'add', participants }) }),
  removeGroupParticipants: (groupJid, participants) => request('/group/updateParticipant', { method: 'POST', body: JSON.stringify({ groupJid, action: 'remove', participants }) }),
  promoteGroupParticipants: (groupJid, participants) => request('/group/updateParticipant', { method: 'POST', body: JSON.stringify({ groupJid, action: 'promote', participants }) }),
  demoteGroupParticipants: (groupJid, participants) => request('/group/updateParticipant', { method: 'POST', body: JSON.stringify({ groupJid, action: 'demote', participants }) }),
  groups: {
    infos: (groupJid) => request(`/group/infos?groupJid=${encodeURIComponent(groupJid)}`),
    participants: (groupJid) => request(`/group/participants?groupJid=${encodeURIComponent(groupJid)}`),
    inviteCode: (groupJid) => request(`/group/inviteCode?groupJid=${encodeURIComponent(groupJid)}`),
    inviteInfo: (inviteCode) => request(`/group/inviteInfo?inviteCode=${encodeURIComponent(inviteCode)}`),
    create: (subject, participants, description, promoteParticipants) => request('/group/create', { method: 'POST', body: JSON.stringify({ subject, participants, description, promoteParticipants }) }),
    subject: (groupJid, subject) => request('/group/subject', { method: 'POST', body: JSON.stringify({ groupJid, subject }) }),
    description: (groupJid, description) => request('/group/description', { method: 'POST', body: JSON.stringify({ groupJid, description }) }),
    picture: (groupJid, image) => request('/group/picture', { method: 'POST', body: JSON.stringify({ groupJid, image }) }),
    invite: (groupJid, description, numbers) => request('/group/sendInvite', { method: 'POST', body: JSON.stringify({ groupJid, description, numbers }) }),
    revokeInvite: (groupJid) => request('/group/revokeInvite', { method: 'POST', body: JSON.stringify({ groupJid }) }),
    updateParticipant: (groupJid, action, participants) => request('/group/updateParticipant', { method: 'POST', body: JSON.stringify({ groupJid, action, participants }) }),
    updateSetting: (groupJid, action) => request('/group/updateSetting', { method: 'POST', body: JSON.stringify({ groupJid, action }) }),
    toggleEphemeral: (groupJid, expiration) => request('/group/toggleEphemeral', { method: 'POST', body: JSON.stringify({ groupJid, expiration }) }),
    leave: (groupJid) => request('/group/leave', { method: 'DELETE', body: JSON.stringify({ groupJid }) }),
  },
  specialists: {
    list: () => request('/specialists'),
    get: (id) => request(`/specialists/${encodeURIComponent(id)}`),
    update: (id, body) => request(`/specialists/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  },
  chat: {
    privacySettings: () => request('/chat/privacy'),
    sendPresence: (number, presence, delay) => request('/chat/presence', { method: 'POST', body: JSON.stringify({ number, presence, delay }) }),
  },
  labels: {
    list: () => request('/labels'),
    handle: (body) => request('/labels/handle', { method: 'POST', body: JSON.stringify(body) }),
  },
  templates: {
    list: () => request('/templates'),
    create: (name, language, components, tipo = 'template') => request('/templates', { method: 'POST', body: JSON.stringify({ name, language, components, tipo }) }),
    update: (id, name, language, components) => request(`/templates/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name, language, components }) }),
    delete: (id) => request(`/templates/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ id }) }),
  },
  business: {
    catalog: (number) => request('/business/catalog', { method: 'POST', body: JSON.stringify({ number }) }),
    collections: (number) => request('/business/collections', { method: 'POST', body: JSON.stringify({ number }) }),
  },
  settings: {
    find: () => request('/settings/find'),
    set: (body) => request('/settings/set', { method: 'POST', body: JSON.stringify(body) }),
  },
  proxySet: (body) => request('/proxy/set', { method: 'POST', body: JSON.stringify(body) }),
  whatsappAccounts: {
    list: () => request('/whatsapp-accounts'),
    create: (payload) => request('/whatsapp-accounts', { method: 'POST', body: JSON.stringify(payload) }),
    disconnect: (id) => request(`/whatsapp-accounts/${encodeURIComponent(id)}/disconnect`, { method: 'POST' }),
    status: (id) => request(`/whatsapp-accounts/${encodeURIComponent(id)}/status`),
    update: (id, payload) => request(/whatsapp-accounts/, { method: 'PATCH', body: JSON.stringify(payload) }),
  },
  // Panel de marketing (869fny1et).
  marketing: {
    panel: () => request('/marketing/panel'),
    saveWeights: (body) => request('/marketing/ponderaciones', { method: 'PUT', body: JSON.stringify(body) }),
    rules: () => request('/marketing/reglas'),
    saveRules: (body) => request('/marketing/reglas', { method: 'PUT', body: JSON.stringify(body) }),
    load: (fuentes) => request('/marketing/cargar', { method: 'POST', body: JSON.stringify(fuentes ? { fuentes } : {}) }),
  },
  netelip: {
    calls: (query) => request(`/netelip/calls?${query}`),
    call: (id) => request(`/netelip/calls/${encodeURIComponent(id)}`),
    filterOptions: () => request('/netelip/calls/filter-options'),
    // Audio de la llamada grabada (1an2gnpzyp7): llega con la sesión y se reproduce desde una URL blob: local.
    audio: (id) => requestBlob(`/netelip/calls/${encodeURIComponent(id)}/audio`),
    // Calificador interno de llamadas (869e9y98n).
    evaluation: (id) => request(`/netelip/calls/${encodeURIComponent(id)}/evaluacion`),
    addEvaluationFeedback: (id, texto) => request(`/netelip/calls/${encodeURIComponent(id)}/evaluacion/feedback`, { method: 'POST', body: JSON.stringify({ texto }) }),
    // Decisión de pase del SDR (N-1.4): su propuesta en el detalle de la llamada; la de la IA solo se ve tras registrar la suya.
    decision: (id) => request(`/netelip/calls/${encodeURIComponent(id)}/decision`),
    saveDecision: (id, body) => request(`/netelip/calls/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(body) }),
    objections: (filters = {}) => request(`/netelip/objeciones?${new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null))}`),
    salespeople: () => request('/netelip/comerciales'),
    saveSalesperson: (extension, body) => request(`/netelip/comerciales/${encodeURIComponent(extension)}`, { method: 'PUT', body: JSON.stringify(body) }),
    // Documento del entrenador de llamadas (versiones, actualizar con las llamadas nuevas y publicar en Drive).
    trainer: () => request('/netelip/entrenador'),
    updateTrainer: () => request('/netelip/entrenador/actualizar', { method: 'POST' }),
    publishTrainer: (numero) => request(`/netelip/entrenador/versiones/${encodeURIComponent(numero)}/publicar`, { method: 'POST' }),
    trainerDocx: (numero) => requestBlob(`/netelip/entrenador/versiones/${encodeURIComponent(numero)}/docx`),
  },
  // N-1.0: llamadas cuyo teléfono coincide con varias tarjetas de ClickUp y su asignación a mano.
  captacionLlamadas: {
    sinAsignar: () => request('/captacion/llamadas/sin-asignar'),
    asignar: (llamadaId, tarea) => request(`/captacion/llamadas/${encodeURIComponent(llamadaId)}/asignar`, { method: 'POST', body: JSON.stringify({ clickup_task_id: tarea }) }),
  },
  // Bandeja de Ernesto (N-1.4): casos con la propuesta del SDR y la de la IA, confirmar o corregir, y el acierto del piloto.
  decisiones: {
    bandeja: (estado = 'pendientes') => request(`/captacion/decisiones/bandeja?estado=${encodeURIComponent(estado)}`),
    caso: (llamadaId) => request(`/captacion/decisiones/llamada/${encodeURIComponent(llamadaId)}`),
    confirmar: (llamadaId, body = {}) => request(`/captacion/decisiones/llamada/${encodeURIComponent(llamadaId)}/confirmar`, { method: 'POST', body: JSON.stringify(body) }),
    corregir: (llamadaId, body) => request(`/captacion/decisiones/llamada/${encodeURIComponent(llamadaId)}/corregir`, { method: 'POST', body: JSON.stringify(body) }),
    acierto: () => request('/captacion/decisiones/acierto'),
  },
  meetings: {
    recording: (id) => request(`/meetings/${encodeURIComponent(id)}/recording`),
    setOrganizer: (artifactId, employeeId) => request(`/meetings/${encodeURIComponent(artifactId)}/organizer`, { method: 'PUT', body: JSON.stringify({ employee_id: employeeId }) }),
    detectOrganizer: (artifactId) => request(`/meetings/${encodeURIComponent(artifactId)}/organizer/detect`, { method: 'POST' }),
    list: ({ page = 1, pageSize = 25, q = '', filter = 'all', dateFrom = '', dateTo = '', recentDays = '', sort = 'recent', projectId = '', pmc = '', contactId = '', role = '' } = {}) => {
      const params = new URLSearchParams({ page: String(page), page_size: String(pageSize), filter, sort });
      if (q) params.set('q', q);
      if (projectId) params.set('project_id', projectId);
      if (pmc) params.set('pmc', pmc);
      if (contactId) params.set('contact_id', contactId);
      if (role) params.set('role', role);
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      if (recentDays) params.set('recent_days', String(recentDays));
      return request(`/meetings?${params.toString()}`);
    },
    filterOptions: () => request('/meetings/filter-options'),
    workItems: () => request('/meetings/work-items'),
    markWorkItemsRead: (keys) => request('/meetings/work-items/read', { method: 'POST', body: JSON.stringify({ keys }) }),
    get: (artifactId) => request(`/meetings/${encodeURIComponent(artifactId)}`),
    update: (artifactId, payload) => request(`/meetings/${encodeURIComponent(artifactId)}`, { method: 'PUT', body: JSON.stringify(payload) }),
    analyze: (artifactId) => request(`/meetings/${encodeURIComponent(artifactId)}/analyze`, { method: 'POST' }),
    recordingNotice: (artifactId, body) => request(`/meetings/${encodeURIComponent(artifactId)}/recording-notice`, { method: 'POST', body: JSON.stringify(body) }),
    retag: () => request('/meetings/retag', { method: 'POST' }),
    reanalyzeMissingPmc: () => request('/meetings/reanalyze-missing-pmc', { method: 'POST' }),
    addAction: (artifactId, payload) => request(`/meetings/${encodeURIComponent(artifactId)}/actions`, { method: 'POST', body: JSON.stringify(payload) }),
    updateAction: (artifactId, actionId, payload) => request(`/meetings/${encodeURIComponent(artifactId)}/actions/${encodeURIComponent(actionId)}`, { method: 'PUT', body: JSON.stringify(payload) }),
    assignResponsible: (artifactId, actionId, payload) => request(`/meetings/${encodeURIComponent(artifactId)}/actions/${encodeURIComponent(actionId)}/responsible`, { method: 'PUT', body: JSON.stringify(payload) }),
    removePrimaryResponsible: (artifactId, actionId) => request(`/meetings/${encodeURIComponent(artifactId)}/actions/${encodeURIComponent(actionId)}/responsible`, { method: 'DELETE' }),
    manageAdditionalResponsible: (artifactId, actionId, payload) => request(`/meetings/${encodeURIComponent(artifactId)}/actions/${encodeURIComponent(actionId)}/responsibles`, { method: 'PUT', body: JSON.stringify(payload) }),
    removeAdditionalResponsible: (artifactId, actionId, person) => request(`/meetings/${encodeURIComponent(artifactId)}/actions/${encodeURIComponent(actionId)}/responsibles/${encodeURIComponent(person.kind)}/${encodeURIComponent(person.id)}`, { method: 'DELETE' }),
    deleteAction: (artifactId, actionId) => request(`/meetings/${encodeURIComponent(artifactId)}/actions/${encodeURIComponent(actionId)}`, { method: 'DELETE' }),
    workflow: (artifactId, command, reason = '', recipientId = '') => request(`/meetings/${encodeURIComponent(artifactId)}/workflow`, { method: 'POST', body: JSON.stringify({ command, reason, recipient_id: recipientId || null }) }),
    configuration: () => request('/meetings/configuration'),
    updateConfiguration: (payload) => request('/meetings/configuration', { method: 'PUT', body: JSON.stringify(payload) }),
  },
  googleDrive: {
    status: () => request('/google-drive/status'),
    connect: () => request('/google-drive/connect', { method: 'POST' }),
    removeConnection: (id) => request(`/google-drive/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    addFolder: (payload) => request('/google-drive/folders', { method: 'POST', body: JSON.stringify(payload) }),
    removeFolder: (id) => request(`/google-drive/folders/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    syncFolder: (id) => request(`/google-drive/folders/${encodeURIComponent(id)}/sync`, { method: 'POST' }),
    artifacts: (folderId = '') => request(`/google-drive/artifacts${folderId ? `?folder_id=${encodeURIComponent(folderId)}` : ''}`),
    artifact: (id) => request(`/google-drive/artifacts/${encodeURIComponent(id)}`),
  },
  extensionInvitations: {
    list: () => request('/extension/invitations'),
    create: (label, accountId, expiresInHours = 24) => request('/extension/invitations', { method: 'POST', body: JSON.stringify({ label, account_id: accountId, expires_in_hours: expiresInHours }) }),
    revoke: (id) => request(`/extension/invitations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  profile: {
    picture: (number, picture) => request('/profile/picture', { method: 'POST', body: JSON.stringify({ number, picture }) }),
    name: (name) => request('/profile/name', { method: 'POST', body: JSON.stringify({ name }) }),
    status: (status) => request('/profile/status', { method: 'POST', body: JSON.stringify({ status }) }),
    removePicture: () => request('/profile/picture', { method: 'DELETE' }),
  },
};

export default api;
