import { describe, expect, it, vi } from 'vitest';
import { AutomiQClient, AutomiQError, baseUrlFromEnv, deriveParameters, redactKey } from '../src/index.js';

const KEY = 'amq_live_TestKey1234567890abcdefghijklmnopqrstuv';

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function make(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
    const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => handler(new URL(String(input)), init ?? {}));
    const client = new AutomiQClient({ apiKey: KEY, baseUrl: 'https://gw.test/api/gateway', fetch: fetchMock as unknown as typeof fetch });
    return { client, fetchMock };
}

describe('requests', () => {
    it('sends the key as a bearer token and never in the URL', async () => {
        const { client, fetchMock } = make(() => json({ data: [] }));
        await client.listNumbers();
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(String(url)).toBe('https://gw.test/api/gateway/numbers');
        expect((init!.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
        expect(String(url)).not.toContain(KEY);
    });

    it('maps every read method to its gateway route', async () => {
        const seen: string[] = [];
        const { client } = make((url) => {
            seen.push(url.pathname + url.search);
            return json({ data: [], ok: true });
        });
        await client.getAccount();
        await client.getNumber('200000000000001');
        await client.listTemplates('200000000000001');
        await client.listDeliveries({ status: 'failed', limit: 10, numberId: '200000000000001', before: 'abc' });
        await client.getDelivery(42);
        await client.webhookStatus();
        expect(seen).toEqual([
            '/api/gateway/account',
            '/api/gateway/numbers/200000000000001',
            '/api/gateway/templates?number_id=200000000000001',
            '/api/gateway/deliveries?limit=10&before=abc&status=failed&number_id=200000000000001',
            '/api/gateway/deliveries/42',
            '/api/gateway/webhook/status',
        ]);
    });

    it('posts the webhook test with no body', async () => {
        const { client, fetchMock } = make(() => json({ ok: true, status_code: 200, duration_ms: 5, delivery_id: 1 }));
        await client.webhookTest();
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(String(url)).toBe('https://gw.test/api/gateway/webhook/test');
        expect(init!.method).toBe('POST');
        expect(init!.body).toBeUndefined();
    });

    it('sends a template as a Meta template message through the proxy', async () => {
        const { client, fetchMock } = make(() => json({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.1' }] }));
        await client.sendTemplate({ numberId: '200000000000001', to: '358401234567', template: 'order_update', language: 'fi' });
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(String(url)).toBe('https://gw.test/api/gateway/whatsapp/v26.0/200000000000001/messages');
        expect(JSON.parse(String(init!.body))).toEqual({
            messaging_product: 'whatsapp',
            to: '358401234567',
            type: 'template',
            template: { name: 'order_update', language: { code: 'fi' } },
        });
    });

    it('sends text as a Meta text message', async () => {
        const { client, fetchMock } = make(() => json({ messages: [{ id: 'wamid.2' }] }));
        await client.sendText({ numberId: '200000000000001', to: '358401234567', body: 'Hello' });
        expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({ type: 'text', text: { body: 'Hello' } });
    });
});

describe('validation before any call', () => {
    const numberId = '200000000000001';
    it.each([
        ['a plus sign', '+358401234567'],
        ['spaces', '358 40 123'],
        ['too short', '12345'],
        ['a leading zero', '0401234567'],
    ])('refuses a recipient with %s', async (_label, to) => {
        const { client, fetchMock } = make(() => json({}));
        await expect(Promise.resolve().then(() => client.sendTemplate({ numberId, to, template: 't', language: 'en' }))).rejects.toMatchObject({
            code: 'invalid_input',
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses a bad number id, an empty body and a too long body', () => {
        const { client, fetchMock } = make(() => json({}));
        expect(() => client.getNumber('../account')).toThrow(AutomiQError);
        expect(() => client.sendText({ numberId, to: '358401234567', body: '  ' })).toThrow(AutomiQError);
        expect(() => client.sendText({ numberId, to: '358401234567', body: 'x'.repeat(4097) })).toThrow(AutomiQError);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('needs a key', () => {
        expect(() => new AutomiQClient({ apiKey: '  ' })).toThrow(/AUTOMIQ_API_KEY/);
    });
});

describe('errors', () => {
    const gatewayError = (message: string, code: number) => ({ error: { message, type: 'AutomiQGatewayError', code } });

    it('maps the gateway error shape to a typed error', async () => {
        const { client } = make(() => json(gatewayError('Invalid or revoked API key.', 401), 401));
        await expect(client.getAccount()).rejects.toMatchObject({ name: 'AutomiQError', status: 401, code: 'invalid_key' });
    });

    it('names scope and cap errors', async () => {
        const readOnly = make(() => json(gatewayError('This key is read-only.', 403), 403));
        await expect(readOnly.client.webhookTest()).rejects.toMatchObject({ code: 'scope_read_only' });
        const cap = make(() => json(gatewayError('Daily send limit for this key reached.', 429), 429, { 'Retry-After': '3600' }));
        await expect(cap.client.sendTemplate({ numberId: '200000000000001', to: '358401234567', template: 't', language: 'en' })).rejects.toMatchObject({
            code: 'key_daily_cap',
            retryAfterSeconds: 3600,
        });
    });

    it('never returns a raw body or a key in the message', async () => {
        const { client } = make(() => new Response(`<html>boom ${KEY}</html>`, { status: 500, statusText: 'Server Error' }));
        const error = (await client.getAccount().catch((e) => e)) as AutomiQError;
        expect(error.message).toBe('Server Error');
        expect(JSON.stringify(error)).not.toContain(KEY);

        const echoed = make(() => json(gatewayError(`bad key ${KEY}`, 401), 401));
        const second = (await echoed.client.getAccount().catch((e) => e)) as AutomiQError;
        expect(second.message).not.toContain(KEY);
        expect(second.message).toContain('amq_live_[redacted]');
    });

    it('retries a GET once on a 502 and never retries a send', async () => {
        let calls = 0;
        const get = make(() => (++calls === 1 ? json(gatewayError('Could not reach the Meta Graph API.', 502), 502) : json({ data: [] })));
        await expect(get.client.listNumbers()).resolves.toEqual([]);
        expect(calls).toBe(2);

        let sends = 0;
        const post = make(() => {
            sends += 1;
            return json(gatewayError('Could not reach the Meta Graph API.', 502), 502);
        });
        await expect(post.client.sendText({ numberId: '200000000000001', to: '358401234567', body: 'hi' })).rejects.toMatchObject({ status: 502 });
        expect(sends).toBe(1);
    });

    it('does not retry a 403', async () => {
        let calls = 0;
        const { client } = make(() => {
            calls += 1;
            return json(gatewayError('Client is suspended.', 403), 403);
        });
        await expect(client.getAccount()).rejects.toMatchObject({ code: 'client_suspended' });
        expect(calls).toBe(1);
    });

    it('reports a network failure without details', async () => {
        const fetchMock = vi.fn(async () => {
            throw new TypeError('fetch failed');
        });
        const client = new AutomiQClient({ apiKey: KEY, fetch: fetchMock as unknown as typeof fetch });
        await expect(client.getAccount()).rejects.toMatchObject({ code: 'network_error', status: 0 });
    });

    it('refuses redirects, so the key cannot be sent to another host', async () => {
        const { client, fetchMock } = make(() => json({}));
        await client.getAccount();
        expect(fetchMock.mock.calls[0]![1]!.redirect).toBe('error');
    });
});

describe('send failures with no answer', () => {
    const numberId = '200000000000001';
    const to = '358401234567';
    const sends = {
        sendTemplate: (c: AutomiQClient) => c.sendTemplate({ numberId, to, template: 't', language: 'en' }),
        sendText: (c: AutomiQClient) => c.sendText({ numberId, to, body: 'hi' }),
    };
    const failures = [
        ['timeout', 'TimeoutError', 'The gateway did not answer in time. The message may still have been sent. Do not send it again. Tell the user and let them confirm whether it arrived.', 'The gateway did not answer in time.'],
        ['network_error', 'TypeError', 'Could not reach the gateway. The message may or may not have been sent. Do not send it again. Tell the user and let them confirm whether it arrived.', 'Could not reach the gateway.'],
    ] as const;
    const thrown = (name: string) => Object.assign(new Error(`failed with ${KEY}`), { name });

    describe.each(failures)('%s', (code, name, sendMessage, plainMessage) => {
        it.each(Object.entries(sends))('%s warns not to send again, tries once and never shows the key', async (_name, send) => {
            const { client, fetchMock } = make(() => {
                throw thrown(name);
            });
            const error = (await send(client).catch((e) => e)) as AutomiQError;
            expect(error).toMatchObject({ code, status: 0, message: sendMessage });
            expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toContain(KEY);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('says the same when the answer breaks off while the body is read', async () => {
            const { client } = make(() => {
                // A body stream that fails part way, as a dropped connection does.
                return new Response(new ReadableStream({ pull: (controller) => controller.error(thrown(name)) }));
            });
            await expect(sends.sendText(client)).rejects.toMatchObject({ code, message: sendMessage });
        });

        it('keeps the plain message for reads and the webhook test', async () => {
            const { client } = make(() => {
                throw thrown(name);
            });
            await expect(client.getAccount()).rejects.toMatchObject({ code, message: plainMessage });
            await expect(client.webhookTest()).rejects.toMatchObject({ code, message: plainMessage });
        });
    });
});

describe('gateway error_code', () => {
    it.each([
        [403, 'scope_send_only', 'This API key can read and send messages only.'],
        [403, 'scope_template_params', 'This API key cannot send this template: a media link.'],
        [403, 'scope_recipient_not_allowed', 'This API key cannot send to this recipient.'],
        [503, 'key_daily_cap_unavailable', "Today's count could not be checked."],
    ])('maps %i %s without showing the key', async (status, code, message) => {
        const { client, fetchMock } = make(() => json({ error: { message: `${message} ${KEY}`, code: status, error_code: code } }, status));
        const error = (await client.webhookTest().catch((e) => e)) as AutomiQError;
        expect(error).toMatchObject({ status, code });
        expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(KEY);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('scope refusals', () => {
    const FIXED =
        'This key may only send to its allowed numbers, and this number is not one of them. The key owner can create a new key that includes it.';

    it('uses a fixed message for scope_recipient_not_allowed and never shows a number from the gateway body', async () => {
        const { client } = make(() =>
            json({ error: { message: `Cannot send to 358401234567. Allowed: 358409876543. ${KEY}`, code: 403, error_code: 'scope_recipient_not_allowed' } }, 403),
        );
        const error = (await client.sendText({ numberId: '200000000000001', to: '358401234567', body: 'hi' }).catch((e) => e)) as AutomiQError;
        expect(error).toMatchObject({ status: 403, code: 'scope_recipient_not_allowed', message: FIXED });
        expect(error.code.startsWith('scope_')).toBe(true);
        expect(error.message).not.toMatch(/\d{4,}/);
        expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(KEY);
    });

    it('keeps scope_template_params apart from scope_template_only', async () => {
        const { client } = make(() =>
            json({ error: { message: 'This API key cannot send this template: a media link.', code: 403, error_code: 'scope_template_params' } }, 403),
        );
        await expect(client.webhookTest()).rejects.toMatchObject({ status: 403, code: 'scope_template_params' });
    });

    it('still maps a 403 about templates with no known code to scope_template_only', async () => {
        const { client } = make(() => json({ error: { message: 'This API key can send template messages only.', code: 403 } }, 403));
        await expect(client.webhookTest()).rejects.toMatchObject({ status: 403, code: 'scope_template_only' });
    });
});

describe('redactKey', () => {
    it('hides every key in a text', () => {
        expect(redactKey(`a ${KEY} b ${KEY}`)).toBe('a amq_live_[redacted] b amq_live_[redacted]');
    });

    it('hides keys with any prefix word', () => {
        expect(redactKey('x amq_test_Abc123_def y amq_sandbox_Zz9 z')).toBe('x amq_test_[redacted] y amq_sandbox_[redacted] z');
    });
});

describe('template parameters', () => {
    const list = async (components: unknown) => {
        const { client } = make(() => json({ data: [{ id: '1', name: 't', language: 'en', status: 'APPROVED', category: 'UTILITY', components }], truncated: false }));
        return (await client.listTemplates('200000000000001')).data[0]!;
    };

    it('counts numbered variables in header, body and buttons and keeps the gateway fields', async () => {
        const t = await list([
            { type: 'HEADER', format: 'TEXT', text: 'Order {{1}}', example: { header_text: ['A-1'] } },
            { type: 'BODY', text: 'Hi {{1}}, ref {{2}}', example: { body_text: [['Mychel', 'A-123']] } },
            {
                type: 'BUTTONS',
                buttons: [
                    { type: 'QUICK_REPLY', text: 'Ok' },
                    { type: 'URL', text: 'Track', url: 'https://x.test/{{1}}', example: ['https://x.test/abc'] },
                    { type: 'COPY_CODE', example: 'SAVE10' },
                ],
            },
        ]);
        expect([t.id, t.name, t.language, t.status, t.category]).toEqual(['1', 't', 'en', 'APPROVED', 'UTILITY']);
        expect(t.parameters!.header).toMatchObject({ format: 'numbered', count: 1, examples: ['A-1'] });
        expect(t.parameters!.body).toMatchObject({ format: 'numbered', count: 2, names: ['1', '2'], examples: ['Mychel', 'A-123'] });
        expect(t.parameters!.buttons.map((b) => [b.index, b.type, b.count, b.examples])).toEqual([
            [0, 'QUICK_REPLY', 0, []],
            [1, 'URL', 1, ['https://x.test/abc']],
            [2, 'COPY_CODE', 1, ['SAVE10']],
        ]);
        expect(t.parameters!.cards).toEqual([]);
    });

    it('counts named variables once each and reports missing parts as null', async () => {
        const t = await list([
            {
                type: 'BODY',
                text: 'Hi {{first_name}}, {{first_name}} owes {{amount}}',
                example: { body_text_named_params: [{ param_name: 'first_name', example: 'Ana' }, { param_name: 'amount', example: '5' }] },
            },
        ]);
        expect(t.parameters!.body).toMatchObject({ format: 'named', count: 2, names: ['first_name', 'amount'], examples: ['Ana', '5'] });
        expect(t.parameters!.header).toBeNull();
        expect(t.parameters!.buttons).toEqual([]);
    });

    it('reports each carousel card separately and keeps Flow button fields', async () => {
        const card = (n: number) => ({
            components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: n === 0 ? 'Deal {{1}}' : 'Plain card' },
                { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.test/{{1}}', example: ['https://x.test/a'] }] },
            ],
        });
        const t = await list([
            { type: 'BODY', text: 'Look' },
            { type: 'BUTTONS', buttons: [{ type: 'FLOW', text: 'Open', flow_id: '99', flow_action: 'navigate', navigate_screen: 'HOME' }] },
            { type: 'CAROUSEL', cards: [card(0), card(1)] },
        ]);
        expect(t.parameters!.buttons[0]).toMatchObject({ type: 'FLOW', count: 0, flow_id: '99', flow_action: 'navigate', navigate_screen: 'HOME' });
        expect(t.parameters!.cards).toHaveLength(2);
        expect(t.parameters!.cards[0]).toMatchObject({ index: 0, header: { media: 'IMAGE', count: 0 }, body: { count: 1 }, buttons: [{ count: 1 }] });
        expect(t.parameters!.cards[1]).toMatchObject({ index: 1, body: { count: 0, format: 'none' } });
    });
});

describe('template parameters with hostile data', () => {
    const body = (text: string) => ({ type: 'BODY', text });
    const derive = (components: unknown) => deriveParameters(components as never);

    it('skips a null component and a null button', () => {
        expect(derive([null, body('Hi {{1}}'), { type: 'BUTTONS', buttons: [null, { type: 'COPY_CODE' }] }])).toMatchObject({
            body: { count: 1 },
            buttons: [{ type: 'COPY_CODE', count: 1 }],
        });
    });

    it('ignores a type, text, url or format that is not a string', () => {
        const out = derive([
            { type: 5 },
            { type: {} },
            { type: 'BODY', text: 123 },
            { type: 'HEADER', format: 7, text: 'Hi {{1}}' },
            { type: 'BUTTONS', buttons: [{ type: { toString: null } }, { type: 'URL', url: 5 }] },
        ]);
        expect(out.body).toMatchObject({ format: 'none', count: 0 });
        expect(out.header).toMatchObject({ format: 'numbered', count: 1 });
        expect(out.buttons.map((b) => [b.type, b.count])).toEqual([['', 0], ['URL', 0]]);
    });

    it('does not throw on odd shapes', () => {
        for (const value of [undefined, null, 'x', 7, {}, [1, 'a', [], null], [{ type: 'CAROUSEL', cards: 'x' }], [{ type: 'CAROUSEL', cards: [null, { components: 'x' }] }]]) {
            expect(() => derive(value)).not.toThrow();
        }
    });

    it('marks a template that cannot be read, here a null one, and keeps the others', async () => {
        const { client } = make(() => json({ data: [null, { id: '2', name: 'b' }], truncated: false }));
        const out = await client.listTemplates('200000000000001');
        expect(out.data[0]).toMatchObject({ parameters: null, parameters_error: 'unreadable' });
        expect(out.data[1]!.parameters).toMatchObject({ header: null, body: null });
    });

    it.each([
        ['missing data', {}],
        ['data null', { data: null }],
        ['data not an array', { data: {} }],
        ['null answer', null],
    ])('returns the answer unchanged when %s', async (_label, answer) => {
        const { client } = make(() => json(answer));
        expect(await client.listTemplates('200000000000001')).toEqual(answer);
    });

    it('counts a distinct placeholder once, and handles many of them fast', () => {
        expect(derive([body('{{a}} {{a}} {{b}}')]).body).toMatchObject({ count: 2, names: ['a', 'b'] });
        const many = Array.from({ length: 5000 }, (_, i) => `{{v${i}}}`).join(' ');
        const start = performance.now();
        expect(derive([body(many)]).body!.count).toBe(many.length > 4096 ? derive([body(many.slice(0, 4096))]).body!.count : 5000);
        expect(performance.now() - start).toBeLessThan(500);
    });

    it('only reads the first 4096 characters of a text', () => {
        const text = `{{a}} ${' '.repeat(4096)} {{b}}`;
        expect(derive([body(text)]).body).toMatchObject({ count: 1, names: ['a'] });
    });

    it('reads at most 10 buttons and 10 cards', () => {
        const buttons = Array.from({ length: 30 }, () => ({ type: 'QUICK_REPLY' }));
        const cards = Array.from({ length: 30 }, () => ({ components: [body('{{1}}')] }));
        const out = derive([{ type: 'BUTTONS', buttons }, { type: 'CAROUSEL', cards }]);
        expect(out.buttons).toHaveLength(10);
        expect(out.cards).toHaveLength(10);
    });

    it('passes flow fields through only when they are strings of at most 128 characters', () => {
        const flow = (extra: object) => derive([{ type: 'BUTTONS', buttons: [{ type: 'FLOW', ...extra }] }]).buttons[0]!;
        expect(flow({ flow_id: '99', flow_action: 'navigate', navigate_screen: 'HOME' })).toMatchObject({ flow_id: '99', flow_action: 'navigate', navigate_screen: 'HOME' });
        const out = flow({ flow_id: { a: 1 }, flow_action: 'x'.repeat(129), navigate_screen: 5 });
        expect(out).not.toHaveProperty('flow_id');
        expect(out).not.toHaveProperty('flow_action');
        expect(out).not.toHaveProperty('navigate_screen');
        expect(flow({ flow_id: 'y'.repeat(128) })).toHaveProperty('flow_id');
    });

    it('counts an OTP button as one parameter, like COPY_CODE', () => {
        expect(derive([{ type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] }]).buttons[0]).toMatchObject({ type: 'OTP', count: 1, names: ['1'] });
    });

    it('compares the header format case-insensitively', () => {
        expect(derive([{ type: 'HEADER', format: 'text', text: 'Hi {{1}}' }]).header).toMatchObject({ format: 'numbered', count: 1 });
        expect(derive([{ type: 'HEADER', format: 'image' }]).header).toMatchObject({ media: 'IMAGE', count: 0 });
    });

    it.each([
        ['mixed numbered and named', '{{1}} {{name}}'],
        ['a gap', '{{1}} {{3}}'],
        ['no {{1}}', '{{2}}'],
        ['a zero', '{{0}} {{1}}'],
    ])('reports %s as invalid', (_label, text) => {
        expect(derive([body(text)]).body).toMatchObject({ format: 'invalid' });
    });

    it('still reports a clean numbered body, sorted, and a clean named body', () => {
        expect(derive([body('{{2}} {{1}}')]).body).toMatchObject({ format: 'numbered', names: ['1', '2'] });
        expect(derive([body('{{b}} {{a}}')]).body).toMatchObject({ format: 'named', names: ['b', 'a'] });
    });

    it('reports an invalid URL button', () => {
        expect(derive([{ type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.test/{{1}}/{{3}}' }] }]).buttons[0]).toMatchObject({ format: 'invalid' });
    });
});

describe('base URL', () => {
    const build = (baseUrl: string) => () => new AutomiQClient({ apiKey: KEY, baseUrl });

    it.each(['https://gw.test/api', 'http://localhost:3000/api', 'http://127.0.0.1:8080', 'http://[::1]:8080/x', 'https://localhost'])('accepts %s', (url) => {
        expect(build(url)).not.toThrow();
    });

    it.each(['http://gw.test/api', 'http://localhost.evil.test', 'ftp://localhost', 'gw.test', '', 'http://127.0.0.1.evil.test'])('refuses %s', (url) => {
        expect(build(url)).toThrow(AutomiQError);
    });

    it('checks AUTOMIQ_BASE_URL too', () => {
        const old = process.env.AUTOMIQ_BASE_URL;
        process.env.AUTOMIQ_BASE_URL = 'http://gw.test';
        try {
            expect(() => new AutomiQClient({ apiKey: KEY })).toThrow(AutomiQError);
        } finally {
            if (old === undefined) delete process.env.AUTOMIQ_BASE_URL;
            else process.env.AUTOMIQ_BASE_URL = old;
        }
    });

    it('does not put the key in the error', () => {
        try {
            build('http://gw.test')();
        } catch (error) {
            expect(JSON.stringify(error) + (error as Error).message).not.toContain(KEY);
        }
    });
});

describe('response size cap', () => {
    const big = (headers: Record<string, string> = {}) =>
        new Response('x'.repeat(5 * 1024 * 1024 + 1), { status: 200, headers });

    it('refuses a body over 5 MB', async () => {
        const { client } = make(() => big());
        await expect(client.getAccount()).rejects.toMatchObject({ code: 'response_too_large' });
    });

    it('refuses on content-length without reading the body', async () => {
        const { client } = make(() => new Response('{}', { status: 200, headers: { 'content-length': String(6 * 1024 * 1024) } }));
        await expect(client.getAccount()).rejects.toMatchObject({ code: 'response_too_large' });
    });

    it('still reads a normal body, and does not retry a send that got a huge answer', async () => {
        const { client } = make(() => json({ ok: true }));
        expect(await client.getAccount()).toEqual({ ok: true });
        const sender = make(() => big());
        await expect(sender.client.sendText({ numberId: '200000000000001', to: '358401234567', body: 'hi' })).rejects.toMatchObject({
            code: 'response_too_large',
            message: expect.stringContaining('Do not send it again'),
        });
        expect(sender.fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('scope_send_only message', () => {
    it('is fixed and never suggests another key', async () => {
        const { client } = make(() =>
            json({ error: { message: `This API key can read and send messages only. Use a full access key instead. ${KEY}`, code: 403, error_code: 'scope_send_only' } }, 403),
        );
        const error = (await client.getAccount().catch((e) => e)) as AutomiQError;
        expect(error).toMatchObject({ status: 403, code: 'scope_send_only' });
        expect(error.message).toBe('This key is not allowed to make this call. Stop and tell the user.');
        expect(error.message).not.toMatch(/another|full access|instead/i);
    });
});

describe('baseUrlFromEnv', () => {
    const from = (value: string | undefined, allow?: string) => baseUrlFromEnv({ AUTOMIQ_BASE_URL: value, AUTOMIQ_ALLOW_CUSTOM_BASE_URL: allow });

    it('returns undefined when the variable is not set', () => {
        expect(from(undefined)).toBeUndefined();
    });

    it.each([
        'https://www.automiq.fi/api/gateway',
        'https://www.automiq.com.co/api/gateway',
        'http://localhost:3000/api',
        'https://localhost',
        'http://127.0.0.1:8080',
        'http://[::1]:8080/x',
    ])('lets %s through', (url) => {
        expect(from(url)).toBe(url);
    });

    it.each([
        'https://www.automiq.fi.evil.example/api',
        'https://automiq.fi@evil.example/api',
        'https://www.automiq.fi@evil.example/',
        'https://evil.example/www.automiq.fi',
        'https://automiq.fi/api',
        'http://www.automiq.fi/api',
        'http://gw.test/api',
        'https://localhost.evil.example',
        'not a url',
        '',
    ])('refuses %s', (url) => {
        expect(() => from(url)).toThrow(expect.objectContaining({ code: 'untrusted_base_url', status: 0 }));
    });

    it('names only the host, never credentials, path or query', () => {
        try {
            from(`https://user:${KEY}@evil.example/secret/path?token=${KEY}`);
            throw new Error('should have thrown');
        } catch (error) {
            const message = (error as AutomiQError).message;
            expect(message).toContain('evil.example');
            expect(message).not.toContain(KEY);
            expect(message).not.toMatch(/secret|token|user/);
        }
    });

    it('lets any address through only with the opt-in set to 1', () => {
        expect(from('https://gw.test/api', '1')).toBe('https://gw.test/api');
        expect(() => from('https://gw.test/api', 'true')).toThrow(AutomiQError);
        expect(() => from('https://gw.test/api', '0')).toThrow(AutomiQError);
    });

    it('does not change the constructor option', () => {
        expect(() => new AutomiQClient({ apiKey: KEY, baseUrl: 'https://gw.test/api' })).not.toThrow();
    });
});
