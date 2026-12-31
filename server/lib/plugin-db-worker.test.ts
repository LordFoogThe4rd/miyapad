// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fork } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { PluginContainerError, PluginDbManager, PluginQueryInputError } from './plugin-db.js';
import { containsVacuumKeyword, MAX_PARAMS, MAX_ROWS, MAX_SQL_BYTES, type WorkerMessage } from './plugin-db-worker.js';

let dir: string;
let manager: PluginDbManager;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miyapad-plugin-worker-'));
    manager = new PluginDbManager(path.join(dir, 'plugins'), { queryTimeoutMs: 250 });
});

afterEach(async () => {
    await manager.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('plugin-db-worker', () => {
    it('runs DDL, parameterized writes, and SELECT queries in a worker alongside KV', async () => {
        manager.set('notes', 'kvns', 'hello', { ok: true });
        await manager.rawQuery(
            'notes',
            'notes',
            'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, tag TEXT, pinned INTEGER)',
            [],
            'exec',
        );
        await manager.rawQuery(
            'notes',
            'notes',
            'INSERT INTO notes (tag, pinned) VALUES (?, ?)',
            ['work', true],
            'exec',
        );

        const rows = await manager.rawQuery(
            'notes',
            'notes',
            'SELECT tag, pinned FROM notes WHERE tag = ?',
            ['work'],
            'query',
        );
        expect(rows).toEqual([{ tag: 'work', pinned: 1 }]);
        expect(manager.get('notes', 'kvns', 'hello')).toEqual({ ok: true });
    });

    it('denies ATTACH, DETACH, PRAGMA, load_extension, and VACUUM while allowing quoted vacuum text', async () => {
        await manager.rawQuery('sec', 'ns', 'CREATE TABLE t (x TEXT)', [], 'exec');

        await expect(
            manager.rawQuery('sec', 'ns', "ATTACH DATABASE ':memory:' AS other", [], 'exec'),
        ).rejects.toThrow(/not authorized/i);

        await expect(
            manager.rawQuery('sec', 'ns', 'DETACH DATABASE main', [], 'exec'),
        ).rejects.toThrow(/not authorized/i);

        await expect(
            manager.rawQuery('sec', 'ns', 'PRAGMA user_version = 1', [], 'exec'),
        ).rejects.toThrow(/not authorized/i);

        await expect(
            manager.rawQuery('sec', 'ns', "SELECT load_extension('evil')", [], 'query'),
        ).rejects.toThrow(/not authorized|no such function/i);

        await expect(
            manager.rawQuery('sec', 'ns', 'VACUUM', [], 'exec'),
        ).rejects.toThrow(/VACUUM/i);

        await expect(
            manager.rawQuery('sec', 'ns', "VACUUM INTO 'outside.db'", [], 'exec'),
        ).rejects.toThrow(/VACUUM/i);

        await expect(
            manager.rawQuery('sec', 'ns', "-- it's a comment\nVACUUM INTO 'outside.db'; SELECT 'a'", [], 'exec'),
        ).rejects.toThrow(/VACUUM/i);

        await expect(
            manager.rawQuery('sec', 'ns', "/* it's a block comment */ VACUUM INTO 'outside.db'; SELECT 'a'", [], 'exec'),
        ).rejects.toThrow(/VACUUM/i);

        await expect(
            manager.rawQuery('sec', 'ns', "INSERT INTO t VALUES ('bracket'); SELECT 1 AS [it's]; VACUUM INTO 'outside.db'; SELECT 'a'", [], 'exec'),
        ).rejects.toThrow(/VACUUM/i);

        await expect(
            manager.rawQuery('sec', 'ns', "INSERT INTO t VALUES ('backtick'); SELECT 1 AS `it's`; VACUUM INTO 'outside.db'; SELECT 'a'", [], 'exec'),
        ).rejects.toThrow(/VACUUM/i);

        expect(await manager.rawQuery('sec', 'ns', 'SELECT x FROM t', [], 'query')).toEqual([]);

        expect(containsVacuumKeyword("SELECT 'vacuum' AS label")).toBe(false);
        const literal = await manager.rawQuery('sec', 'ns', "SELECT 'vacuum' AS label", [], 'query');
        expect(literal).toEqual([{ label: 'vacuum' }]);
    });

    it('encodes BLOB columns as base64 strings before serialization and size accounting', async () => {
        const rows = await manager.rawQuery('blobs', 'ns', "SELECT X'6869' AS data", [], 'query');
        expect(rows).toEqual([{ data: 'aGk=' }]);
    });

    it('terminates a slow query on timeout and recovers on the next query', async () => {
        await manager.rawQuery('slow', 'ns', 'CREATE TABLE items (n INTEGER)', [], 'exec');
        await manager.rawQuery('slow', 'ns', 'INSERT INTO items (n) VALUES (?)', [42], 'exec');

        const slowSql = `
            WITH RECURSIVE cnt(x) AS (
                SELECT 1
                UNION ALL
                SELECT x + 1 FROM cnt WHERE x < 50000000
            )
            SELECT count(*) AS total FROM cnt
        `;
        await expect(
            manager.rawQuery('slow', 'ns', slowSql, [], 'query'),
        ).rejects.toThrow(/timed out/i);

        // Next query spawns a fresh worker and reads the recovered WAL database cleanly.
        const rows = await manager.rawQuery('slow', 'ns', 'SELECT n FROM items', [], 'query');
        expect(rows).toEqual([{ n: 42 }]);
    });

    it('enforces row, serialized byte, SQL length, and parameter count caps', async () => {
        const atLimit = await manager.rawQuery(
            'caps',
            'ns',
            `WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < ${MAX_ROWS}) SELECT x FROM cnt`,
            [],
            'query',
        );
        expect(atLimit).toHaveLength(MAX_ROWS);

        await expect(
            manager.rawQuery(
                'caps',
                'ns',
                `WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < ${MAX_ROWS + 1}) SELECT x FROM cnt`,
                [],
                'query',
            ),
        ).rejects.toThrow(/5,000 row limit/i);

        // 200 rows x ~30 KB each > 5 MB serialized result cap
        await expect(
            manager.rawQuery(
                'caps',
                'ns',
                "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 200) SELECT hex(randomblob(16000)) AS blob FROM cnt",
                [],
                'query',
            ),
        ).rejects.toThrow(/5 MB limit/i);

        await expect(
            manager.rawQuery('caps', 'ns', 'SELECT ' + '1'.repeat(MAX_SQL_BYTES), [], 'query'),
        ).rejects.toThrow(PluginQueryInputError);

        await expect(
            manager.rawQuery(
                'caps',
                'ns',
                'SELECT 1',
                Array.from({ length: MAX_PARAMS + 1 }, (_, i) => i),
                'query',
            ),
        ).rejects.toThrow(PluginQueryInputError);
    });

    it('initializes the database before sending ready and reports corrupt containers as PluginContainerError', async () => {
        const dbFile = path.join(dir, 'plugins', 'eager.db');
        const workerPath = path.resolve(import.meta.dirname, 'plugin-db-worker.ts');
        const child = fork(workerPath, [], {
            execArgv: [],
            env: {
                ...process.env,
                MIYAPAD_PLUGIN_DB_PATH: dbFile,
                MIYAPAD_PLUGIN_DB_ID: 'eager',
            },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        try {
            const firstMsg = await new Promise<WorkerMessage>((resolve, reject) => {
                child.once('message', (msg: WorkerMessage) => resolve(msg));
                child.once('error', reject);
                child.once('exit', (code) => reject(new Error(`Worker exited early (${code})`)));
            });
            expect(firstMsg).toEqual({ type: 'ready' });
            expect(fs.existsSync(dbFile)).toBe(true);

            // Database and kv table must already be initialized before any query is sent.
            const inspect = new DatabaseSync(dbFile, { readOnly: true });
            try {
                const table = inspect.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get();
                expect(table).toEqual({ name: 'kv' });
            } finally {
                inspect.close();
            }
        } finally {
            child.disconnect();
            await new Promise<void>(resolve => child.once('exit', () => resolve()));
        }

        const corruptPath = path.join(dir, 'plugins', 'corrupt.db');
        fs.mkdirSync(path.dirname(corruptPath), { recursive: true });
        fs.writeFileSync(corruptPath, 'not a sqlite database');

        await expect(
            manager.rawQuery('corrupt', 'ns', 'SELECT 1', [], 'query'),
        ).rejects.toThrow(PluginContainerError);
    });

    it('does not count slow worker initialization against queryTimeoutMs', async () => {
        const slowWorkerPath = path.join(dir, 'slow-init-worker.mjs');
        fs.writeFileSync(slowWorkerPath, `
            process.on('message', (msg) => {
                process.send({ reqId: msg.reqId, ok: true, rows: [{ ok: 1 }] });
            });
            process.on('disconnect', () => process.exit(0));
            setTimeout(() => {
                process.send({ type: 'ready' });
            }, 250);
        `);

        const slowManager = new PluginDbManager(path.join(dir, 'plugins'), {
            queryTimeoutMs: 100,
            workerPath: slowWorkerPath,
        });
        try {
            const rows = await slowManager.rawQuery('slowinit', 'ns', 'SELECT 1 AS ok', [], 'query');
            expect(rows).toEqual([{ ok: 1 }]);
        } finally {
            await slowManager.closeAll();
        }
    });
});
