CREATE TABLE IF NOT EXISTS replay_items(id TEXT PRIMARY KEY,title TEXT,league TEXT,played_on TEXT,match_url TEXT,updated_at INTEGER);
CREATE TABLE IF NOT EXISTS replay_sources(replay_id TEXT,label TEXT,part TEXT,type TEXT,url TEXT,headers TEXT,expires_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_replay_sources_id ON replay_sources(replay_id);
