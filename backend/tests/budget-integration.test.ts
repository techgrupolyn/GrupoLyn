import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import type {Pool} from 'pg';
import {createBudgetIntegration} from '../budget-integration.ts';
import type {ProtocolAgentDependencies} from '../protocol-agent.ts';
const mock=vi.hoisted(()=>({protocol:vi.fn(),budget:vi.fn(),options:vi.fn(),identity:vi.fn(),client:vi.fn(),enabled:false}));
vi.mock('../protocol-agent.ts',()=>({askProtocolAgent:mock.protocol}));
vi.mock('../budget-agent.ts',async original=>({...await original<typeof import('../budget-agent.ts')>(),askBudgetAgent:mock.budget,listBudgetOptions:mock.options}));
vi.mock('../budget-runtime.ts',()=>({budgetEnabled:()=>mock.enabled,clubBudgetClient:mock.client}));
vi.mock('../budget-storage.ts',()=>({resolveClubBudgetIdentity:mock.identity,loadBudgetPrivacyPeople:vi.fn(),saveBudgetQuery:vi.fn()}));
const pool={}as Pool,deps={}as ProtocolAgentDependencies;
const query={userId:7,role:'Interiorista',channel:'club_lyn' as const,question:'¿Cómo se hace la revisión semanal?'};
beforeEach(()=>{vi.clearAllMocks();mock.enabled=false;mock.identity.mockResolvedValue('server-authenticated-uuid');});
afterEach(()=>vi.unstubAllEnvs());
it('preserva el motor de protocolos sin consultar identidades ni presupuestos',async()=>{
 await createBudgetIntegration(pool).ask(query,deps);
 expect(mock.protocol).toHaveBeenCalledWith(query,deps);expect(mock.budget).not.toHaveBeenCalled();expect(mock.identity).not.toHaveBeenCalled();
});
it('el selector apagado no toca M2M ni lista proyectos',async()=>{
 expect(await createBudgetIntegration(pool).projects(7)).toEqual({enabled:false,projects:[]});
 expect(mock.client).not.toHaveBeenCalled();expect(mock.identity).not.toHaveBeenCalled();expect(mock.options).not.toHaveBeenCalled();
});
it('resuelve la identidad en servidor y registra el canal de Club; no usa datos de identidad aportados en la pregunta',async()=>{
 mock.enabled=true;
 await createBudgetIntegration(pool).ask({...query,question:'¿Incluye mampara la obra?'},deps,'club:00000000-0000-4000-8000-000000000011');
 expect(mock.identity).toHaveBeenCalledWith(pool,7);
 expect(mock.budget).toHaveBeenCalledWith(expect.objectContaining({clubUserId:'server-authenticated-uuid',channel:'club_lyn',selected:'club:00000000-0000-4000-8000-000000000011'}),expect.objectContaining({phase2:true}));
 expect(mock.protocol).not.toHaveBeenCalled();
});
