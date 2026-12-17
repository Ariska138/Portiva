-- Migrasi 005: kursus Backend dan Terminal di database. Aditif. Aman dijalankan setelah 004.
--
-- Isi:
--   1. Kolom guide (objek JSON) di app_lessons: panduan langkah terminal (intro, steps, summary,
--      expectedCommands, hints). Materi lain membiarkannya kosong.
--   2. Jenis penilaian baru: "http_predicate" (Backend, lewat shim Hono) dan "bash_predicate" (Terminal).
--   3. Format "backend" (runnable). Label format "bash" menjadi "Terminal" (keputusan D1: nama tetap bash).
--   4. Kursus draf "backend" dan "terminal". Isi konten diisi lewat seed, lalu diterbitkan.
--
-- Daftar jenis penilaian (check_kind) harus sama dengan src/server/course-formats.ts.

BEGIN;

ALTER TABLE app_lessons
  ADD COLUMN guide jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(guide) = 'object' AND octet_length(guide::text) <= 50000);

ALTER TABLE app_challenges DROP CONSTRAINT app_challenges_check_kind_check;
ALTER TABLE app_challenges ADD CONSTRAINT app_challenges_check_kind_check
  CHECK (check_kind IN ('code_fn', 'stdout_equals', 'sql_result_equals', 'sql_predicate',
                        'http_predicate', 'bash_predicate', 'bash_validate', 'php_scoring'));

ALTER TABLE app_exam_questions DROP CONSTRAINT app_exam_questions_check_kind_check;
ALTER TABLE app_exam_questions ADD CONSTRAINT app_exam_questions_check_kind_check
  CHECK (check_kind IN ('code_fn', 'stdout_equals', 'sql_result_equals', 'sql_predicate',
                        'http_predicate', 'bash_predicate', 'bash_validate', 'php_scoring'));

UPDATE app_course_formats SET label = 'Terminal' WHERE code = 'bash';
INSERT INTO app_course_formats (code, label, runnable, position) VALUES ('backend', 'Backend', true, 6)
ON CONFLICT (code) DO NOTHING;

INSERT INTO app_courses (slug, format, title, description, published, position) VALUES
  ('backend', 'backend', 'Backend', 'Belajar backend dengan Hono: route, request, dan response', false, 2),
  ('terminal', 'bash', 'Terminal', 'Belajar perintah terminal: membuat, membaca, dan mengelola file', false, 3)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO app_schema_migrations (version) VALUES ('005_backend_terminal_course');

COMMIT;
