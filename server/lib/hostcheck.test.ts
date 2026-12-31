// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { createHostCheckMiddleware } from './hostcheck.js';

function run(middleware: ReturnType<typeof createHostCheckMiddleware>, host?: string, origin?: string) {
    const headers: Record<string, string> = {};
    if (host !== undefined) headers.host = host;
    if (origin !== undefined) headers.origin = origin;
    const req = { headers } as Request;
    const res = { status: vi.fn(), send: vi.fn() };
    res.status.mockReturnValue(res);
    const next = vi.fn();
    middleware(req, res as unknown as Response, next);
    return { res, next };
}

describe('createHostCheckMiddleware', () => {
    it('lets localhost and loopback through, with or without a port', () => {
        const middleware = createHostCheckMiddleware([]);
        for (const host of ['localhost:3000', 'localhost', '127.0.0.1:3000', '[::1]:3000']) {
            expect(run(middleware, host).next).toHaveBeenCalledOnce();
        }
    });

    it('lets an allowed host through whatever its case or port', () => {
        const middleware = createHostCheckMiddleware(['miyapad.example.com']);
        expect(run(middleware, 'Miyapad.Example.com:8080').next).toHaveBeenCalledOnce();
    });

    it('matches bare IPv6 allowedHosts against bracketed request Host and Origin', () => {
        const middleware = createHostCheckMiddleware(['FD00::1']);
        expect(run(middleware, '[fd00::1]:3000').next).toHaveBeenCalledOnce();
        expect(run(middleware, '[FD00::1]').next).toHaveBeenCalledOnce();
        expect(run(middleware, '[fd00::1]:3000', 'http://[fd00::1]:3000').next).toHaveBeenCalledOnce();
        expect(run(middleware, '[fd00::2]:3000').next).not.toHaveBeenCalled();
        expect(run(middleware, 'fd00:3000').next).not.toHaveBeenCalled();
    });

    it('refuses every other host, a missing one included', () => {
        const middleware = createHostCheckMiddleware(['miyapad.example.com']);
        for (const host of [undefined, '', 'evil.example', 'evil.example:3000', '192.168.1.5:3000', 'localhost.evil.example']) {
            const { res, next } = run(middleware, host);
            expect(next).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.send).toHaveBeenCalledWith(expect.stringContaining('--allowedHosts'));
        }
    });

    it('lets requests through when Origin matches Host (name and port)', () => {
        const middleware = createHostCheckMiddleware(['miyapad.example.com']);
        const cases: [string, string][] = [
            ['localhost:3000', 'http://localhost:3000'],
            ['127.0.0.1:3000', 'http://127.0.0.1:3000'],
            ['[::1]:3000', 'http://[::1]:3000'],
            ['miyapad.example.com', 'https://miyapad.example.com'],
            ['miyapad.example.com:443', 'https://miyapad.example.com'],
            ['Miyapad.Example.com:8080', 'https://miyapad.example.com:8080'],
            ['localhost:80', 'http://localhost'],
        ];
        for (const [host, origin] of cases) {
            expect(run(middleware, host, origin).next).toHaveBeenCalledOnce();
        }
    });

    it('refuses cross-origin, cross-port, null, and malformed Origin headers', () => {
        const middleware = createHostCheckMiddleware(['miyapad.example.com']);
        const cases: [string, string][] = [
            ['localhost:3000', 'http://evil.example'],
            ['localhost:3000', 'http://localhost:8080'],
            ['localhost:3000', 'http://127.0.0.1:3000'],
            ['localhost:3000', 'null'],
            ['localhost:3000', ''],
            ['localhost:3000', 'file://'],
            ['localhost:3000', 'http://user@localhost:3000'],
            ['localhost:3000', 'http://localhost:3000/path'],
            ['miyapad.example.com', 'https://evil.example'],
            ['miyapad.example.com', 'https://miyapad.example.com:8443'],
        ];
        for (const [host, origin] of cases) {
            const { res, next } = run(middleware, host, origin);
            expect(next).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.send).toHaveBeenCalledWith(expect.stringContaining('Origin'));
        }
    });
});
