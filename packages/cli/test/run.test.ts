import { describe, expect, it, vi } from 'vitest';
import { AutomiQClient } from '@automiq/client';
import { run } from '../src/run.js';

const KEY = 'amq_live_TestKey1234567890abcdefghijklmnopqrstuv';

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function harness(handler: (url: URL, init: RequestInit) => Response = () => json({ data: [] }), env: Record<string, string | undefined> = { AUTOMIQ_API_KEY: KEY }) {
    const out: string[] = [];
    const err: string[] = [];
    const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => handler(new URL(String(input)), init ?? {}));
    const exec = (args: string[]) =>
        run(args, {
            env,
            io: { stdout: (t) => out.push(t), stderr: (t) => err.push(t) },
            makeClient: (apiKey) => new AutomiQClient({ apiKey, baseUrl: 'https://gw.test/api/gateway', fetch: fetchMock as unknown as typeof fetch }),
        });
    return { exec, out, err, fetchMock };
}

describe('exit codes', () => {
    it('returns 0 and JSON on success', async () => {
        const h = harness(() => json({ data: [{ phone_number_id: '200000000000001' }] }));
        expect(await h.exec(['numbers'])).toBe(0);
        expect(JSON.parse(h.out.join(''))).toEqual([{ phone_number_id: '200000000000001' }]);
    });

    it('returns 1 when the gateway refuses, with a JSON error on stderr', async () => {
        const h = harness(() => json({ error: { message: 'Client is suspended.', code: 403 } }, 403));
        expect(await h.exec(['account'])).toBe(1);
        expect(JSON.parse(h.err.join('')).error).toMatchObject({ code: 'client_suspended', status: 403 });
    });

    it('returns 2 for usage errors', async () => {
        const h = harness();
        expect(await h.exec(['bogus'])).toBe(2);
        expect(await h.exec(['templates'])).toBe(2);
        expect(await h.exec(['send-text', '--number', '200000000000001', '--to', '358401234567'])).toBe(2);
        expect(await h.exec(['deliveries', '--status', 'maybe'])).toBe(2);
        expect(await h.exec(['--nonsense'])).toBe(2);
        expect(await h.exec([])).toBe(2);
        expect(h.fetchMock).not.toHaveBeenCalled();
    });

    it('returns 2 for an invalid recipient before any call', async () => {
        const h = harness();
        expect(await h.exec(['send-text', '--number', '200000000000001', '--to', '+358401234567', '--body', 'hi'])).toBe(2);
        expect(h.fetchMock).not.toHaveBeenCalled();
    });

    it('returns 2 without a key and never accepts one as an argument', async () => {
        const h = harness(undefined, {});
        expect(await h.exec(['account'])).toBe(2);
        expect(h.err.join('')).toContain('AUTOMIQ_API_KEY');
        expect(await h.exec(['account', '--key', KEY])).toBe(2);
    });
});

describe('commands', () => {
    it('prints help with exit code 0', async () => {
        const h = harness();
        expect(await h.exec(['--help'])).toBe(0);
        expect(h.out.join('')).toContain('send-template');
    });

    it('passes deliveries filters through', async () => {
        const h = harness();
        await h.exec(['deliveries', '--status', 'failed', '--limit', '5']);
        const url = String(h.fetchMock.mock.calls[0]![0]);
        expect(url).toContain('status=failed');
        expect(url).toContain('limit=5');
    });

    it('sends a template with components', async () => {
        const h = harness(() => json({ messages: [{ id: 'wamid.1' }] }));
        const code = await h.exec([
            'send-template', '--number', '200000000000001', '--to', '358401234567', '--template', 'order_update', '--language', 'fi',
            '--components', '[{"type":"body","parameters":[{"type":"text","text":"A-123"}]}]',
        ]);
        expect(code).toBe(0);
        const body = JSON.parse(String(h.fetchMock.mock.calls[0]![1]!.body));
        expect(body.template.components[0].parameters[0].text).toBe('A-123');
    });

    it('rejects components that are not a JSON array', async () => {
        const h = harness();
        expect(await h.exec(['send-template', '--number', '200000000000001', '--to', '358401234567', '--template', 't', '--language', 'en', '--components', '{bad'])).toBe(2);
    });

    it('prints indented JSON with --pretty', async () => {
        const h = harness(() => json({ data: [{ phone_number_id: '200000000000001' }] }));
        await h.exec(['numbers', '--pretty']);
        expect(h.out.join('')).toContain('\n  ');
    });

    it('never prints the key', async () => {
        const h = harness(() => json({ error: { message: `bad ${KEY}`, code: 401 } }, 401));
        await h.exec(['account']);
        expect(h.err.join('') + h.out.join('')).not.toContain(KEY);
    });
});
