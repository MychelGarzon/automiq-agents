import { AutomiQError, baseUrlFromEnv } from '@automiq/client';

export type Startup = { ok: true; apiKey: string; baseUrl: string | undefined } | { ok: false; message: string };

/** Reads the key and the optional base URL from the environment. The message is one fixed line and never holds the key. */
export function startupFromEnv(env: Record<string, string | undefined>): Startup {
    const apiKey = env.AUTOMIQ_API_KEY?.trim();
    if (!apiKey) {
        return { ok: false, message: 'automiq-mcp: AUTOMIQ_API_KEY is not set. Create a key in the AutomiQ portal and set it in the environment.' };
    }
    try {
        return { ok: true, apiKey, baseUrl: baseUrlFromEnv(env) };
    } catch (error) {
        if (error instanceof AutomiQError) return { ok: false, message: `automiq-mcp: ${error.message}` };
        return { ok: false, message: 'automiq-mcp: could not start.' };
    }
}
