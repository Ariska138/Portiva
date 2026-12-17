-- Migrasi 008: jadwal assessment, akses percobaan, dan percobaan siswa.
-- Aditif: menambah kolom jadwal di app_assessments serta dua tabel baru.
--
-- schedule_mode:
--   anytime : bebas kapan saja (opens_at dan closes_at kosong).
--   window  : dibuka pada opens_at dan ditutup pada closes_at. "Hari yang sama" dimodelkan sebagai window
--             dengan closes_at pukul 23:59 WIB pada hari itu.
-- app_assessment_access: jumlah percobaan yang boleh dimulai siswa. Default 1. Admin "buka kembali" menaikkan nilainya.
-- app_assessment_attempts: setiap percobaan dicatat terpisah. Satu percobaan terbuka per siswa dan kursus.

BEGIN;

ALTER TABLE app_assessments
  ADD COLUMN schedule_mode text NOT NULL DEFAULT 'anytime' CHECK (schedule_mode IN ('anytime', 'window')),
  ADD COLUMN opens_at      timestamptz,
  ADD COLUMN closes_at     timestamptz,
  ADD CONSTRAINT app_assessments_schedule_check CHECK (
    (schedule_mode = 'anytime' AND opens_at IS NULL AND closes_at IS NULL)
    OR
    (schedule_mode = 'window' AND opens_at IS NOT NULL AND closes_at IS NOT NULL AND closes_at > opens_at)
  );

CREATE TABLE app_assessment_access (
  user_id          uuid NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
  course_slug      text NOT NULL REFERENCES app_assessments (course_slug) ON DELETE CASCADE,
  allowed_attempts integer NOT NULL DEFAULT 1 CHECK (allowed_attempts BETWEEN 1 AND 100),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, course_slug)
);

CREATE TRIGGER app_assessment_access_set_updated_at BEFORE UPDATE ON app_assessment_access
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

CREATE TABLE app_assessment_attempts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
  course_slug  text NOT NULL REFERENCES app_assessments (course_slug) ON DELETE CASCADE,
  started_at   timestamptz NOT NULL DEFAULT now(),
  deadline_at  timestamptz NOT NULL,
  submitted_at timestamptz,
  status       text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'expired')),
  answers      jsonb NOT NULL DEFAULT '{}'::jsonb,
  score        integer CHECK (score >= 0),
  max_score    integer CHECK (max_score >= 0),
  CHECK (deadline_at > started_at),
  CHECK (
    (status = 'in_progress' AND submitted_at IS NULL)
    OR
    (status <> 'in_progress' AND submitted_at IS NOT NULL AND submitted_at >= started_at)
  ),
  CHECK (score IS NULL OR max_score IS NULL OR score <= max_score)
);

CREATE INDEX app_assessment_attempts_course_idx ON app_assessment_attempts (course_slug, started_at DESC);
CREATE INDEX app_assessment_attempts_user_idx ON app_assessment_attempts (user_id, course_slug, started_at DESC);
CREATE UNIQUE INDEX app_assessment_attempts_open_key ON app_assessment_attempts (user_id, course_slug)
  WHERE status = 'in_progress';

INSERT INTO app_schema_migrations (version) VALUES ('008_assessment_schedule_attempts');

COMMIT;
