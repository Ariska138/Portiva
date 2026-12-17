-- Migrasi 011: contoh kasus lain (clue) untuk soal esai assessment. Aditif: hanya menambah kolom.
-- Clue ditulis admin sebagai bantuan untuk siswa. Isinya contoh kasus yang berbeda, bukan kunci jawaban.
-- Kolom ini boleh dibaca siswa, jadi tidak pernah berisi kunci atau rubrik. Hanya soal esai yang boleh punya clue.

BEGIN;

ALTER TABLE app_assessment_questions
  ADD COLUMN clue text NOT NULL DEFAULT '' CHECK (char_length(clue) <= 3000),
  ADD CONSTRAINT app_assessment_questions_clue_essay_only CHECK (kind = 'essay' OR clue = '');

INSERT INTO app_schema_migrations (version) VALUES ('011_essay_clue');

COMMIT;
