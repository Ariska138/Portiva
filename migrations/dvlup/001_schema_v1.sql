-- Skema v1 Codeverse (usulan). Target: PostgreSQL 16. Dijalankan oleh role owner.
-- Gateway (role <schema>_user) tidak punya hak DDL, jadi migrasi ini dijalankan dari VPS.
-- Prefix tabel: app_ (sesuai APP_TABLE_PREFIX). Lihat docs/DATABASE-SCHEMA.md.
--
-- Urutan: 001 (file ini) -> seed konten -> 002 (pindahkan progres lama).

BEGIN;

-- ---------------------------------------------------------------------------
-- Fungsi umum: perbarui updated_at setiap ada perubahan baris.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Pengguna. Tabel sudah ada (dibuat migrasi lama), jadi hanya diubah.
-- ---------------------------------------------------------------------------
-- Email harus unik tanpa memandang huruf besar-kecil. Berhenti jika ada yang bentrok.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_users GROUP BY lower(email) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Ada email ganda yang hanya beda huruf besar-kecil. Selesaikan dulu sebelum migrasi.';
  END IF;
END
$$;

UPDATE app_users SET email = lower(email) WHERE email <> lower(email);

ALTER TABLE app_users
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'student',
  ADD COLUMN IF NOT EXISTS xp_legacy integer NOT NULL DEFAULT 0;

-- XP lama disalin ke xp_legacy agar total XP pengguna tidak hilang. Kolom xp lama dihapus di 002.
UPDATE app_users SET xp_legacy = xp WHERE xp_legacy = 0 AND xp > 0;

ALTER TABLE app_users
  ADD CONSTRAINT app_users_email_lower_check CHECK (email = lower(email)),
  ADD CONSTRAINT app_users_email_length_check CHECK (char_length(email) BETWEEN 3 AND 254),
  ADD CONSTRAINT app_users_role_check CHECK (role IN ('student', 'admin')),
  ADD CONSTRAINT app_users_xp_legacy_check CHECK (xp_legacy >= 0),
  ADD CONSTRAINT app_users_name_check CHECK (name IS NULL OR char_length(name) <= 100);

DROP TRIGGER IF EXISTS app_users_set_updated_at ON app_users;
CREATE TRIGGER app_users_set_updated_at BEFORE UPDATE ON app_users
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

-- ---------------------------------------------------------------------------
-- Sesi. Struktur sudah sesuai; hanya ditambah indeks dan batas waktu.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS app_sessions_expires_at_idx ON app_sessions (expires_at);
ALTER TABLE app_sessions
  ADD CONSTRAINT app_sessions_expiry_check CHECK (expires_at > created_at);

-- ---------------------------------------------------------------------------
-- Format kursus: daftar lookup. runnable = latihan bisa dinilai otomatis di browser.
-- ---------------------------------------------------------------------------
CREATE TABLE app_course_formats (
  code      text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9-]{0,30}$'),
  label     text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  runnable  boolean NOT NULL DEFAULT false,
  position  integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 1000)
);

INSERT INTO app_course_formats (code, label, runnable, position) VALUES
  ('javascript', 'JavaScript',      true,  1),
  ('sql',        'SQL',             true,  2),
  ('typescript', 'TypeScript',      false, 3),
  ('php',        'PHP',             false, 4),
  ('bash',       'Terminal (Bash)', true,  5);

-- ---------------------------------------------------------------------------
-- Kursus. JavaScript dan SQL juga kursus biasa (baris di tabel ini), supaya tidak ada dua konsep.
-- Kursus berada di /courses/:slug, jadi satu-satunya slug yang bentrok adalah 'new' (halaman buat).
-- Daftar ini harus sama dengan RESERVED_COURSE_SLUGS di kode.
-- ---------------------------------------------------------------------------
CREATE TABLE app_courses (
  slug         text PRIMARY KEY
               CHECK (slug ~ '^[a-z][a-z0-9-]{1,40}$' AND slug <> 'new'),
  format       text NOT NULL REFERENCES app_course_formats (code),
  title        text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  description  text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  published    boolean NOT NULL DEFAULT false,
  position     integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  created_by   uuid REFERENCES app_users (id) ON DELETE SET NULL,
  updated_by   uuid REFERENCES app_users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX app_courses_listing_idx ON app_courses (position, slug) WHERE published;

CREATE TRIGGER app_courses_set_updated_at BEFORE UPDATE ON app_courses
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

-- Kursus JavaScript dibuat di sini agar seed materi dan latihan lama bisa langsung mengacu padanya.
INSERT INTO app_courses (slug, format, title, description, published, position)
VALUES ('javascript', 'javascript', 'JavaScript', 'Belajar dasar JavaScript', true, 0);

-- ---------------------------------------------------------------------------
-- Materi (lesson). Ini bagian "materi dinamis": satu baris per materi per kursus.
-- body_mdx adalah satu-satunya isi materi. MDX mencakup Markdown dan HTML. HTML hasil kompilasi
-- tidak disimpan; server mengompilasinya saat dibaca (lihat docs/DATABASE-SCHEMA.md).
-- ---------------------------------------------------------------------------
CREATE TABLE app_lessons (
  course_slug  text NOT NULL REFERENCES app_courses (slug) ON DELETE CASCADE,
  id           integer NOT NULL CHECK (id BETWEEN 1 AND 999999),
  title        text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  icon         text NOT NULL DEFAULT 'ti-book' CHECK (icon ~ '^ti-[a-z0-9-]{1,60}$'),
  description  text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  code         text NOT NULL DEFAULT '' CHECK (char_length(code) <= 10000),
  body_mdx     text NOT NULL DEFAULT '' CHECK (char_length(body_mdx) <= 100000),
  position     integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  published    boolean NOT NULL DEFAULT true,
  updated_by   uuid REFERENCES app_users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_slug, id),
  CONSTRAINT app_lessons_position_key UNIQUE (course_slug, position) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX app_lessons_published_idx ON app_lessons (course_slug, position) WHERE published;

CREATE TRIGGER app_lessons_set_updated_at BEFORE UPDATE ON app_lessons
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

-- ---------------------------------------------------------------------------
-- Registri fungsi test. Test tetap ditulis di kode; tabel ini dibuat dari kode saat seed.
-- Dipakai database untuk menolak penerbitan latihan yang belum punya test.
-- ---------------------------------------------------------------------------
CREATE TABLE app_exercise_tests (
  course_slug  text NOT NULL REFERENCES app_courses (slug) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('challenge', 'exam_question')),
  item_id      text NOT NULL CHECK (char_length(item_id) BETWEEN 1 AND 60),
  PRIMARY KEY (course_slug, kind, item_id)
);

-- ---------------------------------------------------------------------------
-- Latihan (challenge). Boleh draf tanpa test; diterbitkan hanya jika test ada.
-- ---------------------------------------------------------------------------
CREATE TABLE app_challenges (
  course_slug  text NOT NULL REFERENCES app_courses (slug) ON DELETE CASCADE,
  id           text NOT NULL CHECK (id ~ '^[a-z][a-z0-9_-]{0,30}$'),
  title        text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  difficulty   text NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  xp           integer NOT NULL CHECK (xp BETWEEN 0 AND 1000),
  description  text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  example      text NOT NULL DEFAULT '' CHECK (char_length(example) <= 500),
  starter      text NOT NULL DEFAULT '' CHECK (char_length(starter) <= 5000),
  hint         text NOT NULL DEFAULT '' CHECK (char_length(hint) <= 500),
  position     integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  published    boolean NOT NULL DEFAULT false,
  updated_by   uuid REFERENCES app_users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_slug, id)
);

CREATE INDEX app_challenges_published_idx ON app_challenges (course_slug, position) WHERE published;

CREATE TRIGGER app_challenges_set_updated_at BEFORE UPDATE ON app_challenges
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

CREATE OR REPLACE FUNCTION app_challenge_requires_test() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.published AND NOT EXISTS (
    SELECT 1 FROM app_exercise_tests t
    WHERE t.course_slug = NEW.course_slug AND t.kind = 'challenge' AND t.item_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'latihan "%" belum punya fungsi test di kode, simpan sebagai draf', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER app_challenges_requires_test BEFORE INSERT OR UPDATE OF published, id ON app_challenges
  FOR EACH ROW EXECUTE FUNCTION app_challenge_requires_test();

-- ---------------------------------------------------------------------------
-- Ujian: konfigurasi (satu per kursus) dan soal. Soal wajib punya test.
-- ---------------------------------------------------------------------------
CREATE TABLE app_exams (
  course_slug       text PRIMARY KEY REFERENCES app_courses (slug) ON DELETE CASCADE,
  title             text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  start_hour        smallint NOT NULL CHECK (start_hour BETWEEN 0 AND 23),
  start_minute      smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 59),
  duration_minutes  integer NOT NULL CHECK (duration_minutes BETWEEN 1 AND 240),
  updated_by        uuid REFERENCES app_users (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER app_exams_set_updated_at BEFORE UPDATE ON app_exams
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

CREATE TABLE app_exam_questions (
  course_slug  text NOT NULL REFERENCES app_exams (course_slug) ON DELETE CASCADE,
  id           text NOT NULL CHECK (id ~ '^[a-z][a-z0-9_-]{0,30}$'),
  title        text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  description  text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 1000),
  starter      text NOT NULL DEFAULT '' CHECK (char_length(starter) <= 5000),
  example      text NOT NULL DEFAULT '' CHECK (char_length(example) <= 500),
  hint         text NOT NULL DEFAULT '' CHECK (char_length(hint) <= 500),
  xp           integer NOT NULL CHECK (xp BETWEEN 0 AND 1000),
  position     integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  updated_by   uuid REFERENCES app_users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_slug, id)
);

CREATE TRIGGER app_exam_questions_set_updated_at BEFORE UPDATE ON app_exam_questions
  FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();

CREATE OR REPLACE FUNCTION app_exam_question_requires_test() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app_exercise_tests t
    WHERE t.course_slug = NEW.course_slug AND t.kind = 'exam_question' AND t.item_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'soal ujian "%" belum punya fungsi test di kode', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER app_exam_questions_requires_test BEFORE INSERT OR UPDATE OF id ON app_exam_questions
  FOR EACH ROW EXECUTE FUNCTION app_exam_question_requires_test();

-- ---------------------------------------------------------------------------
-- Progres siswa. Satu tabel per jenis item, supaya foreign key tetap berlaku.
-- ---------------------------------------------------------------------------
CREATE TABLE app_lesson_progress (
  user_id       uuid NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
  course_slug   text NOT NULL,
  lesson_id     integer NOT NULL,
  completed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, course_slug, lesson_id),
  FOREIGN KEY (course_slug, lesson_id) REFERENCES app_lessons (course_slug, id) ON DELETE CASCADE
);

CREATE INDEX app_lesson_progress_course_idx ON app_lesson_progress (course_slug, lesson_id);

CREATE TABLE app_challenge_progress (
  user_id       uuid NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
  course_slug   text NOT NULL,
  challenge_id  text NOT NULL,
  xp_awarded    integer NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  completed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, course_slug, challenge_id),
  FOREIGN KEY (course_slug, challenge_id) REFERENCES app_challenges (course_slug, id) ON DELETE CASCADE
);

CREATE INDEX app_challenge_progress_course_idx ON app_challenge_progress (course_slug, challenge_id);

-- ---------------------------------------------------------------------------
-- Percobaan ujian. Satu percobaan terbuka per pengguna dan kursus.
-- ---------------------------------------------------------------------------
CREATE TABLE app_exam_attempts (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            uuid NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
  course_slug        text NOT NULL REFERENCES app_exams (course_slug) ON DELETE CASCADE,
  started_at         timestamptz NOT NULL DEFAULT now(),
  submitted_at       timestamptz,
  correct_count      integer CHECK (correct_count >= 0),
  total_questions    integer CHECK (total_questions >= 0),
  xp_awarded         integer NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  passed             boolean,
  CHECK (submitted_at IS NULL OR submitted_at >= started_at),
  CHECK (correct_count IS NULL OR total_questions IS NULL OR correct_count <= total_questions)
);

CREATE INDEX app_exam_attempts_user_idx ON app_exam_attempts (user_id, course_slug, started_at DESC);
CREATE UNIQUE INDEX app_exam_attempts_open_key ON app_exam_attempts (user_id, course_slug) WHERE submitted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Riwayat perubahan konten. Diisi oleh aplikasi dalam satu pernyataan SQL bersama perubahannya
-- (gateway hanya menjalankan satu statement per request).
-- course_slug tanpa foreign key, supaya riwayat tetap ada setelah kursus dihapus.
-- ---------------------------------------------------------------------------
CREATE TABLE app_content_audit (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id     uuid REFERENCES app_users (id) ON DELETE SET NULL,
  course_slug  text NOT NULL,
  entity       text NOT NULL CHECK (entity IN ('course', 'lesson', 'challenge', 'exam', 'exam_question')),
  entity_key   text NOT NULL,
  action       text NOT NULL CHECK (action IN ('create', 'update')),
  before_data  jsonb,
  after_data   jsonb,
  changed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX app_content_audit_course_idx ON app_content_audit (course_slug, changed_at DESC);

-- ---------------------------------------------------------------------------
-- Pencatat versi migrasi.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_schema_migrations (
  version     text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app_schema_migrations (version) VALUES ('001_schema_v1');

COMMIT;
