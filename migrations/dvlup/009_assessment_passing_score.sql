-- Migrasi 009: batas lulus assessment, dalam nilai (poin), bukan persen. Kosong berarti belum diatur.
-- Aditif: hanya menambah kolom.

BEGIN;

ALTER TABLE app_assessments
  ADD COLUMN passing_score integer CHECK (passing_score >= 0);

INSERT INTO app_schema_migrations (version) VALUES ('009_assessment_passing_score');

COMMIT;
