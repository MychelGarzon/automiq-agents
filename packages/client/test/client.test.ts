import { describe, expect, it, vi } from 'vitest';
import { AutomiQClient, AutomiQError, redactKey } from '../src/index.js';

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
                const response = new Response('{}');
                Object.defineProperty(response, 'text', { value: () => Promise.reject(thrown(name)) });
                return response;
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
        [503, 'key_daily_cap_unavailable', "Today's count could not be checked."],
    ])('maps %i %s without showing the key', async (status, code, message) => {
        const { client, fetchMock } = make(() => json({ error: { message: `${message} ${KEY}`, code: status, error_code: code } }, status));
        const error = (await client.webhookTest().catch((e) => e)) as AutomiQError;
        expect(error).toMatchObject({ status, code });
        expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(KEY);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('redactKey', () => {
    it('hides every key in a text', () => {
        expect(redactKey(`a ${KEY} b ${KEY}`)).toBe('a amq_live_[redacted] b amq_live_[redacted]');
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
        expect(t.parameters.header).toMatchObject({ format: 'numbered', count: 1, examples: ['A-1'] });
        expect(t.parameters.body).toMatchObject({ format: 'numbered', count: 2, names: ['1', '2'], examples: ['Mychel', 'A-123'] });
        expect(t.parameters.buttons.map((b) => [b.index, b.type, b.count, b.examples])).toEqual([
            [0, 'QUICK_REPLY', 0, []],
            [1, 'URL', 1, ['https://x.test/abc']],
            [2, 'COPY_CODE', 1, ['SAVE10']],
        ]);
        expect(t.parameters.cards).toEqual([]);
    });

    it('counts named variables once each and reports missing parts as null', async () => {
        const t = await list([
            {
                type: 'BODY',
                text: 'Hi {{first_name}}, {{first_name}} owes {{amount}}',
                example: { body_text_named_params: [{ param_name: 'first_name', example: 'Ana' }, { param_name: 'amount', example: '5' }] },
            },
        ]);
        expect(t.parameters.body).toMatchObject({ format: 'named', count: 2, names: ['first_name', 'amount'], examples: ['Ana', '5'] });
        expect(t.parameters.header).toBeNull();
        expect(t.parameters.buttons).toEqual([]);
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
        expect(t.parameters.buttons[0]).toMatchObject({ type: 'FLOW', count: 0, flow_id: '99', flow_action: 'navigate', navigate_screen: 'HOME' });
        expect(t.parameters.cards).toHaveLength(2);
        expect(t.parameters.cards[0]).toMatchObject({ index: 0, header: { media: 'IMAGE', count: 0 }, body: { count: 1 }, buttons: [{ count: 1 }] });
        expect(t.parameters.cards[1]).toMatchObject({ index: 1, body: { count: 0, format: 'none' } });
    });
});
