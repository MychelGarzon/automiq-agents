import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AutomiQClient } from '@automiq/client';
import { createServer, SERVER_VERSION, TOOL_NAMES } from '../src/index.js';

const KEY = 'amq_live_TestKey1234567890abcdefghijklmnopqrstuv';
const NUMBER = '200000000000001';

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function connect(handler: (url: URL, init: RequestInit) => Response) {
    const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => handler(new URL(String(input)), init ?? {}));
    const gateway = new AutomiQClient({ apiKey: KEY, baseUrl: 'https://gw.test/api/gateway', fetch: fetchMock as unknown as typeof fetch });
    const server = createServer(gateway);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(a), client.connect(b)]);
    return { client, fetchMock };
}

type Content = { type: string; text: string }[];
const textOf = (result: unknown) => ((result as { content: Content }).content[0] as { text: string }).text;

describe('server version', () => {
    it('matches the package version', async () => {
        const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
        expect(SERVER_VERSION).toBe(pkg.version);
        const { client } = await connect(() => json({}));
        expect(client.getServerVersion()?.version).toBe(pkg.version);
    });
});

describe('tool list', () => {
    it('lists every tool with a description and the right annotations', async () => {
        const { client } = await connect(() => json({}));
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());

        const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
        for (const tool of tools) expect(tool.description?.length ?? 0).toBeGreaterThan(40);

        for (const name of ['get_account', 'list_numbers', 'get_number', 'list_templates', 'list_deliveries', 'get_delivery', 'webhook_status']) {
            expect(byName[name]!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
        }
        for (const name of ['send_template', 'send_text']) {
            expect(byName[name]!.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true });
            expect(byName[name]!.description).toContain('REAL WHATSAPP MESSAGE');
            expect(byName[name]!.description).toMatch(/stop/i);
            expect(byName[name]!.description).toContain(
                'A send is never retried. After any error, tell the user and let them confirm before sending again. list_deliveries cannot confirm a specific message.',
            );
        }
    });

    it('says webhook_test refuses both read-only and send keys', async () => {
        const { client } = await connect(() => json({}));
        const { tools } = await client.listTools();
        const description = tools.find((t) => t.name === 'webhook_test')!.description;
        expect(description).toContain('read-only key');
        expect(description).toContain('send key');
        expect(description).toContain('refused');
    });
});

describe('template parameters', () => {
    it('tells the agent to list templates first and returns parameters', async () => {
        const { client } = await connect(() =>
            json({ data: [{ id: '1', name: 't', language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}' }] }], truncated: false }),
        );
        const { tools } = await client.listTools();
        const send = tools.find((t) => t.name === 'send_template')!;
        expect(send.description).toContain('Call list_templates before send_template');
        expect(send.description).toContain('parameters field');
        const out = JSON.parse(textOf(await client.callTool({ name: 'list_templates', arguments: { number_id: NUMBER } })));
        expect(out.data[0].parameters.body.count).toBe(1);
        expect(out.data[0].status).toBe('APPROVED');
    });
});

describe('calls', () => {
    it('returns compact JSON from a read tool', async () => {
        const { client, fetchMock } = await connect(() => json({ data: [{ phone_number_id: NUMBER, waba_id: '1', display_phone_number: '+358 40' }] }));
        const result = await client.callTool({ name: 'list_numbers', arguments: {} });
        expect(result.isError).toBeFalsy();
        expect(JSON.parse(textOf(result))).toEqual([{ phone_number_id: NUMBER, waba_id: '1', display_phone_number: '+358 40' }]);
        expect(String(fetchMock.mock.calls[0]![0])).toBe('https://gw.test/api/gateway/numbers');
    });

    it('sends a template when the input is valid', async () => {
        const { client, fetchMock } = await connect(() => json({ messages: [{ id: 'wamid.1' }] }));
        const result = await client.callTool({
            name: 'send_template',
            arguments: { number_id: NUMBER, to: '358401234567', template: 'order_update', language: 'fi' },
        });
        expect(result.isError).toBeFalsy();
        expect(String(fetchMock.mock.calls[0]![0])).toContain(`/whatsapp/v26.0/${NUMBER}/messages`);
    });

    it('refuses invalid phone formats before any API call', async () => {
        const { client, fetchMock } = await connect(() => json({}));
        for (const to of ['+358401234567', '0401234567', '358 40 123', 'abc']) {
            const result = await client.callTool({ name: 'send_text', arguments: { number_id: NUMBER, to, body: 'hi' } }).catch((e) => e);
            const refused = result instanceof Error || (result as { isError?: boolean }).isError === true;
            expect(refused).toBe(true);
        }
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses oversized input without calling the gateway', async () => {
        const { client, fetchMock } = await connect(() => json({}));
        const components = Array.from({ length: 300 }, () => ({ type: 'body', parameters: [{ type: 'text', text: 'x' }] }));
        const result = await client
            .callTool({ name: 'send_template', arguments: { number_id: NUMBER, to: '358401234567', template: 't', language: 'en', components } })
            .catch((e) => e);
        const refused = result instanceof Error || (result as { isError?: boolean }).isError === true;
        expect(refused).toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('tells the agent to stop on a refused send, without the raw body or the key', async () => {
        const { client } = await connect(() =>
            json({ error: { message: `This key is read-only. ${KEY}`, type: 'AutomiQGatewayError', code: 403 } }, 403),
        );
        const result = await client.callTool({
            name: 'send_template',
            arguments: { number_id: NUMBER, to: '358401234567', template: 'order_update', language: 'fi' },
        });
        expect(result.isError).toBe(true);
        const text = textOf(result);
        expect(text).toContain('scope_read_only');
        expect(text).toMatch(/Stop and tell the user/);
        expect(text).not.toContain(KEY);
    });

    it('includes the retry time on a 429', async () => {
        const { client } = await connect(
            () => new Response(JSON.stringify({ error: { message: 'Daily send limit reached.', code: 429 } }), { status: 429, headers: { 'Retry-After': '600', 'Content-Type': 'application/json' } }),
        );
        const result = await client.callTool({ name: 'send_text', arguments: { number_id: NUMBER, to: '358401234567', body: 'hi' } });
        expect(textOf(result)).toMatch(/key_daily_cap/);
        expect(textOf(result)).toMatch(/600 seconds/);
    });

    const send = { name: 'send_template', arguments: { number_id: NUMBER, to: '358401234567', template: 't', language: 'en' } };

    it('passes on the warning when a send gets no answer', async () => {
        const { client, fetchMock } = await connect(() => {
            throw Object.assign(new Error(`slow ${KEY}`), { name: 'TimeoutError' });
        });
        const text = textOf(await client.callTool(send));
        expect(text).toBe(
            'Error timeout: The gateway did not answer in time. The message may still have been sent. Do not send it again. Tell the user and let them confirm whether it arrived.',
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('says what a send-only key can do on scope_send_only', async () => {
        const { client } = await connect(() =>
            json({ error: { message: `This API key can read and send messages only. ${KEY}`, code: 403, error_code: 'scope_send_only' } }, 403),
        );
        const result = await client.callTool({ name: 'webhook_test', arguments: {} });
        expect(result.isError).toBe(true);
        const text = textOf(result);
        expect(text).toBe('Error scope_send_only (HTTP 403): This key is not allowed to make this call. Stop and tell the user.');
        expect(text).not.toContain(KEY);
    });

    it.each([
        ['without', {}],
        ['with', { 'Retry-After': '30' }],
    ])('does not invite a retry on key_daily_cap_unavailable %s a retry header', async (_label, headers) => {
        const { client, fetchMock } = await connect(
            () =>
                new Response(JSON.stringify({ error: { message: `Count not checked. ${KEY}`, code: 503, error_code: 'key_daily_cap_unavailable' } }), {
                    status: 503,
                    headers: { 'Content-Type': 'application/json', ...headers },
                }),
        );
        const text = textOf(await client.callTool(send));
        expect(text).toContain('key_daily_cap_unavailable (HTTP 503)');
        expect(text).toContain('Stop and tell the user to try again later. Do not retry in a loop.');
        expect(text).not.toMatch(/Retry after/);
        expect(text).not.toContain(KEY);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('works with a client resolved per call', async () => {
        const fetchMock = vi.fn(async () => json({ data: [] }));
        const make = () => new AutomiQClient({ apiKey: KEY, baseUrl: 'https://gw.test/api/gateway', fetch: fetchMock as unknown as typeof fetch });
        const server = createServer(make);
        const [a, b] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'test', version: '1.0.0' });
        await Promise.all([server.connect(a), client.connect(b)]);
        const result = await client.callTool({ name: 'list_numbers', arguments: {} });
        expect(result.isError).toBeFalsy();
    });
});
