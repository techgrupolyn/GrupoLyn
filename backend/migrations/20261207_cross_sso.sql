-- Private, persistent opaque grants. No personal name, email, role or session is stored.
create schema if not exists cross_sso;
revoke all on schema cross_sso from public;
create table if not exists cross_sso.control(system text not null,environment text not null,enabled boolean not null default false,primary key(system,environment));
create table if not exists cross_sso.codes(
 code_sha256 text primary key check(length(code_sha256)=64),user_id uuid not null,
 issuer text not null,audience text not null,environment text not null,destination_path text not null,
 created_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null default clock_timestamp()+interval '60 seconds',used_at timestamptz
);
create index if not exists cross_sso_codes_expiry on cross_sso.codes(expires_at);
create table if not exists cross_sso.audit(
 id bigserial primary key,created_at timestamptz not null default clock_timestamp(),
 action text not null,success boolean not null,user_id uuid,reason text,
 issuer text not null,audience text not null,environment text not null,ip text not null
);
create table if not exists cross_sso.rate_events(key text not null,created_at timestamptz not null default clock_timestamp());
create index if not exists cross_sso_rate_window on cross_sso.rate_events(key,created_at);
revoke all on all tables in schema cross_sso from public;
revoke all on all sequences in schema cross_sso from public;
alter table cross_sso.control enable row level security;
alter table cross_sso.codes enable row level security;
alter table cross_sso.audit enable row level security;
alter table cross_sso.rate_events enable row level security;

-- Enroll the existing backend DB login in this role at deployment. The OS
-- service user is not assumed to be the PostgreSQL login or the schema owner.
DO $$BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='agent_cross_sso_worker') THEN CREATE ROLE agent_cross_sso_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;END IF;END$$;
GRANT USAGE ON SCHEMA cross_sso TO agent_cross_sso_worker;
GRANT SELECT ON cross_sso.control TO agent_cross_sso_worker;
GRANT SELECT,INSERT,UPDATE ON cross_sso.codes TO agent_cross_sso_worker;
GRANT INSERT ON cross_sso.audit TO agent_cross_sso_worker;
GRANT USAGE,SELECT ON SEQUENCE cross_sso.audit_id_seq TO agent_cross_sso_worker;
GRANT SELECT,INSERT,DELETE ON cross_sso.rate_events TO agent_cross_sso_worker;
CREATE POLICY agent_cross_sso_control ON cross_sso.control FOR SELECT TO agent_cross_sso_worker USING(system='superagente');
CREATE POLICY agent_cross_sso_codes ON cross_sso.codes FOR ALL TO agent_cross_sso_worker USING(issuer='superagente' AND audience='clublyn') WITH CHECK(issuer='superagente' AND audience='clublyn');
CREATE POLICY agent_cross_sso_audit ON cross_sso.audit FOR INSERT TO agent_cross_sso_worker WITH CHECK(issuer='superagente' AND audience='clublyn');
CREATE POLICY agent_cross_sso_rates ON cross_sso.rate_events FOR ALL TO agent_cross_sso_worker USING(key LIKE 'superagente:%') WITH CHECK(key LIKE 'superagente:%');
