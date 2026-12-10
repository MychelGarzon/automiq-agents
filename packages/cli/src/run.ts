import { parseArgs } from 'node:util';
import { AutomiQClient, AutomiQError, baseUrlFromEnv } from '@automiq/client';

export interface Io {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
}

export interface RunOptions {
    env?: Record<string, string | undefined>;
    io?: Io;
    /** Builds the client. Tests pass one that uses a fake fetch. */
    makeClient?: (apiKey: string, baseUrl?: string) => AutomiQClient;
}

export const USAGE = `automiq: command line for the AutomiQ WhatsApp gateway

Usage: automiq <command> [options]

Set AUTOMIQ_API_KEY in the environment. The key is never taken from an argument.

Read commands
  account                              Account summary and usage
  numbers                              List WhatsApp numbers
  number [--number <id>]               One number: status, quality, limit tier
  templates [--number <id>]            List message templates, with a parameters field (variables per header, body, button and carousel card)
  deliveries [--status failed] [--number <id>] [--limit n] [--before <cursor>]
  delivery <id>                        One webhook delivery
  webhook status                       Whether a webhook is set up

Commands that act
  webhook test                         Send a test ping to your own webhook
  send-template [--number <id>] --to <phone> --template <name> --language <code> [--components <json>]
  send-text [--number <id>] --to <phone> --body <text>

Options
  --number <id>                        Optional when the account has exactly one number, which is then used (send commands
                                       print it as sent_from). With none or several numbers it is an error. A given
                                       --number skips the lookup.
  --pretty                             Indented JSON
  --help                               This text

Output is JSON. Exit codes: 0 ok, 1 the gateway refused or failed, 2 usage error.
Phone numbers are international, digits only, no plus (15555550100).
`;

const OPTIONS = {
    number: { type: 'string' },
    to: { type: 'string' },
    template: { type: 'string' },
    language: { type: 'string' },
    components: { type: 'string' },
    body: { type: 'string' },
    status: { type: 'string' },
    limit: { type: 'string' },
    before: { type: 'string' },
    pretty: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
} as const;

class UsageError extends Error {}

function need(value: string | undefined, flag: string): string {
    if (!value) throw new UsageError(`Missing --${flag}.`);
    return value;
}

/** Runs one command and returns the exit code. Never throws. */
export async function run(argv: string[], options: RunOptions = {}): Promise<number> {
    const env = options.env ?? process.env;
    const io = options.io ?? { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) };

    let parsed;
    try {
        parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    } catch (error) {
        io.stderr(`${(error as Error).message}\n\n${USAGE}`);
        return 2;
    }
    const { values, positionals } = parsed;
    const [command, sub] = positionals;

    if (values.help || !command) {
        io.stdout(USAGE);
        return command || values.help ? 0 : 2;
    }

    try {
        const apiKey = env.AUTOMIQ_API_KEY?.trim();
        if (!apiKey) throw new UsageError('AUTOMIQ_API_KEY is not set.');
        const baseUrl = baseUrlFromEnv(env);
        const client = options.makeClient ? options.makeClient(apiKey, baseUrl) : new AutomiQClient({ apiKey, baseUrl });
        const result = await dispatch(client, command, sub, values);
        io.stdout(`${JSON.stringify(result, null, values.pretty ? 2 : undefined)}\n`);
        return 0;
    } catch (error) {
        if (error instanceof UsageError) {
            io.stderr(`${error.message}\n`);
            return 2;
        }
        if (error instanceof AutomiQError) {
            io.stderr(
                `${JSON.stringify({ error: { code: error.code, status: error.status, message: error.message, retry_after_seconds: error.retryAfterSeconds } })}\n`,
            );
            // A usage-like mistake caught by the client before any call is a usage error.
            return error.code === 'invalid_input' || error.code === 'missing_api_key' || error.code === 'untrusted_base_url' ? 2 : 1;
        }
        io.stderr('{"error":{"code":"unexpected","message":"Unexpected error."}}\n');
        return 1;
    }
}

async function dispatch(
    client: AutomiQClient,
    command: string,
    sub: string | undefined,
    values: Record<string, string | boolean | undefined>,
): Promise<unknown> {
    const str = (name: string) => (typeof values[name] === 'string' ? (values[name] as string) : undefined);

    switch (command) {
        case 'account':
            return client.getAccount();
        case 'numbers':
            return client.listNumbers();
        case 'number':
            return client.getNumber(str('number'));
        case 'templates':
            return client.listTemplates(str('number'));
        case 'deliveries': {
            const status = str('status');
            if (status && !['delivered', 'failed', 'skipped'].includes(status)) {
                throw new UsageError('--status must be delivered, failed or skipped.');
            }
            const limit = str('limit');
            if (limit && !/^\d+$/.test(limit)) throw new UsageError('--limit must be a whole number.');
            return client.listDeliveries({
                status: status as 'delivered' | 'failed' | 'skipped' | undefined,
                numberId: str('number'),
                limit: limit ? Number(limit) : undefined,
                before: str('before'),
            });
        }
        case 'delivery':
            if (!sub) throw new UsageError('Usage: automiq delivery <id>');
            return client.getDelivery(sub);
        case 'webhook':
            if (sub === 'status') return client.webhookStatus();
            if (sub === 'test') return client.webhookTest();
            throw new UsageError('Usage: automiq webhook status|test');
        case 'send-template': {
            let components;
            const raw = str('components');
            if (raw) {
                try {
                    components = JSON.parse(raw);
                } catch {
                    throw new UsageError('--components must be valid JSON.');
                }
                if (!Array.isArray(components)) throw new UsageError('--components must be a JSON array.');
            }
            const to = need(str('to'), 'to');
            const template = need(str('template'), 'template');
            const language = need(str('language'), 'language');
            const number = await client.resolveNumber(str('number'));
            const result = await client.sendTemplate({ numberId: number.phone_number_id, to, template, language, components });
            return { ...result, sent_from: number };
        }
        case 'send-text': {
            const to = need(str('to'), 'to');
            const body = need(str('body'), 'body');
            const number = await client.resolveNumber(str('number'));
            const result = await client.sendText({ numberId: number.phone_number_id, to, body });
            return { ...result, sent_from: number };
        }
        default:
            throw new UsageError(`Unknown command "${command}". Run automiq --help.`);
    }
}
