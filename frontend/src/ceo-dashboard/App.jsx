import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Bell, Bot, Building2, CalendarDays, FileText, LayoutDashboard, PhoneCall, Settings, ShieldCheck, Sparkles, Tags, UsersRound } from 'lucide-react';
import { BarChart, Bar, XAxis, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { canAccessMarketing, canAccessNetelipCalls, isConsultationOnlyCeoUser, isMeetingEditorCeoUser, isMeetingLimitedCeoUser, isConsultorCeoUser } from './CeoLogin';
import api from './api';
import TelegramUrgentBadge from './components/TelegramUrgentBadge';
import MeetingImportIssue from './components/MeetingImportIssue';
import { CONSULTOR_VIEWS, normalizeSettingsTab, readDashboardRoute, shouldShowMeetingsMigrationNotice } from './routing';
import useVisiblePolling from './useVisiblePolling';
import { importWithChunkRecovery } from '../chunkRecovery';

const ConsultaIAPanel = lazy(() => importWithChunkRecovery(() => import('./components/ConsultaIAPanel')));
const ProtocolosView = lazy(() => importWithChunkRecovery(() => import('./views/ProtocolosView')));
const BackofficeView = lazy(() => importWithChunkRecovery(() => import('./views/BackofficeView')));
const BusinessView = lazy(() => importWithChunkRecovery(() => import('./views/BusinessView')));
const GroupsView = lazy(() => importWithChunkRecovery(() => import('./views/GroupsView')));
const LabelsView = lazy(() => importWithChunkRecovery(() => import('./views/LabelsView')));
const MeetingManagementView = lazy(() => importWithChunkRecovery(() => import('./views/MeetingManagementView')));
const MarketingView = lazy(() => importWithChunkRecovery(() => import('./views/MarketingView')));
const NetelipCallsView = lazy(() => importWithChunkRecovery(() => import('./views/NetelipCallsView')));
const DecisionBandejaView = lazy(() => importWithChunkRecovery(() => import('./views/DecisionBandejaView')));
const MyWorkView = lazy(() => importWithChunkRecovery(() => import('./views/MyWorkView')));
const SettingsView = lazy(() => importWithChunkRecovery(() => import('./views/SettingsView')));
const OperationsView = lazy(() => importWithChunkRecovery(() => import('./views/OperationsView')));
const SpecialistsView = lazy(() => importWithChunkRecovery(() => import('./views/SpecialistsView')));
const TemplatesView = lazy(() => importWithChunkRecovery(() => import('./views/TemplatesView')));
const TypeChart = lazy(() => importWithChunkRecovery(() => import('./components/TypeChart')));

const NAV_SECTIONS = [
  { label: 'General', items: [{ key: 'dashboard', label: 'Resumen ejecutivo', icon: LayoutDashboard, accent: 'amber' }, { key: 'work', label: 'Mis pendientes', icon: Bell, accent: 'amber' }, { key: 'ai', label: 'Consultas IA', icon: Sparkles, accent: 'violet' }] },
  { label: 'CRM', items: [{ key: 'leads', label: 'Leads / Prospectos', icon: UsersRound, accent: 'amber' }, { key: 'clients', label: 'Clientes', icon: Building2, accent: 'emerald' }, { key: 'identities', label: 'Identidades sin resolver', icon: UsersRound, accent: 'rose' }] },
  { label: 'Marketing', items: [{ key: 'marketing', label: 'Panel de marketing', icon: BarChart3, accent: 'violet', badge: 'Nuevo' }] },
  { label: 'Netelip', items: [{ key: 'netelip', label: 'Historial de llamadas', icon: PhoneCall, accent: 'emerald' }, { key: 'decisiones', label: 'Decisiones de pase', icon: ShieldCheck, accent: 'amber' }] },
  { label: 'Operaciones', items: [{ key: 'organigrama', label: 'Organigrama y escalado', icon: UsersRound, accent: 'amber' }, { key: 'incidents', label: 'Control de obra / Incidencias', icon: ShieldCheck, accent: 'rose' }] },
  { label: 'Agente de reuniones', items: [{ key: 'meetings', label: 'Gestión de reuniones', icon: CalendarDays, accent: 'rose', badge: 'Nuevo' }] },
  { label: 'Agente de protocolos', items: [{ key: 'protocolos', label: 'Consultar protocolos', icon: FileText, accent: 'violet' }] },
  { label: 'Superagente WhatsApp', items: [{ key: 'groups', label: 'Grupos', icon: UsersRound, accent: 'emerald' }, { key: 'labels', label: 'Etiquetas', icon: Tags, accent: 'amber' }, { key: 'templates', label: 'Plantillas', icon: FileText, accent: 'amber' }, { key: 'business', label: 'Business', icon: Building2, accent: 'emerald' }] },
  { label: 'Administración', items: [{ key: 'specialists', label: 'Especialistas', icon: Bot, accent: 'violet' }, { key: 'backoffice', label: 'Backoffice', icon: ShieldCheck, accent: 'amber' }, { key: 'settings', label: 'Configuración', icon: Settings, accent: 'slate' }] },
];

const LIMITED_NAV_SECTIONS = [
  { label: 'General', items: [{ key: 'work', label: 'Mis pendientes', icon: Bell, accent: 'amber' }, { key: 'ai', label: 'Consultas IA', icon: Sparkles, accent: 'violet' }] },
  { label: 'Agente de reuniones', items: [{ key: 'meetings', label: 'Mis reuniones', icon: CalendarDays, accent: 'rose' }] },
  { label: 'Agente de protocolos', items: [{ key: 'protocolos', label: 'Consultar protocolos', icon: FileText, accent: 'violet' }] },
];
const VIEW_TITLES = {
  organigrama: 'Organigrama y escalado', leads: 'Leads / Prospectos', clients: 'Clientes', identities: 'Identidades sin resolver', incidents: 'Control de obra / Incidencias', netelip: 'Historial de llamadas', decisiones: 'Decisiones de pase', marketing: 'Panel de marketing',
  dashboard: 'Resumen ejecutivo',
  work: 'Mis pendientes',
  ai: 'Consultas IA',
  meetings: 'Gestión de reuniones',
  protocolos: 'Agente de protocolos',
  groups: 'Grupos',
  labels: 'Etiquetas',
  business: 'Catálogo Business',
  settings: 'Configuración',
  templates: 'Plantillas',
  specialists: 'Especialistas',
  backoffice: 'Backoffice',
};

function Section({ title, children, className = '' }) {
  return <div className={`dashboard-section-card ceo-card rounded-md border border-[#2E2E2E] bg-[#141414] p-4 sm:p-5 ${className}`}>{title && <h3 className="mb-4 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[#737373]">{title}</h3>}{children}</div>;
}

function formatNumber(value) {
  if (value === undefined || value === null || value === '') return '—';
  const numberValue = Number(value);
  return Number.isNaN(numberValue) ? String(value) : new Intl.NumberFormat('es-ES').format(numberValue);
}

function MetricCard({ label, value, subtext, trend }) {
  return (
    <div className="dashboard-metric-card rounded-md border border-[#2E2E2E] bg-[#141414] px-4 py-3.5">
      <p className="font-mono text-[10px] uppercase tracking-[0.13em] text-[#737373]">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight text-[#F2F2F2]">{formatNumber(value)}</p>
      <div className="mt-1.5 flex items-center gap-2"><span className="h-1 w-8 overflow-hidden rounded bg-[#2E2E2E]"><span className="block h-full w-3/4 bg-[#BFBFBF]" /></span><p className="text-[11px] text-[#737373]">{trend || subtext}</p></div>
    </div>
  );
}

function ChatCard({ chat }) {
  const name = chat.nombre || chat.id || 'Sin nombre';
  const initials = name.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  return <div className="dashboard-chat-card flex min-w-0 items-center gap-3 border-b border-[#2E2E2E] py-3 last:border-b-0"><div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#2E2E2E] text-[10px] font-semibold text-[#F2F2F2]">{initials}</div><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-[#F2F2F2]">{name}</p><p className="mt-0.5 truncate text-[11px] text-[#737373]">{chat.ultimo_mensaje || 'Sin mensajes recientes'}</p></div><span className="font-mono text-[10px] text-[#737373]">{chat.updated_at ? new Date(chat.updated_at).toLocaleDateString('es-ES') : '—'}</span></div>;
}

function formatDashboardRole(role) {
  const normalized = String(role || '').trim();
  if (!normalized) return 'Usuario';
  if (normalized === 'superadmin') return 'Superadministrador';
  if (normalized === 'consulta_publica') return 'Usuario público';
  if (normalized === 'consultor_lectura') return 'Consultor · solo lectura';
  const label = normalized.replace(/^employee:/, '').replace(/[_-]+/g, ' ');
  return label.replace(/\b\w/g, (character) => character.toUpperCase());
}

function MarketingAccessDenied() {
  return <section className="ceo-page p-4 sm:p-6 xl:p-8"><p role="alert" className="max-w-xl rounded border border-amber-300/30 bg-amber-300/[.06] p-4 text-xs leading-5 text-amber-100">No tienes permisos para ver el panel de marketing. Lo ven Dirección y las personas que indique; si lo necesitas, pídeselo a un administrador.</p></section>;
}

function NetelipAccessDenied() {
  return <section className="ceo-page p-4 sm:p-6 xl:p-8"><p role="alert" className="max-w-xl rounded border border-amber-300/30 bg-amber-300/[.06] p-4 text-xs leading-5 text-amber-100">No tienes permisos para ver el historial de llamadas de Netelip. Solo pueden verlo los roles autorizados por Producto; si lo necesitas, pídeselo a un administrador.</p></section>;
}

function Sidebar({ view, setView, consultationOnly, meetingLimited, consultor = false, onLogout, mobileOpen, onClose, user, pendingCount = 0 }) {
  // Consultor (consultor_lectura): solo Historial de llamadas y Gestión de reuniones.
  const consultorSections = NAV_SECTIONS.map((section) => ({ ...section, items: section.items.filter((item) => CONSULTOR_VIEWS.includes(item.key)) })).filter((section) => section.items.length);
  const sections = consultationOnly ? [{ label: 'General', items: [{ key: 'ai', label: 'Consultas IA', icon: Sparkles, accent: 'violet' }] }] : consultor ? consultorSections : meetingLimited ? LIMITED_NAV_SECTIONS : NAV_SECTIONS.filter((section) => (section.label !== 'Netelip' || canAccessNetelipCalls(user)) && (section.label !== 'Marketing' || canAccessMarketing(user)));
  const selectView = (nextView) => { setView(nextView); onClose(); };
  return <>
    {mobileOpen && <button aria-label="Cerrar navegación" type="button" onClick={onClose} className="fixed inset-0 z-30 bg-black/70 lg:hidden" />}
    <aside className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-[#2E2E2E] bg-[#141414] transition-transform duration-200 lg:static lg:translate-x-0 ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}>
      <div className="flex items-center gap-2 border-b border-[#2E2E2E] px-4 py-5"><span className="size-4 rounded-sm bg-gradient-to-br from-amber-300 to-cyan-500 shadow-[0_0_16px_rgba(56,189,248,0.25)]" /><div><p className="text-sm font-semibold text-[#F2F2F2]">LYN Superagente</p><p className="mt-0.5 text-[10px] text-[#737373]">Centro de operaciones</p></div></div>
      <nav className="flex-1 overflow-y-auto px-3 py-4">
        {sections.map((section) => <div key={section.label} className="mb-5"><p className="mb-1.5 px-2 font-mono text-[9px] uppercase tracking-[0.15em] text-[#737373]">{section.label}</p>{section.emptyLabel && <p className="px-2 text-[10px] leading-4 text-[#4A4A4A]">{section.emptyLabel}</p>}{section.items.map((item) => {
          const Icon = item.icon || Sparkles;
          const active = view === item.key;
          return <button key={item.key} type="button" onClick={() => selectView(item.key)} className={`dashboard-nav-item group flex w-full items-center gap-2.5 px-2.5 py-2 text-left text-xs ${active ? 'is-active font-semibold text-[#F2F2F2]' : 'text-[#BFBFBF]'}`}>
            <span className={`dashboard-nav-icon accent-${item.accent || 'slate'}`}><Icon size={14} strokeWidth={1.8} /></span>
            <span className="flex-1">{item.label}</span>
            {item.key === 'work' && pendingCount > 0 && <span className={`dashboard-nav-badge ${active ? 'is-active' : ''}`}>{pendingCount > 99 ? '99+' : pendingCount}</span>}
            {item.badge && <span className={`dashboard-nav-badge ${active ? 'is-active' : ''}`}>{item.badge}</span>}
          </button>;
        })}</div>)}
      </nav>
      <div className="border-t border-[#2E2E2E] p-3"><div className="flex items-center gap-2.5 rounded border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5"><span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-amber-300/25 bg-amber-300/10 text-[10px] font-semibold text-amber-200">{String(user?.nombre || user?.usuario || 'LY').split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</span><div className="min-w-0 flex-1"><p className="truncate text-xs font-medium text-[#F2F2F2]">{user?.nombre || user?.usuario || 'Usuario'}</p><p className="mt-0.5 truncate text-[10px] text-amber-300">{formatDashboardRole(user?.rol)}</p></div><button type="button" onClick={onLogout} className="shrink-0 text-[11px] text-[#737373] hover:text-[#F2F2F2]">Salir</button></div></div>
    </aside>
  </>;
}

export default function CEOApp({ user, onLogout }) {
  const consultationOnly = isConsultationOnlyCeoUser(user);
  const meetingLimited = isMeetingLimitedCeoUser(user);
  const meetingEditor = isMeetingEditorCeoUser(user);
  const consultor = isConsultorCeoUser(user);
  // Sin notificaciones de reuniones: el acceso de consultas y el consultor (no tiene tareas asignadas).
  const withoutWork = consultationOnly || consultor;
  const [metrics, setMetrics] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const mainRef = useRef(null);
  const initialRoute = readDashboardRoute(window.location.search, consultationOnly, consultor);
  const [view, setView] = useState(initialRoute.view);
  const [settingsTab, setSettingsTab] = useState(initialRoute.settingsTab);
  const [work, setWork] = useState({ items: [], unread: 0, total: 0, actions: 0, reviews: 0 });
  const [workLoading, setWorkLoading] = useState(false);
  const workRequest = useRef(0);
  const workPending = useRef(false);
  const [workOpen, setWorkOpen] = useState(false);
  const [openMeetingId, setOpenMeetingId] = useState('');
  const [contactQuery, setContactQuery] = useState('');
  const [importIssue, setImportIssue] = useState(null);
  const [showMeetingsMigrationNotice, setShowMeetingsMigrationNotice] = useState(() => {
    try { return shouldShowMeetingsMigrationNotice(window.localStorage.getItem('lyn-meetings-drive-config-migration-v1')); } catch { return true; }
  });

  const selectView = (nextView) => {
    setView(nextView);
    if (nextView === 'settings') setSettingsTab('general');
  };

  const dismissMeetingsMigrationNotice = () => {
    setShowMeetingsMigrationNotice(false);
    try { window.localStorage.setItem('lyn-meetings-drive-config-migration-v1', 'dismissed'); } catch { /* localStorage unavailable */ }
  };

  useEffect(() => {
    if (consultationOnly && view !== 'ai') setView('ai');
    if (consultor && !CONSULTOR_VIEWS.includes(view)) setView('netelip');
    // Netelip sin permiso no redirige: la vista muestra el aviso de que no tiene permisos (Q09).
    if (meetingLimited && !['ai', 'meetings', 'work', 'netelip', 'protocolos'].includes(view)) setView('meetings');
  }, [consultationOnly, meetingLimited, consultor, view]);
  useEffect(() => {
    const handlePopState = () => {
      const route = readDashboardRoute(window.location.search, consultationOnly, consultor);
      setView(route.view);
      setSettingsTab(route.settingsTab);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [consultationOnly, consultor]);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (view === 'dashboard') url.searchParams.delete('view'); else url.searchParams.set('view', view);
    if (view === 'settings') url.searchParams.set('tab', normalizeSettingsTab(settingsTab)); else url.searchParams.delete('tab');
    window.history.replaceState({}, '', url);
    mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [view, settingsTab]);

  const loadWork = useCallback(async (background = false) => {
    if (withoutWork || (background && workPending.current)) return;
    const requestId = ++workRequest.current;
    workPending.current = true;
    if (!background) setWorkLoading(true);
    try {
      const result = await api.meetings.workItems();
      if (requestId === workRequest.current) setWork(result || { items: [], unread: 0, total: 0, actions: 0, reviews: 0 });
    } catch {} finally {
      if (requestId === workRequest.current) { workPending.current = false; setWorkLoading(false); }
    }
  }, [withoutWork, user?.id, user?.usuario]);

  const markWorkRead = async (keys) => {
    if (!keys?.length) return;
    try { await api.meetings.markWorkItemsRead(keys); await loadWork(); } catch { /* The work item remains available even if its visual notification cannot be marked. */ }
  };

  const openWorkItem = (item) => {
    setWorkOpen(false);
    if (item.kind === 'import_error') { setImportIssue(item); return; }
    setOpenMeetingId(item.artifactId);
    setView('meetings');
  };

  const loadMetrics = async () => {
    setLoading(true);
    setError('');
    try { setMetrics((await api.metrics()) || {}); } catch (requestError) { setError(requestError.message); } finally { setLoading(false); }
  };

  useEffect(() => { if (!consultationOnly && !meetingLimited && view === 'dashboard') loadMetrics(); }, [consultationOnly, meetingLimited, view]);
  useEffect(() => {
    setWork({ items: [], unread: 0, total: 0, actions: 0, reviews: 0 });
    void loadWork();
    return () => { workRequest.current += 1; workPending.current = false; };
  }, [loadWork]);
  const pollWork = useCallback(() => loadWork(true), [loadWork]);
  useVisiblePolling(pollWork, 30_000, !withoutWork);

  const renderView = () => <Suspense fallback={<p role="status" className="p-6 text-sm text-[#BFBFBF]">Cargando sección…</p>}>{renderLoadedView()}</Suspense>;
  const renderLoadedView = () => {
    if (consultationOnly) return <ConsultaIAPanel />;
    // Consultor: nunca se pinta otra vista (ni un instante antes de redirigir), todo en solo lectura y sin enlaces a fichas de
    // leads o clientes. Reuniones: todas, con el flujo estándar (sin el flujo por proyecto, que depende del organigrama).
    if (consultor) return view === 'meetings' ? <MeetingManagementView readOnlyViewer canEdit={false} /> : <NetelipCallsView readOnly />;
    switch (view) {
      case 'groups': return <GroupsView />;
      case 'work': return <MyWorkView work={work} loading={workLoading} onOpen={openWorkItem} onMarkRead={markWorkRead} />;
      case 'meetings': return <>{!meetingLimited && showMeetingsMigrationNotice && <div className="ceo-page px-4 pt-4 sm:px-6 xl:px-8"><div className="flex flex-col gap-3 rounded-md border border-amber-300/25 bg-amber-300/5 p-4 text-xs text-[#BFBFBF] sm:flex-row sm:items-center sm:justify-between"><p>La configuración de Google Drive ahora está en <button type="button" onClick={() => { setSettingsTab('meetings'); setView('settings'); }} className="font-semibold text-amber-300 hover:text-amber-200">Configuración › Agente de reuniones</button>.</p><button type="button" onClick={dismissMeetingsMigrationNotice} className="shrink-0 text-[#737373] hover:text-[#F2F2F2]">Entendido</button></div></div>}<MeetingManagementView limitedAccess={meetingLimited} canEdit={meetingEditor} openMeetingId={openMeetingId} onMeetingOpened={() => setOpenMeetingId('')} /></>;
      case 'protocolos': return <ProtocolosView />;
      case 'labels': return <LabelsView />;
      case 'business': return <BusinessView />;
      case 'settings': return <SettingsView activeTab={settingsTab} onTabChange={setSettingsTab} onOpenMeeting={(id) => { setOpenMeetingId(id); setView('meetings'); }} />;
      case 'decisiones': if (!canAccessNetelipCalls(user)) return <NetelipAccessDenied />; return <DecisionBandejaView />;
      case 'marketing': if (!canAccessMarketing(user)) return <MarketingAccessDenied />; return <MarketingView />;
      case 'netelip': if (!canAccessNetelipCalls(user)) return <NetelipAccessDenied />; return <NetelipCallsView onOpenContact={(contact) => { setContactQuery(contact.name); setView(contact.type === 'client' ? 'clients' : 'leads'); }} />;
      case 'organigrama': case 'leads': case 'clients': case 'identities': case 'incidents': return <OperationsView key={view} mode={view} initialQuery={contactQuery} onInitialQueryUsed={() => setContactQuery('')} onOpenMeeting={(id) => { setOpenMeetingId(id); setView('meetings'); }} />;
      case 'templates': return <TemplatesView />;
      case 'specialists': return <SpecialistsView />;
      case 'backoffice': return <BackofficeView />;
      case 'ai': return <ConsultaIAPanel />;
      default: return <div className="ceo-page p-4 sm:p-6 xl:p-8"><div>{metrics && <><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><MetricCard label="Mensajes" value={metrics.totals?.mensajes} subtext="Total registros" /><MetricCard label="Chats activos" value={metrics.totals?.chats_activos} subtext="Conversaciones únicas" /><MetricCard label="Chats últimas 24 h" value={metrics.totals?.chats_ultimas_24h} subtext="Actividad reciente" /><MetricCard label="Chats última hora" value={metrics.totals?.chats_ultima_1h} subtext="Actividad en vivo" /></div><div className="mt-5 grid gap-4 xl:grid-cols-5"><Section title="Distribución por tipo" className="xl:col-span-2"><TypeChart byType={metrics.byType} /></Section><Section title="Chats destacados" className="xl:col-span-3">{(metrics.topChats || []).slice(0, 8).map((chat) => <ChatCard key={chat.id} chat={chat} />)}{!(metrics.topChats || []).length && <p className="py-8 text-center text-xs text-[#737373]">Sin chats destacados.</p>}</Section></div></>}<div className="mt-5"><ConsultaIAPanel /></div></div></div>;
    }
  };

return <div className="flex min-h-screen bg-[#0D0D0D] text-[#F2F2F2] selection:bg-[#BFBFBF] selection:text-black"><Sidebar view={view} setView={selectView} consultationOnly={consultationOnly} meetingLimited={meetingLimited} consultor={consultor} onLogout={onLogout} mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} user={user} pendingCount={work.items.filter((item) => item.kind === 'action' && item.unread).length} /><main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto"><header className="sticky top-0 z-20 flex min-h-16 items-center justify-between gap-4 border-b border-[#2E2E2E] bg-[#141414]/95 px-4 backdrop-blur sm:px-6 xl:px-8"><div className="flex min-w-0 items-center gap-3"><button type="button" aria-label="Abrir navegación" onClick={() => setMobileOpen(true)} className="rounded border border-[#2E2E2E] p-2 text-[#BFBFBF] hover:border-[#737373] lg:hidden"><svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg></button><div className="min-w-0"><p className="truncate text-xs text-[#737373]">Dashboard <span className="px-1 text-[#4A4A4A]">/</span> {view === 'meetings' ? meetingLimited ? 'Mis reuniones' : 'Agente de reuniones' : view === 'settings' ? 'Configuración' : view === 'netelip' ? 'Netelip' : view === 'marketing' ? 'Marketing' : consultationOnly ? 'Acceso de consultas' : 'Operaciones'}</p><h1 className="truncate text-sm font-semibold text-[#F2F2F2]">{VIEW_TITLES[view] || 'Dashboard'}</h1></div></div><div className="relative flex shrink-0 items-center gap-2"><TelegramUrgentBadge />{!withoutWork && <><button type="button" aria-label="Abrir mis notificaciones" onClick={() => setWorkOpen((open) => !open)} className="relative rounded border border-[#2E2E2E] p-2 text-[#BFBFBF] hover:border-amber-300/50 hover:text-amber-100"><Bell size={15} />{work.unread > 0 && <span className="absolute -right-1 -top-1 flex min-w-4 h-4 items-center justify-center rounded-full bg-amber-300 px-1 text-[9px] font-bold text-[#0D0D0D]">{work.unread > 99 ? '99+' : work.unread}</span>}</button>{workOpen && <div className="absolute right-0 top-11 z-50 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-md border border-[#2E2E2E] bg-[#141414] text-left shadow-2xl"><div className="flex items-center justify-between border-b border-[#2E2E2E] px-3 py-2.5"><span className="text-xs font-semibold text-[#F2F2F2]">Notificaciones</span><button type="button" onClick={() => { setWorkOpen(false); setView('work'); }} className="text-[11px] text-amber-200 hover:text-amber-100">Ver todo</button></div>{work.items.slice(0, 5).map((item) => <button key={item.key} type="button" onClick={() => { void markWorkRead([item.key]); openWorkItem(item); }} className="flex w-full gap-2 border-b border-[#2E2E2E] px-3 py-2.5 text-left hover:bg-[#0D0D0D]"><span className={`mt-1 size-1.5 shrink-0 rounded-full ${item.unread ? 'bg-amber-300' : 'bg-transparent'}`} /><span className="min-w-0"><span className="block truncate text-xs font-medium text-[#F2F2F2]">{item.title}</span><span className="mt-0.5 block truncate text-[10px] text-[#737373]">{item.meetingName}</span></span></button>)}{!work.items.length && <p className="px-3 py-6 text-center text-xs text-[#737373]">No tienes notificaciones pendientes.</p>}</div>}</>}{!consultationOnly && !meetingLimited && view === 'dashboard' && <button type="button" onClick={loadMetrics} disabled={loading} className="hidden rounded border border-[#2E2E2E] px-3 py-2 text-xs text-[#BFBFBF] hover:border-[#737373] disabled:opacity-40 sm:block">{loading ? 'Actualizando…' : 'Actualizar'}</button>}<span className="hidden rounded border border-[#2E2E2E] px-2.5 py-1.5 text-[10px] text-[#BFBFBF] sm:block">Operación centralizada</span><span title={user?.usuario || 'Usuario'} className="flex size-8 items-center justify-center rounded-full bg-[#2E2E2E] text-[10px] font-semibold text-[#F2F2F2]">{String(user?.usuario || 'LY').slice(0, 2).toUpperCase()}</span></div></header>{!consultationOnly && !meetingLimited && error && view === 'dashboard' && <div className="mx-4 mt-4 rounded border border-red-900/70 bg-red-950/30 p-3 text-xs text-red-200 sm:mx-6 xl:mx-8">{error}</div>}{renderView()}{importIssue && <MeetingImportIssue key={importIssue.artifactId} issue={importIssue} canAssign={!meetingLimited && !consultationOnly} onClose={() => setImportIssue(null)} onChanged={loadWork} />}</main></div>;
}
