CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  received_at INTEGER NOT NULL,
  install_id TEXT NOT NULL,
  app_version TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX reports_install_received ON reports (install_id, received_at);
CREATE INDEX reports_received ON reports (received_at);
