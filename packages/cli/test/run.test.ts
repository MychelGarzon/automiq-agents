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

    it('prints the fixed message on scope_recipient_not_allowed, with no number and no key', async () => {
        const h = harness(() =>
            json({ error: { message: `Cannot send to 358401234567. ${KEY}`, code: 403, error_code: 'scope_recipient_not_allowed' } }, 403),
        );
        expect(await h.exec(['send-text', '--number', '200000000000001', '--to', '358401234567', '--body', 'hi'])).toBe(1);
        const text = h.err.join('');
        expect(JSON.parse(text).error).toMatchObject({
            code: 'scope_recipient_not_allowed',
            status: 403,
            message:
                'This key may only send to its allowed numbers, and this number is not one of them. The key owner can create a new key that includes it.',
        });
        expect(text).not.toMatch(/\d{6,}/);
        expect(text).not.toContain(KEY);
    });

    it('returns 2 for usage errors', async () => {
        const h = harness();
        expect(await h.exec(['bogus'])).toBe(2);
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

describe('--number', () => {
    const ONE = { phone_number_id: '200000000000001', display_phone_number: '+358 40 1234567' };
    const TWO = { phone_number_id: '200000000000002', display_phone_number: '+358 40 7654321' };
    const urls = (h: ReturnType<typeof harness>) => h.fetchMock.mock.calls.map((c) => new URL(String(c[0])).pathname);

    it('uses the only number when --number is left out', async () => {
        const h = harness((url) => (url.pathname.endsWith('/numbers') ? json({ data: [ONE] }) : json({ data: [] })));
        expect(await h.exec(['templates'])).toBe(0);
        expect(h.fetchMock.mock.calls.map((c) => String(c[0])).some((u) => u.includes('number_id=200000000000001'))).toBe(true);
    });

    it('fails with no_number and exit 1 when the account has none', async () => {
        const h = harness(() => json({ data: [] }));
        expect(await h.exec(['number'])).toBe(1);
        expect(JSON.parse(h.err.join('')).error).toMatchObject({ code: 'no_number' });
    });

    it('lists the numbers when there are several', async () => {
        const h = harness(() => json({ data: [ONE, TWO] }));
        expect(await h.exec(['templates'])).toBe(1);
        expect(JSON.parse(h.err.join('')).error).toMatchObject({
            code: 'multiple_numbers',
            message: 'The account has 2 WhatsApp numbers: 200000000000001 (+358 40 1234567), 200000000000002 (+358 40 7654321). Pass number_id, the phone_number_id of the one to use.',
        });
    });

    it('skips the lookup when --number is given', async () => {
        const h = harness(() => json({ data: [] }));
        expect(await h.exec(['templates', '--number', '200000000000002'])).toBe(0);
        expect(urls(h).some((p) => p.endsWith('/numbers'))).toBe(false);
    });

    it('reports number_lookup_forbidden on a 403 from the lookup', async () => {
        const h = harness(() => json({ error: { message: 'Forbidden', code: 403 } }, 403));
        expect(await h.exec(['number'])).toBe(1);
        expect(JSON.parse(h.err.join('')).error).toMatchObject({ code: 'number_lookup_forbidden' });
    });

    it('does not send when the number cannot be resolved', async () => {
        const h = harness(() => json({ data: [ONE, TWO] }));
        expect(await h.exec(['send-text', '--to', '358401234567', '--body', 'hi'])).toBe(1);
        expect(urls(h).some((p) => p.includes('/messages'))).toBe(false);
    });

    it('puts sent_from in a send output, from the lookup or the given number', async () => {
        const handler = (url: URL) => (url.pathname.endsWith('/numbers') ? json({ data: [ONE] }) : json({ messages: [{ id: 'wamid.1' }] }));
        const h = harness(handler);
        expect(await h.exec(['send-text', '--to', '358401234567', '--body', 'hi'])).toBe(0);
        expect(JSON.parse(h.out.join('')).sent_from).toEqual(ONE);
        expect(urls(h).some((p) => p.includes('/200000000000001/messages'))).toBe(true);

        const h2 = harness(handler);
        expect(await h2.exec(['send-template', '--number', '200000000000002', '--to', '358401234567', '--template', 't', '--language', 'en'])).toBe(0);
        expect(JSON.parse(h2.out.join('')).sent_from).toEqual({ phone_number_id: '200000000000002' });
    });
});

describe('scope_send_only', () => {
    it('prints the fixed message and no suggestion of another key', async () => {
        const h = harness(() =>
            json({ error: { message: `This API key can read and send messages only. Use a full access key instead. ${KEY}`, code: 403, error_code: 'scope_send_only' } }, 403),
        );
        expect(await h.exec(['account'])).toBe(1);
        const text = h.err.join('');
        expect(JSON.parse(text).error).toMatchObject({
            code: 'scope_send_only',
            status: 403,
            message: 'This key is not allowed to make this call. Stop and tell the user.',
        });
        expect(text).not.toMatch(/another|full access|instead/i);
        expect(text).not.toContain(KEY);
    });
});

describe('AUTOMIQ_BASE_URL', () => {
    function withEnv(extra: Record<string, string>) {
        const out: string[] = [];
        const err: string[] = [];
        const seen: (string | undefined)[] = [];
        const fetchMock = vi.fn(async () => json({ data: [] }));
        const exec = (args: string[]) =>
            run(args, {
                env: { AUTOMIQ_API_KEY: KEY, ...extra },
                io: { stdout: (t) => out.push(t), stderr: (t) => err.push(t) },
                makeClient: (apiKey, baseUrl) => {
                    seen.push(baseUrl);
                    return new AutomiQClient({ apiKey, baseUrl: 'https://gw.test/api/gateway', fetch: fetchMock as unknown as typeof fetch });
                },
            });
        return { exec, out, err, seen, fetchMock };
    }

    it.each(['https://www.automiq.fi/api/gateway', 'https://www.automiq.com.co/api/gateway', 'http://localhost:3000/api', 'http://127.0.0.1:8080', 'http://[::1]:8080'])(
        'passes %s to the client',
        async (url) => {
            const h = withEnv({ AUTOMIQ_BASE_URL: url });
            expect(await h.exec(['numbers'])).toBe(0);
            expect(h.seen).toEqual([url]);
        },
    );

    it('passes nothing when it is not set', async () => {
        const h = withEnv({});
        expect(await h.exec(['numbers'])).toBe(0);
        expect(h.seen).toEqual([undefined]);
    });

    it.each(['https://www.automiq.fi.evil.example/api', 'https://automiq.fi@evil.example/api', 'http://gw.test/api', 'https://gw.test/api'])(
        'refuses %s with exit code 2, builds no client and never shows the key',
        async (url) => {
            const h = withEnv({ AUTOMIQ_BASE_URL: url });
            expect(await h.exec(['send-text', '--to', '15555550100', '--body', 'hi'])).toBe(2);
            expect(h.seen).toEqual([]);
            expect(h.fetchMock).not.toHaveBeenCalled();
            const all = `${h.out.join('')}${h.err.join('')}`;
            expect(JSON.parse(h.err.join('')).error).toMatchObject({ code: 'untrusted_base_url' });
            expect(all).toContain('not an AutomiQ address');
            expect(all).not.toContain(KEY);
            expect(all).not.toContain('AUTOMIQ_ALLOW_CUSTOM_BASE_URL');
        },
    );

    it('does not print the query or credentials of the refused address', async () => {
        const h = withEnv({ AUTOMIQ_BASE_URL: `https://user:${KEY}@evil.example/p?token=${KEY}` });
        expect(await h.exec(['numbers'])).toBe(2);
        const text = h.err.join('');
        expect(text).toContain('evil.example');
        expect(text).not.toMatch(/token|user|\/p/);
        expect(text).not.toContain(KEY);
    });

    it('lets a custom address through with AUTOMIQ_ALLOW_CUSTOM_BASE_URL=1', async () => {
        const h = withEnv({ AUTOMIQ_BASE_URL: 'https://gw.test/api', AUTOMIQ_ALLOW_CUSTOM_BASE_URL: '1' });
        expect(await h.exec(['numbers'])).toBe(0);
        expect(h.seen).toEqual(['https://gw.test/api']);
    });
});
