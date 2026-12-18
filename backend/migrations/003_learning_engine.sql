-- Personal Reading Trainer & Central Learning Engine (SQLite + PostgreSQL compatible)

CREATE TABLE IF NOT EXISTS learner_trainer_profiles (
  learner_id TEXT PRIMARY KEY,
  goal TEXT NOT NULL,                 -- exam | foundations | clinical | general
  knowledge_level TEXT NOT NULL,      -- beginner | intermediate | advanced | revision
  reading_stamina_min INTEGER NOT NULL DEFAULT 15,
  study_frequency_days INTEGER NOT NULL DEFAULT 5,
  main_difficulty TEXT NOT NULL,      -- forgetting | concentration | understanding | application | mcqs
  preferred_duration_min INTEGER NOT NULL DEFAULT 15,
  active_lesson_id TEXT,
  active_pathway_json TEXT NOT NULL DEFAULT '[]',
  calibration_version INTEGER NOT NULL DEFAULT 1,
  calibrated_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lesson_progress (
  learner_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,            -- canonical cat_XX_uYY_pZZ
  category_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_started', -- not_started | reading | completed
  scroll_pct REAL NOT NULL DEFAULT 0,
  paragraph_idx INTEGER NOT NULL DEFAULT 0,
  reading_seconds INTEGER NOT NULL DEFAULT 0,
  sessions_count INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  last_read_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (learner_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_lesson_progress_learner_status
  ON lesson_progress (learner_id, status);

CREATE TABLE IF NOT EXISTS reading_notes (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- bookmark | highlight | note
  paragraph_idx INTEGER NOT NULL DEFAULT 0,
  quote_text TEXT,
  note_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reading_notes_learner_lesson
  ON reading_notes (learner_id, lesson_id);

CREATE TABLE IF NOT EXISTS concept_mastery (
  learner_id TEXT NOT NULL,
  concept_id TEXT NOT NULL,           -- canonical lesson_id or concept_id
  lesson_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'not_started', -- not_started | learning | needs_revision | understood | mastered
  total_attempts INTEGER NOT NULL DEFAULT 0,
  correct_attempts INTEGER NOT NULL DEFAULT 0,
  recall_attempts INTEGER NOT NULL DEFAULT 0,
  recall_correct INTEGER NOT NULL DEFAULT 0,
  application_attempts INTEGER NOT NULL DEFAULT 0,
  application_correct INTEGER NOT NULL DEFAULT 0,
  distinct_days_practiced INTEGER NOT NULL DEFAULT 0,
  last_practice_day TEXT,
  last_evaluated_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (learner_id, concept_id)
);

CREATE INDEX IF NOT EXISTS idx_concept_mastery_learner_state
  ON concept_mastery (learner_id, state);

CREATE TABLE IF NOT EXISTS revision_queue (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL,
  item_id TEXT NOT NULL,              -- concept_id or mcq_id
  lesson_id TEXT NOT NULL,
  source_type TEXT NOT NULL,          -- concept | mcq | comprehension | application
  due_at TEXT NOT NULL,
  interval_days INTEGER NOT NULL DEFAULT 1,
  ease_factor REAL NOT NULL DEFAULT 2.5,
  repetitions INTEGER NOT NULL DEFAULT 0,
  last_outcome TEXT,                  -- correct | incorrect | partial
  priority INTEGER NOT NULL DEFAULT 50,
  updated_at TEXT NOT NULL,
  UNIQUE (learner_id, item_id, source_type)
);

CREATE INDEX IF NOT EXISTS idx_revision_queue_learner_due
  ON revision_queue (learner_id, due_at);

CREATE TABLE IF NOT EXISTS arena_results (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL,
  mode TEXT NOT NULL,                 -- memory | lexicon | reasoning | application | exam | multiplayer_1v1
  lesson_ids_json TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  total_questions INTEGER NOT NULL DEFAULT 0,
  correct_answers INTEGER NOT NULL DEFAULT 0,
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  is_competitive INTEGER NOT NULL DEFAULT 0, -- 1 = isolated competitive score (never alters mastery)
  played_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_arena_results_learner_mode
  ON arena_results (learner_id, mode, played_at);
