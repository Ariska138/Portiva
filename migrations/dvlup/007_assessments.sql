-- Migrasi 007: jenis item "assessment" (tantangan PHP). Aditif: hanya menambah tabel baru.
--
-- Assessment berbeda dari uji kemampuan (app_exams): tidak memakai runner dan penilaian check_kind.
-- Isinya dua jenis soal:
--   mc   : pilihan ganda. Kunci jawaban (answer), penjelasan, dan pembahasan tiap pilihan.
--   essay: esai dengan rubrik (poin yang harus ada di jawaban) dan kunci jawaban acuan.
-- Penilaian dilakukan di server (src/utils/assessment-scoring.ts). Kunci dan rubrik tidak dikirim ke
-- browser sebelum siswa mengumpulkan jawaban.

BEGIN;

CREATE TABLE app_assessments (
  course_slug      text PRIMARY KEY REFERENCES app_courses (slug) ON DELETE CASCADE,
  title            text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  subtitle         text NOT NULL DEFAULT '' CHECK (char_length(subtitle) <= 200),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 1 AND 240),
  mc_points        integer NOT NULL CHECK (mc_points BETWEEN 0 AND 100),
  essay_points     integer NOT NULL CHECK (essay_points BETWEEN 0 AND 100),
  updated_by       uuid REFERENCES app_users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER app_assessments_set_updated_at BEFORE UPDATE ON app_assessments
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

CREATE TABLE app_assessment_questions (
  course_slug  text NOT NULL REFERENCES app_assessments (course_slug) ON DELETE CASCADE,
  id           integer NOT NULL CHECK (id BETWEEN 1 AND 100000),
  kind         text NOT NULL CHECK (kind IN ('mc', 'essay')),
  position     integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  level        text NOT NULL CHECK (level IN ('Mudah', 'Menengah', 'Menantang')),
  topic        text NOT NULL CHECK (char_length(btrim(topic)) BETWEEN 1 AND 60),
  title        text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
  question     text NOT NULL CHECK (char_length(btrim(question)) BETWEEN 1 AND 3000),
  code         text NOT NULL DEFAULT '' CHECK (char_length(code) <= 5000),
  options      text[] NOT NULL DEFAULT '{}'::text[],
  answer       integer CHECK (answer BETWEEN 0 AND 3),
  explanation  text NOT NULL DEFAULT '' CHECK (char_length(explanation) <= 2000),
  option_notes text[] NOT NULL DEFAULT '{}'::text[],
  rubric       text[] NOT NULL DEFAULT '{}'::text[],
  answer_key   text NOT NULL DEFAULT '' CHECK (char_length(answer_key) <= 5000),
  updated_by   uuid REFERENCES app_users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_slug, id),
  CHECK (
    (kind = 'mc'
      AND cardinality(options) BETWEEN 2 AND 4
      AND answer IS NOT NULL AND answer < cardinality(options)
      AND cardinality(option_notes) = cardinality(options)
      AND cardinality(rubric) = 0 AND answer_key = '')
    OR
    (kind = 'essay'
      AND cardinality(rubric) BETWEEN 1 AND 10
      AND answer_key <> ''
      AND answer IS NULL AND cardinality(options) = 0 AND cardinality(option_notes) = 0)
  )
);

CREATE INDEX app_assessment_questions_order_idx ON app_assessment_questions (course_slug, position, id);

CREATE TRIGGER app_assessment_questions_set_updated_at BEFORE UPDATE ON app_assessment_questions
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

INSERT INTO app_schema_migrations (version) VALUES ('007_assessments');

COMMIT;
