import { describe, expect, it } from 'vitest';
import { startupFromEnv } from '../src/env.js';

const KEY = 'amq_live_TestKey1234567890abcdefghijklmnopqrstuv';

describe('startupFromEnv', () => {
    it('needs a key', () => {
        const result = startupFromEnv({});
        expect(result).toMatchObject({ ok: false });
        expect(startupFromEnv({ AUTOMIQ_API_KEY: '  ' })).toMatchObject({ ok: false });
    });

    it('uses the default address when AUTOMIQ_BASE_URL is not set', () => {
        expect(startupFromEnv({ AUTOMIQ_API_KEY: KEY })).toEqual({ ok: true, apiKey: KEY, baseUrl: undefined });
    });

    it.each(['https://www.automiq.fi/api/gateway', 'https://www.automiq.com.co/api/gateway', 'http://localhost:3000/api', 'http://127.0.0.1:8080', 'http://[::1]:8080'])(
        'accepts %s',
        (url) => {
            expect(startupFromEnv({ AUTOMIQ_API_KEY: KEY, AUTOMIQ_BASE_URL: url })).toEqual({ ok: true, apiKey: KEY, baseUrl: url });
        },
    );

    it.each(['https://www.automiq.fi.evil.example/api', 'https://automiq.fi@evil.example/api', 'http://gw.test/api', 'http://www.automiq.fi/api'])(
        'refuses %s with one fixed line that has no key',
        (url) => {
            const result = startupFromEnv({ AUTOMIQ_API_KEY: KEY, AUTOMIQ_BASE_URL: url });
            expect(result.ok).toBe(false);
            const message = (result as { message: string }).message;
            expect(message).toContain('not an AutomiQ address');
            expect(message).not.toContain('\n');
            expect(message).not.toContain(KEY);
            expect(message).not.toContain('AUTOMIQ_ALLOW_CUSTOM_BASE_URL');
        },
    );

    it('names only the host of a refused address', () => {
        const result = startupFromEnv({ AUTOMIQ_API_KEY: KEY, AUTOMIQ_BASE_URL: `https://user:${KEY}@evil.example/path?token=${KEY}` });
        const message = (result as { message: string }).message;
        expect(message).toContain('evil.example');
        expect(message).not.toMatch(/token|user|path/);
        expect(message).not.toContain(KEY);
    });

    it('lets a refused address through with AUTOMIQ_ALLOW_CUSTOM_BASE_URL=1', () => {
        expect(startupFromEnv({ AUTOMIQ_API_KEY: KEY, AUTOMIQ_BASE_URL: 'https://gw.test/api', AUTOMIQ_ALLOW_CUSTOM_BASE_URL: '1' })).toEqual({
            ok: true,
            apiKey: KEY,
            baseUrl: 'https://gw.test/api',
        });
    });
});
