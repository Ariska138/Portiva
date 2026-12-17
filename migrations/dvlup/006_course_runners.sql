-- Migrasi 006: runner per item (D8). Setiap materi, latihan, dan soal ujian memilih panel (runner):
--   js        : sandbox JavaScript (penilaian code_fn atau stdout_equals)
--   sql       : sandbox SQL (penilaian sql_predicate)
--   terminal  : simulasi terminal (penilaian bash_predicate)
--   api       : uji respons Hono (penilaian http_predicate)
--   none      : materi teks saja (hanya untuk materi)
-- Kursus menyimpan daftar runner yang boleh dipakai di dalamnya (app_courses.runners). Default-nya diisi
-- dari format kursus. Aditif: data yang ada diberi runner sesuai formatnya, tidak ada yang dihapus.
--
-- Pemetaan runner ke penilaian dan ke format harus sama dengan src/server/course-formats.ts.

BEGIN;

-- Pemetaan format ke runner default (dipakai untuk backfill dan default kursus baru).
CREATE OR REPLACE FUNCTION app_format_runners(format text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE format
    WHEN 'javascript' THEN ARRAY['js']
    WHEN 'sql' THEN ARRAY['sql']
    WHEN 'bash' THEN ARRAY['terminal']
    WHEN 'backend' THEN ARRAY['api']
    ELSE ARRAY[]::text[]
  END
$$;

-- Penilaian yang sesuai untuk setiap runner.
CREATE OR REPLACE FUNCTION app_runner_matches_check(runner text, check_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE runner
    WHEN 'js' THEN check_kind IN ('code_fn', 'stdout_equals')
    WHEN 'sql' THEN check_kind = 'sql_predicate'
    WHEN 'terminal' THEN check_kind = 'bash_predicate'
    WHEN 'api' THEN check_kind = 'http_predicate'
    ELSE false
  END
$$;

-- 1. Kursus: daftar runner yang diizinkan.
ALTER TABLE app_courses
  ADD COLUMN runners text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (runners <@ ARRAY['js', 'sql', 'terminal', 'api']::text[]);

UPDATE app_courses SET runners = app_format_runners(format);

-- Kursus baru yang belum mengisi runners mendapat default dari formatnya.
CREATE OR REPLACE FUNCTION app_course_default_runners() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.runners = '{}'::text[] THEN
    NEW.runners := app_format_runners(NEW.format);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER app_courses_default_runners BEFORE INSERT ON app_courses
  FOR EACH ROW EXECUTE FUNCTION app_course_default_runners();

-- Kursus tidak boleh mengurangi runner yang masih dipakai item-itemnya.
CREATE OR REPLACE FUNCTION app_course_runners_in_use() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_lessons WHERE course_slug = NEW.slug AND runner <> 'none' AND NOT (runner = ANY (NEW.runners)))
     OR EXISTS (SELECT 1 FROM app_challenges WHERE course_slug = NEW.slug AND NOT (runner = ANY (NEW.runners)))
     OR EXISTS (SELECT 1 FROM app_exam_questions WHERE course_slug = NEW.slug AND NOT (runner = ANY (NEW.runners))) THEN
    RAISE EXCEPTION 'runner kursus "%" tidak bisa dikurangi: masih dipakai materi, latihan, atau soal', NEW.slug
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER app_courses_runners_in_use BEFORE UPDATE OF runners ON app_courses
  FOR EACH ROW EXECUTE FUNCTION app_course_runners_in_use();

-- 2. Materi, latihan, dan soal: runner dan keterkaitannya dengan runner kursus.
ALTER TABLE app_lessons
  ADD COLUMN runner text NOT NULL DEFAULT 'none'
    CHECK (runner IN ('js', 'sql', 'terminal', 'api', 'none'));

UPDATE app_lessons l SET runner = (app_format_runners(c.format))[1]
  FROM app_courses c WHERE c.slug = l.course_slug AND cardinality(app_format_runners(c.format)) = 1;

ALTER TABLE app_challenges
  ADD COLUMN runner text;

UPDATE app_challenges ch SET runner = (app_format_runners(c.format))[1]
  FROM app_courses c WHERE c.slug = ch.course_slug AND cardinality(app_format_runners(c.format)) = 1;
-- Setelah backfill, semua latihan harus punya runner dari daftar (format tanpa runner ditolak di sini).
ALTER TABLE app_challenges
  ALTER COLUMN runner SET NOT NULL,
  ADD CONSTRAINT app_challenges_runner_check CHECK (runner IN ('js', 'sql', 'terminal', 'api'));

ALTER TABLE app_exam_questions
  ADD COLUMN runner text;

UPDATE app_exam_questions q SET runner = (app_format_runners(c.format))[1]
  FROM app_courses c WHERE c.slug = q.course_slug AND cardinality(app_format_runners(c.format)) = 1;
ALTER TABLE app_exam_questions
  ALTER COLUMN runner SET NOT NULL,
  ADD CONSTRAINT app_exam_questions_runner_check CHECK (runner IN ('js', 'sql', 'terminal', 'api'));

-- Data lama harus sudah konsisten sebelum constraint dipasang. Jika ada yang tidak cocok, migrasi berhenti.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_challenges WHERE NOT app_runner_matches_check(runner, check_kind))
     OR EXISTS (SELECT 1 FROM app_exam_questions WHERE NOT app_runner_matches_check(runner, check_kind)) THEN
    RAISE EXCEPTION 'ada latihan atau soal yang jenis penilaiannya tidak cocok dengan runner hasil backfill';
  END IF;
END
$$;

ALTER TABLE app_challenges ADD CONSTRAINT app_challenges_runner_check_kind_check
  CHECK (app_runner_matches_check(runner, check_kind));
ALTER TABLE app_exam_questions ADD CONSTRAINT app_exam_questions_runner_check_kind_check
  CHECK (app_runner_matches_check(runner, check_kind));

-- Runner item harus termasuk daftar runner kursusnya (materi "none" selalu boleh).
CREATE OR REPLACE FUNCTION app_item_runner_allowed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.runner = 'none' THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_courses c WHERE c.slug = NEW.course_slug AND NEW.runner = ANY (c.runners)) THEN
    RAISE EXCEPTION 'runner "%" tidak diizinkan di kursus "%"', NEW.runner, NEW.course_slug
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER app_lessons_runner_allowed BEFORE INSERT OR UPDATE OF runner, course_slug ON app_lessons
  FOR EACH ROW EXECUTE FUNCTION app_item_runner_allowed();
CREATE TRIGGER app_challenges_runner_allowed BEFORE INSERT OR UPDATE OF runner, course_slug ON app_challenges
  FOR EACH ROW EXECUTE FUNCTION app_item_runner_allowed();
CREATE TRIGGER app_exam_questions_runner_allowed BEFORE INSERT OR UPDATE OF runner, course_slug ON app_exam_questions
  FOR EACH ROW EXECUTE FUNCTION app_item_runner_allowed();

INSERT INTO app_schema_migrations (version) VALUES ('006_course_runners');

COMMIT;
