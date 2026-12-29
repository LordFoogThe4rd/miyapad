import type { Request, Response, NextFunction } from 'express';

/** Hosts that reach a server bound to loopback, whatever a caller types. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `example.com:3000` → `example.com`, `[::1]:3000` → `[::1]`, `fd00::1` → `[fd00::1]`. */
const hostname = (host: string) => {
    if (host.startsWith('[')) {
        const end = host.indexOf(']');
        return end === -1 ? '' : host.slice(0, end + 1).toLowerCase();
    }
    const firstColon = host.indexOf(':');
    if (firstColon === -1) return host.toLowerCase();
    if (host.indexOf(':', firstColon + 1) !== -1) return `[${host.toLowerCase()}]`;
    return host.slice(0, firstColon).toLowerCase();
};

const hasNoExtraParts = (url: URL) =>
    url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === '';

/** Checks that an Origin header uses http(s) and matches the request's Host (name and port). */
const isSameHostOrigin = (origin: string, rawHost: string): boolean => {
    try {
        const originUrl = new URL(origin);
        if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
            return false;
        }
        const hostUrl = new URL(`${originUrl.protocol}//${rawHost}`);
        return hasNoExtraParts(originUrl) && hasNoExtraParts(hostUrl) && originUrl.host === hostUrl.host;
    } catch {
        return false;
    }
};

/**
 * Rejects a request whose Host is neither a loopback name nor one of `allowedHosts`,
 * or whose Origin header (when sent) does not match that Host.
 * A page on another site can point its own domain at 127.0.0.1 (caught by Host) or send
 * simple cross-origin requests straight to 127.0.0.1 (caught by Origin).
 */
const createHostCheckMiddleware = (allowedHosts: string[]) => {
    const allowed = new Set(allowedHosts.map((h) => hostname(h)));

    return (req: Request, res: Response, next: NextFunction) => {
        const rawHost = req.headers.host || '';
        const name = hostname(rawHost);

        if (!LOOPBACK_HOSTS.has(name) && !allowed.has(name)) {
            res.status(403).send(`Host "${rawHost}" is not allowed. Add it to --allowedHosts or MIYAPAD_ALLOWED_HOSTS.`);
            return;
        }

        const origin = req.headers.origin;
        if (origin !== undefined && !isSameHostOrigin(origin, rawHost)) {
            res.status(403).send(`Origin "${origin}" is not allowed.`);
            return;
        }

        return next();
    };
};

export { createHostCheckMiddleware };
