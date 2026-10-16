import express from 'express';

import fs from 'fs';
import path from 'path';
import minimist from 'minimist';
import open from 'open';
import readline from 'readline';

import { initDatabase, getMaintenanceConfig, runZstdMaintenance, clearMaintenanceScheduler } from './lib/database.js';
import { createAuthMiddleware } from './lib/auth.js';
import { createHostCheckMiddleware } from './lib/hostcheck.js';
import { startAutoBackup, stopAutoBackup } from './lib/backup.js';
import { PluginDbManager } from './lib/plugin-db.js';
import { basedir, resolveExeRelative } from './lib/paths.js';
import systemRoutes from './routes/system.js';
import dataRoutes from './routes/data.js';
import proxyRoutes from './routes/proxy.js';
import zstdRoutes from './routes/zstd.js';
import tokenizerRoutes from './routes/tokenizer.js';
import pluginDbRoutes from './routes/plugin-db.js';

const args = minimist(process.argv.slice(2)) as Record<string, any>;
const port = args.port || process.env.MIYAPAD_PORT || 3000;
const host = args.host || process.env.MIYAPAD_HOST;
const noOpen = (args.open !== undefined && !args.open) || process.env.MIYAPAD_NO_OPEN;
const login = args.login || process.env.MIYAPAD_LOGIN || 'anon';
const password = args.password || process.env.MIYAPAD_PASSWORD || undefined;
const storagePath = args.storagePath || process.env.MIYAPAD_STORAGE_PATH || './web-session-storage.db';

// Hosts to answer besides localhost and whatever --host binds. Needed when Miyapad is
// reached through a name it doesn't know, such as a reverse proxy in front of it.
const allowedHosts = `${args.allowedHosts || process.env.MIYAPAD_ALLOWED_HOSTS || ''},${host || ''}`
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

const parseEnvBool = (val: string | undefined | null) => val && val !== 'false' && val !== '0';

const noBackup = (args.noBackup !== undefined && args.noBackup)
    || (process.env.MIYAPAD_NO_BACKUP && parseEnvBool(process.env.MIYAPAD_NO_BACKUP));

const rawInterval = args.backupInterval !== undefined
    ? args.backupInterval
    : process.env.MIYAPAD_BACKUP_INTERVAL;
const backupInterval = rawInterval !== undefined ? parseInt(rawInterval, 10) : 30;

const backupDir = args.backupDir || process.env.MIYAPAD_BACKUP_DIR || './backups';

const rawKeep = args.backupKeep !== undefined
    ? args.backupKeep
    : process.env.MIYAPAD_BACKUP_KEEP;
const backupKeep = rawKeep !== undefined ? parseInt(rawKeep, 10) : 10;

const app = express();

app.use(createHostCheckMiddleware(allowedHosts), express.json({limit: "100mb"}));

app.use(createAuthMiddleware(login, password));

const distDir = (() => {
	const distPath = resolveExeRelative('dist', path.join(basedir, '..', '..', 'dist'));
	if (!fs.existsSync(distPath)) {
		console.warn(`Warning: frontend dist not found at "${distPath}"`);
	}
	return distPath;
})();
app.use(express.static(distDir, { index: 'miyapad.html' }));

initDatabase(storagePath).then((db) => {
    const pluginDb = new PluginDbManager(path.join(path.dirname(path.resolve(storagePath)), 'plugins'));
    systemRoutes(app, db);
    dataRoutes(app, db);
    proxyRoutes(app);
    zstdRoutes(app, db);
    tokenizerRoutes(app, db);
    pluginDbRoutes(app, pluginDb);

    if (!noBackup) {
        startAutoBackup(db, path.resolve(storagePath), {
            interval: backupInterval,
            dir: backupDir,
            keep: backupKeep
        });
    }

    const openBrowser = () => {
        if (!noOpen) {
            open(`http://127.0.0.1:${port}/`);
        }
    };

    const servers: ReturnType<typeof app.listen>[] = [];

    if (host && !['0.0.0.0', 'localhost', '127.0.0.1'].includes(host)) {
        servers.push(app.listen(port, '127.0.0.1', () => {
            console.log(`Server listening at http://127.0.0.1:${port}`);
            openBrowser();
        }));
    }

    servers.push(app.listen(port, host || '127.0.0.1', () => {
        console.log(`Server listening at http://${host || '127.0.0.1'}:${port}`);
        if (!host || ['0.0.0.0', 'localhost', '127.0.0.1'].includes(host)) {
            openBrowser();
        }
    }));

    let shuttingDown = false;

    async function gracefulShutdown() {
        if (shuttingDown) return;
        shuttingDown = true;
        for (const server of servers) {
            server.close();
        }
        stopAutoBackup();
        clearMaintenanceScheduler();
        const maintConfig = getMaintenanceConfig(db);
        if (maintConfig.mode === 'shutdown') {
            runZstdMaintenance(db, maintConfig.duration, maintConfig.dbLoad);
        }
        try {
            await pluginDb.closeAll();
        } finally {
            db.close();
            process.exit(0);
        }
    }

    process.on('SIGINT', gracefulShutdown);
    process.on('SIGTERM', gracefulShutdown);
    process.on('SIGHUP', gracefulShutdown);

    if (process.platform === 'win32') {
        process.on('SIGBREAK', gracefulShutdown);
        readline.createInterface({
            input: process.stdin,
            output: process.stdout
        }).on('SIGINT', gracefulShutdown);
    }
}).catch((err: Error) => {
    console.error('Failed to initialize database:', err.message);
    process.exit(1);
});
