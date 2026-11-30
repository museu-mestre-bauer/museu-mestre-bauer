CREATE TABLE inventory (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
INSERT INTO inventory VALUES (1, 0);

CREATE TABLE catalog (
  id TEXT PRIMARY KEY NOT NULL,
  identification TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT,
  location TEXT,
  status TEXT,
  conservation TEXT,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX catalog_title ON catalog(title COLLATE NOCASE);
CREATE INDEX catalog_category ON catalog(category);
CREATE INDEX catalog_location ON catalog(location);
CREATE INDEX catalog_status ON catalog(status);
CREATE INDEX catalog_conservation ON catalog(conservation);
CREATE INDEX catalog_created ON catalog(created_at, id);

CREATE TABLE history (
  sequence INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES catalog(id),
  at TEXT NOT NULL,
  summary TEXT NOT NULL
);
CREATE INDEX history_item ON history(item_id, sequence);

CREATE TABLE media (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('photo','attachment')),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  parts INTEGER NOT NULL CHECK (parts BETWEEN 1 AND 25),
  created_at TEXT NOT NULL,
  linked INTEGER NOT NULL DEFAULT 0 CHECK (linked IN (0,1)),
  UNIQUE (id, item_id)
);
CREATE INDEX media_item ON media(item_id, linked);
CREATE TABLE media_parts (
  media_id TEXT NOT NULL REFERENCES media(id),
  part INTEGER NOT NULL CHECK (part BETWEEN 0 AND 24),
  PRIMARY KEY(media_id, part)
);
CREATE TABLE r2_usage (
  month TEXT PRIMARY KEY,
  reads INTEGER NOT NULL DEFAULT 0,
  writes INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE storage_budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  reserved INTEGER NOT NULL
);
INSERT INTO storage_budget VALUES (1, 0);

-- Exclusivamente uma futura projeção pública, preenchida por aprovação explícita.
CREATE TABLE publication (
  item_id TEXT PRIMARY KEY REFERENCES catalog(id),
  slug TEXT NOT NULL UNIQUE,
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  public_json TEXT NOT NULL CHECK (json_valid(public_json))
);
CREATE TABLE publication_media (
  item_id TEXT NOT NULL REFERENCES publication(item_id),
  media_id TEXT NOT NULL,
  FOREIGN KEY(media_id, item_id) REFERENCES media(id, item_id),
  PRIMARY KEY(item_id, media_id)
);
