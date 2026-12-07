import type { Pool } from 'pg';
import type { ProtocolQuery, ProtocolAgentDependencies } from './protocol-agent.ts';
import { askProtocolAgent } from './protocol-agent.ts';
import { askBudgetAgent, budgetIntent, listBudgetOptions, BUDGET_MODEL_SCHEMA } from './budget-agent.ts';
import { budgetEnabled, clubBudgetClient } from './budget-runtime.ts';
import { resolveClubBudgetIdentity, loadBudgetPrivacyPeople, saveBudgetQuery } from './budget-storage.ts';
import { callProtocolGemini,countBudgetTokens } from './protocol-gemini.ts';

export function createBudgetIntegration(pool: Pool) {
  function dependencies(protocol: ProtocolAgentDependencies) {
    const maxTokens=Number(process.env.PROTOCOL_CLUB_BUDGET_MAX_TOKENS||20000);
    if(!Number.isSafeInteger(maxTokens)||maxTokens<1||maxTokens>200000)throw Error('budget-token-limit-invalid');
    return { ...protocol, phase2: budgetEnabled(), club: clubBudgetClient(),
      maxTokens,countTokens:countBudgetTokens,
      clubOrigin: process.env.CLUB_LYN_SSO_ORIGIN || 'https://club-lyn.grupolyn.com',
      privacyPeople: () => loadBudgetPrivacyPeople(pool),
      // The shared deadline covers transport, validation retry and model generation.
      generate: (system: string, user: string, signal: AbortSignal) => callProtocolGemini(system, user, { signal, responseSchema: BUDGET_MODEL_SCHEMA }),
      save: (log: Parameters<typeof saveBudgetQuery>[1]) => saveBudgetQuery(pool, log),
    };
  }
  return {
    async projects(sessionId: number) {
      if (!budgetEnabled()) return { enabled: false, projects: [] };
      const externalId = await resolveClubBudgetIdentity(pool, sessionId);
      const projects = await listBudgetOptions({ phase2: true, club: clubBudgetClient() }, externalId, AbortSignal.timeout(6500));
      return { enabled: true, projects };
    },
    async ask(query: ProtocolQuery, protocol: ProtocolAgentDependencies, selected?: string) {
      // Selecting a project explicitly requests the budget path; ordinary protocol
      // questions continue through the existing engine and its permissions.
      if (!selected && !budgetIntent(query.question)) return askProtocolAgent(query, protocol);
      return askBudgetAgent({ ...query, clubUserId: await resolveClubBudgetIdentity(pool, query.userId), selected }, dependencies(protocol));
    },
  };
}
