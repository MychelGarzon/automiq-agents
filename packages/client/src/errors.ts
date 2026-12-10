/** An error answered by the gateway, or raised before a call is made. Never holds the API key. */
export class AutomiQError extends Error {
    /** HTTP status, or 0 when the call was never sent or never answered. */
    readonly status: number;
    /** A short machine code such as `scope_read_only`, `scope_send_only`, `scope_template_only`, `scope_template_params`, `scope_recipient_not_allowed`, `key_daily_cap`, `key_daily_cap_unavailable` or `invalid_input`. */
    readonly code: string;
    /** Seconds to wait before retrying, when the gateway sent Retry-After. */
    readonly retryAfterSeconds?: number;

    constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
        super(message);
        this.name = 'AutomiQError';
        this.status = status;
        this.code = code;
        if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
    }
}
