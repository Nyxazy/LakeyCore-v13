'use strict'
module.exports=`
CREATE TABLE IF NOT EXISTS ogsaver_login_aliases (
 source_account_token TEXT PRIMARY KEY, source_low_id INTEGER NOT NULL DEFAULT 0,
 target_account_token TEXT NOT NULL, target_low_id INTEGER NOT NULL DEFAULT 0,
 telegram_user_id INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_recovery_codes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 code_hash TEXT NOT NULL UNIQUE,
 target_low_id INTEGER NOT NULL REFERENCES players(lowID) ON DELETE RESTRICT,
 created_by INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','armed','completed','cancelled')),
 source_token TEXT,
 source_low_id INTEGER,
 device_hash TEXT NOT NULL DEFAULT '',
 completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS admin_recovery_target ON admin_recovery_codes(target_low_id,status);
CREATE INDEX IF NOT EXISTS admin_recovery_source ON admin_recovery_codes(source_token,status);
`
