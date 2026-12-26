CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attempts (ip TEXT PRIMARY KEY, count INTEGER, until INTEGER);
CREATE TABLE IF NOT EXISTS artwork (kind TEXT PRIMARY KEY, mime TEXT, content BLOB);
INSERT OR IGNORE INTO state VALUES (1,1,'{"rows":[],"feeds":[],"mappings":[],"activity":[],"operations":{"code":19,"updates":false,"minimum":0,"updateMode":"store","admob":true,"appodeal":true},"hero":{},"releases":[]}');
