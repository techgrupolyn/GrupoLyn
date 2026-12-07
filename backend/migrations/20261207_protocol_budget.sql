BEGIN;
ALTER TABLE agente_protocolos_consultas
  ADD COLUMN IF NOT EXISTS tipo_consulta text NOT NULL DEFAULT 'protocolo' CHECK(tipo_consulta IN ('protocolo','presupuesto')),
  ADD COLUMN IF NOT EXISTS fuente_presupuesto text CHECK(fuente_presupuesto='clublyn'),
  ADD COLUMN IF NOT EXISTS proyecto_id uuid,
  ADD COLUMN IF NOT EXISTS presupuesto_version_id text CHECK(presupuesto_version_id ~ '^[a-f0-9]{64}$'),
  ADD COLUMN IF NOT EXISTS resultado_presupuesto text,
  ADD COLUMN IF NOT EXISTS lineas_citadas jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS idx_protocol_budget_type_date ON agente_protocolos_consultas(tipo_consulta,creado_en DESC);
COMMIT;
