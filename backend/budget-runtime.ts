import {ClubBudgetClient} from './club-budget-client.ts';
let cached:{origin:string;token:string;environment:string;client:ClubBudgetClient}|undefined;
export const phase2Enabled=()=>process.env.PROTOCOL_CLUB_BUDGET_ENABLED==='true';
export const budgetEnabled=()=>phase2Enabled();
export function clubBudgetClient():ClubBudgetClient|null{
 if(!phase2Enabled())return null;
 const origin=process.env.CLUB_BUDGET_API_ORIGIN||'',token=process.env.CLUB_BUDGET_API_TOKEN||'',environment=process.env.CLUB_BUDGET_API_ENV||'';
 if(environment!=='qa'&&environment!=='production')throw Error('budget-api-environment');
 if(!cached||cached.origin!==origin||cached.token!==token||cached.environment!==environment)cached={origin,token,environment,client:new ClubBudgetClient({origin,token,environment})};
 return cached.client;
}
