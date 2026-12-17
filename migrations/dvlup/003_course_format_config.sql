-- Migrasi 003: konfigurasi khusus format kursus, dan jenis penilaian per latihan dan soal ujian.
-- Aditif: tidak menghapus atau mengubah data yang sudah ada. Aman dijalankan setelah 001 (urutannya
-- tidak bergantung pada 002).
--
-- Daftar jenis penilaian (check_kind) harus sama dengan src/server/course-formats.ts. Pemeriksaan
-- kecocokan jenis dengan format kursus dilakukan di aplikasi, karena format-nya ada di kode.

BEGIN;

-- Konfigurasi khusus format (mis. skema untuk ERD, filesystem awal untuk terminal). Hanya objek JSON.
ALTER TABLE app_courses
  ADD COLUMN config jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(config) = 'object' AND octet_length(config::text) <= 50000);

-- Jenis dan data penilaian. Baris JavaScript yang sudah ada tetap memakai fungsi test di kode (code_fn).
ALTER TABLE app_challenges
  ADD COLUMN check_kind text NOT NULL DEFAULT 'code_fn'
    CHECK (check_kind IN ('code_fn', 'stdout_equals', 'sql_result_equals', 'bash_validate', 'php_scoring')),
  ADD COLUMN check_spec jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(check_spec) = 'object' AND octet_length(check_spec::text) <= 20000);

ALTER TABLE app_exam_questions
  ADD COLUMN check_kind text NOT NULL DEFAULT 'code_fn'
    CHECK (check_kind IN ('code_fn', 'stdout_equals', 'sql_result_equals', 'bash_validate', 'php_scoring')),
  ADD COLUMN check_spec jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(check_spec) = 'object' AND octet_length(check_spec::text) <= 20000);

-- Aturan penerbitan diperluas: code_fn wajib ada fungsi test di kode (registri);
-- jenis lain wajib punya check_spec yang tidak kosong.
CREATE OR REPLACE FUNCTION app_challenge_requires_test() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.published AND (
    (NEW.check_kind = 'code_fn' AND NOT EXISTS (
      SELECT 1 FROM app_exercise_tests t
      WHERE t.course_slug = NEW.course_slug AND t.kind = 'challenge' AND t.item_id = NEW.id))
    OR (NEW.check_kind <> 'code_fn' AND NEW.check_spec = '{}'::jsonb)
  ) THEN
    RAISE EXCEPTION 'latihan "%" belum punya penilaian yang lengkap, simpan sebagai draf', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER app_challenges_requires_test ON app_challenges;
CREATE TRIGGER app_challenges_requires_test BEFORE INSERT OR UPDATE OF published, id, check_kind, check_spec ON app_challenges
  FOR EACH ROW EXECUTE FUNCTION app_challenge_requires_test();

CREATE OR REPLACE FUNCTION app_exam_question_requires_test() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.check_kind = 'code_fn' AND NOT EXISTS (
        SELECT 1 FROM app_exercise_tests t
        WHERE t.course_slug = NEW.course_slug AND t.kind = 'exam_question' AND t.item_id = NEW.id))
     OR (NEW.check_kind <> 'code_fn' AND NEW.check_spec = '{}'::jsonb) THEN
    RAISE EXCEPTION 'soal ujian "%" belum punya penilaian yang lengkap', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER app_exam_questions_requires_test ON app_exam_questions;
CREATE TRIGGER app_exam_questions_requires_test BEFORE INSERT OR UPDATE OF id, check_kind, check_spec ON app_exam_questions
  FOR EACH ROW EXECUTE FUNCTION app_exam_question_requires_test();

INSERT INTO app_schema_migrations (version) VALUES ('003_course_format_config');

COMMIT;
