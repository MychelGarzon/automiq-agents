import { AutomiQError } from './errors.js';
import { deriveParameters } from './parameters.js';
import type {
    Account,
    DeliveryPage,
    Delivery,
    ListDeliveriesOptions,
    NumberDetails,
    NumberSummary,
    SendResult,
    SendTemplateInput,
    SendTextInput,
    ListedTemplate,
    Template,
    WebhookStatus,
    WebhookTestResult,
} from './types.js';

export const DEFAULT_BASE_URL = 'https://www.automiq.fi/api/gateway';
const GRAPH_VERSION = 'v26.0';
const DEFAULT_TIMEOUT_MS = 10_000;
const KEY_PATTERN = /amq_[A-Za-z0-9]+_[A-Za-z0-9_-]+/g;

/** Largest gateway answer that is read. Anything bigger is refused rather than held in memory. */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const PHONE_PATTERN = /^[1-9]\d{6,14}$/;
const ID_PATTERN = /^[1-9]\d{4,30}$/;

// A send that got no answer may still have reached WhatsApp, so these tell the caller not to repeat it.
const SEND_UNCERTAIN = 'Do not send it again. Tell the user and let them confirm whether it arrived.';
const SEND_TIMEOUT_MESSAGE = `The gateway did not answer in time. The message may still have been sent. ${SEND_UNCERTAIN}`;
const SEND_NETWORK_MESSAGE = `Could not reach the gateway. The message may or may not have been sent. ${SEND_UNCERTAIN}`;

/** Codes taken from the gateway's error.error_code, which the status and message alone do not tell apart. */
const GATEWAY_CODES = new Set(['scope_send_only', 'scope_template_params', 'scope_recipient_not_allowed', 'key_daily_cap_unavailable']);

/** Codes whose message is fixed here. The gateway's own text is never shown for them. */
const GATEWAY_MESSAGES = new Map([
    // The gateway's own text for this code suggests using another key, so it is never shown.
    ['scope_send_only', 'This key is not allowed to make this call. Stop and tell the user.'],
    [
        'scope_recipient_not_allowed',
        'This key may only send to its allowed numbers, and this number is not one of them. The key owner can create a new key that includes it.',
    ],
]);

export interface ClientOptions {
    apiKey: string;
    /** Defaults to AUTOMIQ_BASE_URL, then https://www.automiq.fi/api/gateway. */
    baseUrl?: string;
    /** A fetch implementation, for tests. Defaults to the global one. */
    fetch?: typeof fetch;
    /** Per call, in milliseconds. Default 10 000. */
    timeoutMs?: number;
}

interface RequestOptions {
    query?: Record<string, string | number | undefined>;
    body?: unknown;
    /** True for a call that sends a WhatsApp message. */
    sendsMessage?: boolean;
}

const AUTOMIQ_HOSTS = new Set(['www.automiq.fi', 'www.automiq.com.co']);

/**
 * The base URL the CLI and the MCP server take from AUTOMIQ_BASE_URL, or undefined when it is not set.
 * Every request carries the API key, so an address that is not AutomiQ's or this machine's is refused
 * here, and the message names only the host. Setting AUTOMIQ_ALLOW_CUSTOM_BASE_URL=1 lets any other
 * address through (the client still insists on https unless the host is local). The AutomiQClient
 * constructor does not call this: code that passes baseUrl itself is unchanged.
 */
export function baseUrlFromEnv(env: Record<string, string | undefined> = process.env): string | undefined {
    const value = env.AUTOMIQ_BASE_URL;
    if (value === undefined) return undefined;
    if (env.AUTOMIQ_ALLOW_CUSTOM_BASE_URL === '1') return value;

    let url: URL | undefined;
    try {
        url = new URL(value);
    } catch {
        // refused below, with no host to show
    }
    const local = url !== undefined && (url.protocol === 'https:' || url.protocol === 'http:') && LOCAL_HOSTS.has(url.hostname);
    const automiq = url !== undefined && url.protocol === 'https:' && AUTOMIQ_HOSTS.has(url.hostname);
    if (local || automiq) return value;
    throw new AutomiQError(
        0,
        'untrusted_base_url',
        `The base URL is not an AutomiQ address${url?.hostname ? ` (host: ${url.hostname})` : ''}, so no request was made.`,
    );
}

/** Removes anything that looks like an AutomiQ key from text that may reach a log or an agent. */
export function redactKey(text: string): string {
    return text.replace(KEY_PATTERN, (key) => `${key.slice(0, key.indexOf('_', 4) + 1)}[redacted]`);
}

export class AutomiQClient {
    readonly #apiKey: string;
    readonly #baseUrl: string;
    readonly #fetch: typeof fetch;
    readonly #timeoutMs: number;
    /** The account's only number, once a lookup has found it. A failed lookup is never stored. */
    #onlyNumber: NumberSummary | undefined;

    constructor(options: ClientOptions) {
        const apiKey = options.apiKey?.trim();
        if (!apiKey) throw new AutomiQError(0, 'missing_api_key', 'No API key. Set AUTOMIQ_API_KEY.');
        this.#apiKey = apiKey;
        this.#baseUrl = checkedBaseUrl(options.baseUrl ?? process.env.AUTOMIQ_BASE_URL ?? DEFAULT_BASE_URL);
        this.#fetch = options.fetch ?? fetch;
        this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    }

    /** The account summary and 30 day usage counts. */
    getAccount(): Promise<Account> {
        return this.#get('/account');
    }

    async listNumbers(): Promise<NumberSummary[]> {
        const answer = await this.#get<{ data: NumberSummary[] }>('/numbers');
        return answer.data;
    }

    /**
     * The number to use for a call. A given id is used as it is, with no lookup. Without one, the
     * account's numbers are listed: exactly one is used and remembered for this client; none or
     * several is an error, and a number is never picked for the caller.
     */
    resolveNumber(numberId?: string): Promise<{ phone_number_id: string; display_phone_number?: string }> {
        // A bad id throws at once, before any request.
        if (numberId !== undefined) {
            assertId(numberId);
            return Promise.resolve({ phone_number_id: numberId });
        }
        return this.#lookupOnlyNumber();
    }

    async #lookupOnlyNumber(): Promise<NumberSummary> {
        if (this.#onlyNumber) return this.#onlyNumber;

        let numbers: NumberSummary[];
        try {
            numbers = await this.listNumbers();
        } catch (error) {
            if (error instanceof AutomiQError && error.status === 403) {
                throw new AutomiQError(0, 'number_lookup_forbidden', 'This key cannot list the account\'s numbers. Ask the user for the phone_number_id and pass it as number_id.');
            }
            throw error;
        }
        if (!Array.isArray(numbers) || numbers.length === 0) {
            throw new AutomiQError(0, 'no_number', 'The account has no WhatsApp number connected.');
        }
        if (numbers.length > 1) {
            const list = numbers.map((n) => `${n.phone_number_id} (${n.display_phone_number})`).join(', ');
            throw new AutomiQError(0, 'multiple_numbers', `The account has ${numbers.length} WhatsApp numbers: ${list}. Pass number_id, the phone_number_id of the one to use.`);
        }
        this.#onlyNumber = numbers[0]!;
        return this.#onlyNumber;
    }

    getNumber(numberId?: string): Promise<NumberDetails> {
        return this.resolveNumber(numberId).then((n) => this.#get<NumberDetails>(`/numbers/${n.phone_number_id}`));
    }

    listTemplates(numberId?: string): Promise<{ data: ListedTemplate[]; truncated: boolean }> {
        return this.resolveNumber(numberId).then((n) => this.#listTemplates(n.phone_number_id));
    }

    async #listTemplates(numberId: string): Promise<{ data: ListedTemplate[]; truncated: boolean }> {
        const answer = await this.#get<{ data: Template[]; truncated: boolean }>('/templates', { query: { number_id: numberId } });
        // Not the shape this client knows: hand it back as it came rather than guess.
        if (!Array.isArray(answer?.data)) return answer as unknown as { data: ListedTemplate[]; truncated: boolean };
        // Every field the gateway sent stays as it was; parameters is added next to them.
        // One unreadable template must not hide the others.
        return { ...answer, data: answer.data.map(withParameters) };
    }

    listDeliveries(options: ListDeliveriesOptions = {}): Promise<DeliveryPage> {
        if (options.numberId !== undefined) assertId(options.numberId);
        return this.#get('/deliveries', {
            query: { limit: options.limit, before: options.before, status: options.status, number_id: options.numberId },
        });
    }

    getDelivery(id: number | string): Promise<Delivery> {
        const value = String(id);
        if (!/^[1-9]\d{0,18}$/.test(value)) throw invalid('Delivery id must be a positive whole number.');
        return this.#get(`/deliveries/${value}`);
    }

    webhookStatus(): Promise<WebhookStatus> {
        return this.#get('/webhook/status');
    }

    /** Sends the signed test ping to the client's own webhook. Sends no WhatsApp message. */
    webhookTest(): Promise<WebhookTestResult> {
        return this.#send('POST', '/webhook/test');
    }

    /** Sends an approved template. This sends a real WhatsApp message. */
    sendTemplate(input: SendTemplateInput): Promise<SendResult> {
        if (input.numberId !== undefined) assertId(input.numberId);
        assertPhone(input.to);
        if (!input.template?.trim()) throw invalid('Template name is required.');
        if (!input.language?.trim()) throw invalid('Template language is required.');
        return this.resolveNumber(input.numberId).then((n) => this.#sendTemplate(input, n.phone_number_id));
    }

    #sendTemplate(input: SendTemplateInput, numberId: string): Promise<SendResult> {
        return this.#send('POST', `/whatsapp/${GRAPH_VERSION}/${numberId}/messages`, {
            sendsMessage: true,
            body: {
                messaging_product: 'whatsapp',
                to: input.to,
                type: 'template',
                template: {
                    name: input.template,
                    language: { code: input.language },
                    ...(input.components?.length ? { components: input.components } : {}),
                },
            },
        });
    }

    /** Sends a free text message. This sends a real WhatsApp message, and only works inside the 24 hour window. */
    sendText(input: SendTextInput): Promise<SendResult> {
        if (input.numberId !== undefined) assertId(input.numberId);
        assertPhone(input.to);
        if (!input.body?.trim()) throw invalid('Message body is required.');
        if (input.body.length > 4096) throw invalid('Message body is longer than 4096 characters.');
        return this.resolveNumber(input.numberId).then((n) => this.#sendText(input, n.phone_number_id));
    }

    #sendText(input: SendTextInput, numberId: string): Promise<SendResult> {
        return this.#send('POST', `/whatsapp/${GRAPH_VERSION}/${numberId}/messages`, {
            sendsMessage: true,
            body: { messaging_product: 'whatsapp', to: input.to, type: 'text', text: { body: input.body } },
        });
    }

    /** GETs are safe to repeat, so one retry on a 502 or a dropped connection is allowed. */
    async #get<T>(path: string, options: RequestOptions = {}): Promise<T> {
        try {
            return await this.#send<T>('GET', path, options);
        } catch (error) {
            if (error instanceof AutomiQError && (error.status === 502 || error.code === 'network_error')) {
                return this.#send<T>('GET', path, options);
            }
            throw error;
        }
    }

    async #send<T>(method: 'GET' | 'POST', path: string, options: RequestOptions = {}): Promise<T> {
        const url = new URL(this.#baseUrl + path);
        for (const [name, value] of Object.entries(options.query ?? {})) {
            if (value !== undefined && value !== '') url.searchParams.set(name, String(value));
        }

        const headers: Record<string, string> = {
            Authorization: `Bearer ${this.#apiKey}`,
            Accept: 'application/json',
            'User-Agent': '@automiq/client',
        };
        if (options.body !== undefined) headers['Content-Type'] = 'application/json';

        let response: Response;
        let text: string;
        try {
            response = await this.#fetch(url, {
                method,
                headers,
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
                signal: AbortSignal.timeout(this.#timeoutMs),
                redirect: 'error',
            });
            // The timeout also covers the body, so reading it belongs in the same try.
            text = await readCapped(response);
        } catch (error) {
            if (error instanceof RangeError && error.message === 'too_large') {
                // The answer may include a sent message's result, so a send is still reported as uncertain.
                throw new AutomiQError(
                    0,
                    'response_too_large',
                    options.sendsMessage
                        ? `The gateway answer was too large to read. The message may still have been sent. ${SEND_UNCERTAIN}`
                        : 'The gateway answer was too large to read.',
                );
            }
            const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
            throw new AutomiQError(
                0,
                timedOut ? 'timeout' : 'network_error',
                timedOut
                    ? options.sendsMessage
                        ? SEND_TIMEOUT_MESSAGE
                        : 'The gateway did not answer in time.'
                    : options.sendsMessage
                      ? SEND_NETWORK_MESSAGE
                      : 'Could not reach the gateway.',
            );
        }

        if (response.ok) {
            try {
                return JSON.parse(text) as T;
            } catch {
                throw new AutomiQError(response.status, 'bad_response', 'The gateway answered with something that is not JSON.');
            }
        }
        throw toError(response, text);
    }
}

/** The API key travels in every request, so the base URL must be https unless it is this machine. */
function checkedBaseUrl(value: string): string {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new AutomiQError(0, 'invalid_base_url', 'The base URL is not a valid URL.');
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
        throw new AutomiQError(0, 'invalid_base_url', 'The base URL must use https, unless the host is localhost, 127.0.0.1 or [::1].');
    }
    return value.replace(/\/+$/, '');
}

async function readCapped(response: Response): Promise<string> {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        throw new RangeError('too_large');
    }
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new RangeError('too_large');
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
}

function withParameters(template: Template): ListedTemplate {
    try {
        return { ...template, parameters: deriveParameters(template.components) };
    } catch {
        return { ...template, parameters: null, parameters_error: 'unreadable' };
    }
}

function invalid(message: string): AutomiQError {
    return new AutomiQError(0, 'invalid_input', message);
}

function assertId(value: string): void {
    if (!ID_PATTERN.test(value ?? '')) throw invalid('A phone number id is digits only, as listed by listNumbers.');
}

function assertPhone(value: string): void {
    if (!PHONE_PATTERN.test(value ?? '')) {
        throw invalid('Recipient must be in international format with digits only and no plus, for example 15555550100.');
    }
}

/** Turns a gateway or Meta error body into a short, readable error. Never returns the raw body. */
function toError(response: Response, text: string): AutomiQError {
    let message = '';
    let upstreamCode = '';
    let gatewayCode = '';
    try {
        const parsed = JSON.parse(text) as { error?: { message?: unknown; code?: unknown; error_code?: unknown } };
        if (typeof parsed.error?.message === 'string') message = parsed.error.message;
        if (parsed.error?.code !== undefined) upstreamCode = String(parsed.error.code);
        if (typeof parsed.error?.error_code === 'string') gatewayCode = parsed.error.error_code;
    } catch {
        // not JSON: fall back to the status text below
    }
    message = redactKey(message || response.statusText || 'The gateway refused the call.').slice(0, 500);
    message = GATEWAY_MESSAGES.get(gatewayCode) ?? message;

    const retryAfter = Number(response.headers.get('retry-after'));
    const retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
    return new AutomiQError(response.status, GATEWAY_CODES.has(gatewayCode) ? gatewayCode : codeFor(response.status, message, upstreamCode), message, retryAfterSeconds);
}

function codeFor(status: number, message: string, upstreamCode: string): string {
    const lower = message.toLowerCase();
    if (status === 401) return 'invalid_key';
    if (status === 429) return lower.includes('daily') ? 'key_daily_cap' : 'rate_limited';
    if (status === 403) {
        if (lower.includes('read-only') || lower.includes('read only')) return 'scope_read_only';
        if (lower.includes('template')) return 'scope_template_only';
        if (lower.includes('suspended')) return 'client_suspended';
        return 'forbidden';
    }
    if (status === 404) return 'not_found';
    if (status === 502) return 'upstream_unavailable';
    return upstreamCode ? `http_${status}_${upstreamCode}` : `http_${status}`;
}
