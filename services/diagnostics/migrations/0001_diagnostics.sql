CREATE TABLE submissions (
  subject TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('report', 'feedback')),
  received_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (subject, id)
) STRICT;
CREATE INDEX submissions_by_subject_kind_date ON submissions(subject, kind, received_at);
CREATE INDEX submissions_by_date ON submissions(received_at);

CREATE TABLE forgotten_installations (
  subject TEXT PRIMARY KEY,
  forgotten_at INTEGER NOT NULL
) STRICT;
CREATE INDEX forgotten_installations_by_date ON forgotten_installations(forgotten_at);

CREATE TABLE release_download_samples (
  sampled_hour INTEGER PRIMARY KEY,
  asset_id INTEGER NOT NULL,
  downloads INTEGER NOT NULL
) STRICT;
