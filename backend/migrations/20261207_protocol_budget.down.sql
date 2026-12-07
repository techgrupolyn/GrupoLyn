BEGIN;
-- Disable PROTOCOL_CLUB_BUDGET_ENABLED and drain requests before reverting.
DO $$BEGIN IF EXISTS(SELECT 1 FROM agente_protocolos_consultas WHERE tipo_consulta='presupuesto') THEN RAISE EXCEPTION 'Conserva la auditoría: revierte con PROTOCOL_CLUB_BUDGET_ENABLED=false.';END IF;END$$;
DROP INDEX IF EXISTS idx_protocol_budget_type_date;
ALTER TABLE agente_protocolos_consultas DROP COLUMN IF EXISTS lineas_citadas,
  DROP COLUMN IF EXISTS resultado_presupuesto,DROP COLUMN IF EXISTS presupuesto_version_id,
  DROP COLUMN IF EXISTS proyecto_id,DROP COLUMN IF EXISTS fuente_presupuesto,DROP COLUMN IF EXISTS tipo_consulta;
COMMIT;
