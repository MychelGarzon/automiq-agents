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
    /** Trimmed components as the gateway lists them. Absent on older gateways. */
    components?: ListedComponent[];
}

/** A template as listTemplates returns it: the gateway fields, unchanged, plus the derived parameters. */
export interface ListedTemplate extends Template {
    /** null, with parameters_error, when this template's components could not be read. */
    parameters: TemplateParameters | null;
    parameters_error?: 'unreadable';
}

export interface ListedButton {
    type: string;
    text?: string;
    url?: string;
    phone_number?: string;
    /** A string for COPY_CODE, a list for URL buttons. */
    example?: string | string[];
    flow_id?: string;
    flow_action?: string;
    navigate_screen?: string;
}

export interface ListedComponentExample {
    header_text?: string[];
    header_text_named_params?: { param_name: string; example: string }[];
    body_text?: string[][];
    body_text_named_params?: { param_name: string; example: string }[];
    header_handle?: string[];
}

export interface ListedComponent {
    type: string;
    format?: string;
    text?: string;
    example?: ListedComponentExample;
    buttons?: ListedButton[];
    /** Carousel cards, up to 10, each with its own header, body and buttons. */
    cards?: { components: ListedComponent[] }[];
}

/** Variables in one part of a template. names are "1", "2" for numbered or "first_name" for named. */
export interface ParameterSlot {
    /** invalid: numbered and named mixed, or numbered with a gap. Do not send; ask the user. */
    format: 'numbered' | 'named' | 'invalid' | 'none';
    count: number;
    names: string[];
    /** Example values in the same order as names; an empty string when the gateway gave none. */
    examples: string[];
}

export interface ButtonParameters {
    index: number;
    type: string;
    /** Only set to invalid, when a URL has mixed or gapped placeholders. */
    format?: 'invalid';
    count: number;
    names: string[];
    examples: string[];
    flow_id?: string;
    flow_action?: string;
    navigate_screen?: string;
}

export interface CardParameters {
    index: number;
    header: (ParameterSlot & { media?: string }) | null;
    body: ParameterSlot | null;
    buttons: ButtonParameters[];
}

/** header and body are null when the template has no such component. */
export interface TemplateParameters {
    header: (ParameterSlot & { media?: string }) | null;
    body: ParameterSlot | null;
    buttons: ButtonParameters[];
    cards: CardParameters[];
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
    /** Optional when the account has exactly one number. */
    numberId?: string;
    /** Recipient in international format, digits only, no plus. */
    to: string;
    template: string;
    /** Template language code, for example `en` or `fi`. */
    language: string;
    components?: TemplateComponent[];
}

export interface SendTextInput {
    /** Optional when the account has exactly one number. */
    numberId?: string;
    to: string;
    body: string;
}
