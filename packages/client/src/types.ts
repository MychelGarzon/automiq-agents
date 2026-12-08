export interface Account {
    client: { id: string; name: string; status: string };
    numbers_count: number;
    usage: { requests_30d: number; messages_30d: number; errors_24h: number };
    last_delivery: { at: string; ok: boolean; status_code: number | null } | null;
    webhook: { configured: boolean };
}

export interface NumberSummary {
    phone_number_id: string;
    waba_id: string;
    display_phone_number: string;
}

export interface NumberDetails extends NumberSummary {
    status: string;
    quality_rating: string | null;
    messaging_limit_tier: string | null;
    connected_at: string;
    last_health_check_at: string | null;
}

export interface Template {
    id: string;
    name: string;
    language: string;
    status: string;
    category: string;
}

export interface Delivery {
    id: number;
    created_at: string;
    event_type: string | null;
    number_id: string | null;
    ok: boolean;
    status_code: number | null;
    error_summary: string | null;
    duration_ms: number | null;
    is_test: boolean;
}

export interface DeliveryPage {
    data: Delivery[];
    next_cursor: string | null;
}

export interface WebhookStatus {
    configured: boolean;
    url_host: string | null;
    test_url_active: boolean;
    test_url_expires_at: string | null;
    last_delivery: { at: string; ok: boolean; status_code: number | null } | null;
}

export interface WebhookTestResult {
    ok: boolean;
    status_code: number | null;
    duration_ms: number;
    delivery_id: number;
}

export interface SendResult {
    messaging_product: string;
    contacts?: { input: string; wa_id: string }[];
    messages?: { id: string }[];
}

export interface TemplateComponent {
    type: string;
    sub_type?: string;
    index?: number | string;
    parameters?: Record<string, unknown>[];
}

export interface ListDeliveriesOptions {
    limit?: number;
    before?: string;
    status?: 'delivered' | 'failed' | 'skipped';
    numberId?: string;
}

export interface SendTemplateInput {
    numberId: string;
    /** Recipient in international format, digits only, no plus. */
    to: string;
    template: string;
    /** Template language code, for example `en` or `fi`. */
    language: string;
    components?: TemplateComponent[];
}

export interface SendTextInput {
    numberId: string;
    to: string;
    body: string;
}
