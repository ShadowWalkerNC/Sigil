/**
 * src/db.js
 * Single source of truth for the SQLite database connection.
 *
 * This file owns:
 *   - WAL + foreign key setup
 *   - All CREATE TABLE IF NOT EXISTS migrations
 *   - The migrate() helper for safe column additions
 *   - IPC tables shared between the bot process and the GUI server
 *
 * src/utils/db.js (Discord-specific helpers) is removed.
 * All code that previously imported src/utils/db.js is Discord-only
 * and is being removed in the next cleanup pass.
 */

const Database = require('better-sqlite3');
const path     = require('path');
const fs       = require('fs');

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'sigil.db'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Core tables ─────────────────────────────────────────────────────────────────
db.exec(`
    -- Setup wizard (consumed by bot on restart)
    CREATE TABLE IF NOT EXISTS setup_wizard (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    -- Guild config (base — used by GUI server for package toggling)
    CREATE TABLE IF NOT EXISTS guild_config (
        guild_id          TEXT PRIMARY KEY,
        prefix            TEXT NOT NULL DEFAULT '/',
        packages_disabled TEXT DEFAULT '[]'
    );

    -- ── IPC: bot → gui-server ────────────────────────────────────────

    -- Single-row heartbeat written by the bot every 30s
    CREATE TABLE IF NOT EXISTS bot_heartbeat (
        id      INTEGER PRIMARY KEY CHECK (id = 1),
        ts      INTEGER NOT NULL,
        guilds  INTEGER NOT NULL DEFAULT 0,
        latency INTEGER NOT NULL DEFAULT 0,
        tag     TEXT    NOT NULL DEFAULT ''
    );

    -- Per-service health rows written by the bot after each registry flush
    CREATE TABLE IF NOT EXISTS service_registry (
        name           TEXT PRIMARY KEY,
        status         TEXT    NOT NULL DEFAULT 'starting',
        last_heartbeat INTEGER,
        last_error     TEXT,
        error_count    INTEGER NOT NULL DEFAULT 0,
        meta           TEXT    NOT NULL DEFAULT '{}',
        options        TEXT    NOT NULL DEFAULT '{}'
    );

    -- Rolling log buffer written by the bot process
    CREATE TABLE IF NOT EXISTS log_buffer (
        id    INTEGER PRIMARY KEY AUTOINCREMENT,
        ts    INTEGER NOT NULL,
        level TEXT    NOT NULL DEFAULT 'info',
        text  TEXT    NOT NULL
    );

    -- ── IPC: gui-server → bot ────────────────────────────────────────

    -- GUI server writes rows; bot polls and processes them
    CREATE TABLE IF NOT EXISTS webhook_queue (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        ts        INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
        type      TEXT    NOT NULL,
        guild_id  TEXT    NOT NULL,
        payload   TEXT    NOT NULL DEFAULT '{}',
        processed INTEGER NOT NULL DEFAULT 0,
        error     TEXT
    );
`);

// ── Indexes ─────────────────────────────────────────────────────────────────────
db.exec(`
    CREATE INDEX IF NOT EXISTS idx_log_level    ON log_buffer (level);
    CREATE INDEX IF NOT EXISTS idx_log_ts       ON log_buffer (ts);
    CREATE INDEX IF NOT EXISTS idx_wq_processed ON webhook_queue (processed, ts);
`);

// ── Migration helper (safe to re-run) ──────────────────────────────────────────
const migrate = (sql, label) => {
    try {
        db.exec(sql);
    } catch (err) {
        if (!err.message.includes('duplicate column name')) {
            console.warn(`[db] migration warning${label ? ` (${label})` : ''}: ${err.message}`);
        }
    }
};

// guild_config additions
migrate(`ALTER TABLE guild_config ADD COLUMN packages_disabled TEXT DEFAULT '[]'`, 'guild_config.packages_disabled');

module.exports = db;
