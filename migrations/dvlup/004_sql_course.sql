-- Migrasi 004: kursus SQL di database. Aditif: tidak menghapus atau mengubah data yang sudah ada.
-- Aman dijalankan setelah 003.
--
-- Isi:
--   1. Kolom setup (data awal sandbox, array SQL) untuk materi, latihan, dan soal ujian.
--   2. Kolom erd untuk diagram tabel di materi SQL.
--   3. Jenis penilaian baru "sql_predicate": spesifikasi deklaratif di check_spec (lihat
--      src/utils/sql-predicate.ts). Penilaiannya dievaluasi di browser, bukan di database.
--   4. Kursus 'sql' sebagai draf (published = false). Isi konten diisi lewat seed, lalu diterbitkan.
--
-- Daftar jenis penilaian (check_kind) harus sama dengan src/server/course-formats.ts.

BEGIN;

ALTER TABLE app_lessons
  ADD COLUMN setup jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(setup) = 'array' AND octet_length(setup::text) <= 50000),
  ADD COLUMN erd jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(erd) = 'array' AND octet_length(erd::text) <= 20000);

ALTER TABLE app_challenges
  ADD COLUMN setup jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(setup) = 'array' AND octet_length(setup::text) <= 50000);

ALTER TABLE app_exam_questions
  ADD COLUMN setup jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(setup) = 'array' AND octet_length(setup::text) <= 50000);

-- Tambah "sql_predicate" ke daftar jenis penilaian yang diizinkan. Jenis lama tetap diizinkan.
ALTER TABLE app_challenges DROP CONSTRAINT app_challenges_check_kind_check;
ALTER TABLE app_challenges ADD CONSTRAINT app_challenges_check_kind_check
  CHECK (check_kind IN ('code_fn', 'stdout_equals', 'sql_result_equals', 'sql_predicate', 'bash_validate', 'php_scoring'));

ALTER TABLE app_exam_questions DROP CONSTRAINT app_exam_questions_check_kind_check;
ALTER TABLE app_exam_questions ADD CONSTRAINT app_exam_questions_check_kind_check
  CHECK (check_kind IN ('code_fn', 'stdout_equals', 'sql_result_equals', 'sql_predicate', 'bash_validate', 'php_scoring'));

-- Kursus SQL: format 'sql' sudah ada di app_course_formats (001). Dibuat sebagai draf.
INSERT INTO app_courses (slug, format, title, description, published, position)
VALUES ('sql', 'sql', 'SQL', 'Belajar SQL dari dasar sampai JOIN dan subquery', false, 1)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO app_schema_migrations (version) VALUES ('004_sql_course');

COMMIT;
