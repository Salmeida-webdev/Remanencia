PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  segment TEXT NOT NULL,
  address TEXT NOT NULL,
  district TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  image_index INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS technicians (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  initials TEXT NOT NULL,
  region TEXT NOT NULL,
  role TEXT NOT NULL,
  color TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS supervisors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  initials TEXT NOT NULL,
  region TEXT NOT NULL,
  role TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS visits (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id),
  technician_id TEXT NOT NULL REFERENCES technicians(id),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  scheduled_date TEXT NOT NULL,
  scheduled_time TEXT NOT NULL,
  due_time TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('urgente', 'alta', 'normal', 'baixa')),
  status TEXT NOT NULL CHECK (status IN ('pendente', 'em_andamento', 'concluida', 'com_pendencia')),
  review_status TEXT NOT NULL DEFAULT 'nao_enviado',
  instructions TEXT NOT NULL,
  observations TEXT NOT NULL DEFAULT '',
  image_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS checklist_items (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  required INTEGER NOT NULL DEFAULT 1 CHECK (required IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  answer TEXT CHECK (answer IS NULL OR answer IN ('conforme', 'ajuste', 'nao_se_aplica')),
  note TEXT NOT NULL DEFAULT '',
  UNIQUE (visit_id, position)
);

CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind = 'sprite'),
  image_index INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visits_schedule ON visits(scheduled_date, scheduled_time);
CREATE INDEX IF NOT EXISTS idx_visits_technician ON visits(technician_id, status);
CREATE INDEX IF NOT EXISTS idx_checklist_visit ON checklist_items(visit_id, position);
CREATE INDEX IF NOT EXISTS idx_evidence_visit ON evidence(visit_id);
