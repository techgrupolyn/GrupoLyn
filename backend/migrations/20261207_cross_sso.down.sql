BEGIN;
DO $$BEGIN IF EXISTS(SELECT 1 FROM cross_sso.codes) OR EXISTS(SELECT 1 FROM cross_sso.audit) THEN RAISE EXCEPTION 'Conserva el acceso y la auditoría: desactiva CROSS_SSO_ENABLED.';END IF;END$$;
DROP SCHEMA cross_sso CASCADE;
-- Preserve a cluster-wide role that still serves another DB or login.
DO $$DECLARE r oid;BEGIN SELECT oid INTO r FROM pg_roles WHERE rolname='agent_cross_sso_worker';
 IF r IS NOT NULL AND NOT EXISTS(SELECT 1 FROM pg_shdepend WHERE refclassid='pg_authid'::regclass AND refobjid=r) THEN DROP ROLE agent_cross_sso_worker;END IF;
END$$;
COMMIT;
