# Backend Server & Database

The server entrypoint is `server/server.ts`. It loads its modules from `lib/` and `routes/` and runs through `tsx` (requiring Node.js 24.10+ when running from source for `node:sqlite`; the shipped distribution and Docker image bundle Node 24.21+). The main application database uses `better-sqlite3`'s synchronous API with the precompiled `sqlite-zstd` extension for transparent Zstandard compression, while per-plugin data containers live next to `--storagePath` under `plugins/<id>.db` and open lazily with `node:sqlite` (`DatabaseSync`, WAL mode, extensions disabled, defensive mode enabled).

Record keys are always bound as strings (`toKey` in `routes/data.ts`). better-sqlite3 binds JS numbers as REAL, so a numeric session id would otherwise be stored and looked up as `"81.0"` instead of `"81"`. The server's environment variables are typed in `server/types/env.d.ts`.

## Database Schema (v4)

Nine tables in the main database (any legacy `plugindata` table/view and its zstd config are dropped automatically on startup):

1. `meta`: metadata, including the database schema `version = 4`.
2. `sessions`: the session data blobs. Column `session_data`.
3. `templates`: template configuration data. Column `template_data`.
4. `themes`: custom user CSS themes. Column `theme_data`.
5. `connections`: connection presets (endpoint, API type, API key, model, per-API options). Column `connection_data`.
6. `samplerpresets`: sampler presets, meaning all generation parameters. Column `sampler_preset_data`.
7. `sessionhistory`: saved session versions and each session's version index. Column `history_data`. It's created on every start with `CREATE TABLE IF NOT EXISTS`, so adding it didn't need a schema version bump.
8. `plugins`: each [plugin](plugins.md)'s code, manifest, on/off state and update URL. Column `plugin_data`.
9. `names`: the lightweight key-to-metadata mapping `{name, created, modified, pinned, tags, folder, stats, trashed}`, stored as JSON. Used for listing, searching, sorting, pinning, folders and the trash.

Global data saved by plugins lives outside `web-session-storage.db` in `plugins/<id>.db` (in the same directory as `--storagePath`), one SQLite file per plugin with `CREATE TABLE kv (key TEXT PRIMARY KEY, value BLOB)` and `<ns>/<key>` namespace prefixes, accessed through `/plugin-db/*`. KV calls run in-process, while raw SQL (`POST /plugin-db/query`) runs in a per-container worker process (`server/lib/plugin-db-worker.ts`, bundled as `plugin-db-worker.cjs` alongside `server.cjs`) with `setAuthorizer` denying `ATTACH`, `DETACH`, `PRAGMA`, and `load_extension`, a keyword check rejecting `VACUUM`, a 2-second timeout that kills runaway workers, and caps of 100 KB SQL, 100 parameters, 5,000 rows, and 5 MB serialized output.

### Schema Column Constraints

`sqlite-zstd` runs into index name collisions when several tables share a column name such as `data`. So every table gets its own, handed out by the server's `getColumnName(storeName)` helper in `lib/utils.ts`:

- `sessions` → `session_data`
- `templates` → `template_data`
- `themes` → `theme_data`
- `connections` → `connection_data`
- `samplerpresets` → `sampler_preset_data`
- `sessionhistory` → `history_data`
- `plugins` → `plugin_data`

## Database Compaction & Compression Settings

- **Auto-Vacuum**: The database is created with `PRAGMA auto_vacuum = FULL`, the mode `sqlite-zstd` recommends. Deleted records give their pages straight back to the operating system instead of leaving the file bloated.
- **Scheduled zstd Maintenance**: A scheduler calls `SELECT zstd_incremental_maintenance(duration, db_load)` to train compression dictionaries and tidy up storage. It only runs with the config you set, stored in the `meta` table as `maintenance_config`:
  - **Duration** (seconds): how long one maintenance cycle runs, or `null` for no limit (until idle). Default `5`.
  - **DB Load** (0.0 to 1.0): the CPU load target for that call. Default `0.5`.
  - **Mode**: `interval` (periodic timer), `startup` (once when the server starts) or `shutdown` (once when it stops).
  - **Interval**: minutes between cycles in `interval` mode. Default `60`.
- **WAL Mode**: Optional, through the `walEnabled` config flag. On sets `PRAGMA journal_mode=WAL`, which handles concurrent reads better. Off sets `PRAGMA journal_mode=DELETE`. The mode is only switched when `walEnabled` differs from the previously saved setting.
- **Transparent Compression**: Set up through `zstd_enable_transparent(config)`.
- **Manual Maintenance**: `GET /vacuum` runs a full `VACUUM`. `POST /zstd_maintenance` runs zstd maintenance after checking that `duration ≥ 0` and that `dbLoad` is in `[0, 1]`. The scheduler config is read and written through `GET` and `POST /maintenance_config`.
- **Shutdown Guard**: On SIGINT, a `shuttingDown` flag stops a second SIGINT from starting shutdown maintenance while the first is still running.

## Server CLI Options & Environment Variables

- `--port` or `MIYAPAD_PORT`: port to bind (default: `3000`).
- `--host` or `MIYAPAD_HOST`: host to bind (default: `127.0.0.1`).
- `--allowedHosts` or `MIYAPAD_ALLOWED_HOSTS`: comma-separated host names to answer besides `localhost`, the loopback addresses and the `--host` value. See [Request Hardening](#request-hardening).
- `--login` / `--password`: login and password for HTTP Basic Auth. If a password is set, requests get the standard Basic Auth prompt.
- `--storagePath`: path to the SQLite file (default: `./web-session-storage.db`).
- `--open` / `MIYAPAD_NO_OPEN`: whether your default browser opens the UI when the server starts.
- `--noBackup` / `MIYAPAD_NO_BACKUP`: turns off automatic database backups.
- `--backupInterval` / `MIYAPAD_BACKUP_INTERVAL`: minutes between backups (default: `30`).
- `--backupDir` / `MIYAPAD_BACKUP_DIR`: directory for backup files (default: `./backups`).
- `--backupKeep` / `MIYAPAD_BACKUP_KEEP`: how many backups to keep (default: `10`).
- `MIYAPAD_7Z_PATH`: path to a 7-Zip executable to compress backups with, instead of the bundled one.

## Request Hardening

The server answers a request only when its `Host` is `localhost`, a loopback address, the `--host` value, or a name listed in `--allowedHosts`, and (when an `Origin` header is present) its `Origin` uses `http:` or `https:` and matches that `Host` (name and port). Everything else gets a 403. A page on another site can aim its own domain at `127.0.0.1` (blocked by `Host`) or send cross-origin requests directly to `127.0.0.1` (blocked by `Origin`). List the name you reach Miyapad by when something in front of it (a reverse proxy, a mesh hostname) passes a different one.

It sends no CORS headers either, so another site can neither read answers from your Miyapad nor use it as a proxy for another API from your browser.

Neither is a password. [Plugins](plugins.md) are stored in the database, so with no `--password`, anyone who can reach the port can add one, and it then runs in every browser that opens Miyapad, including yours. With the default `127.0.0.1` binding that's only you; if you bind `--host` to a LAN address, set `--password` too.

## Automatic Database Backups

The server can back up the main database and per-plugin containers on a timer with SQLite's `VACUUM INTO`, which writes clean, compacted copies without taking the server offline.

- A backup is skipped if neither `web-session-storage.db` nor `plugins/*.db` (nor their WAL files) changed since the last one.
- Backup files are named `web-session-storage.db.<YYYYMMDDHHmmss>.backup.7z` (or `web-session-storage.db.<YYYYMMDDHHmmss>.partial.backup.7z` if one or more plugin containers failed to snapshot; partial archives keep only the latest copy and never rotate out complete backups) and are LZMA2-compressed 7-Zip archives holding the main `.backup` (or `.partial.backup`) file at the archive root plus any healthy `plugins/<id>.db` containers under `plugins/`. Any tool that reads `.7z` will open them. To restore: extract the archive into a fresh, empty temporary directory (`7z x <archive>.7z -o./restore-tmp`), stop the server, delete any stale `<db>-wal` and `<db>-shm` files next to your configured `--storagePath` database file (default `./web-session-storage.db`) so SQLite does not replay old WAL frames onto the restored main database, and replace that database file with the extracted `.backup` (or `.partial.backup`) file. For `plugins/` (next to the configured database file): for a clean restore from a complete `.backup.7z` archive, delete the existing `plugins/` directory (removing its `.db`, `-wal`, and `-shm` files) and copy the extracted `plugins/` directory into place; for an overlay restore—or when restoring from a `.partial.backup.7z` archive, which may omit existing containers that are still recoverable—do not delete existing containers (or use an earlier complete `.backup.7z` archive first): delete `-wal` and `-shm` files only for the plugin containers being restored from the archive, retain `-wal` and `-shm` for containers not in the archive, and copy the extracted `plugins/*.db` files into `plugins/`.
- The 7-Zip binary ships with the server in the `7zip-bin` package, so you don't need to install anything on the host. Set `MIYAPAD_7Z_PATH` to use a different executable, for example on a platform the bundled binary doesn't cover.
- Backups beyond the configured keep count are deleted.
- `getBackupStatus()` reports whether backups are on, the interval, and the time of the last backup that was written (a skipped or failed run leaves it alone). `/version` returns it as `backup`, and the Plugins tab shows it.
