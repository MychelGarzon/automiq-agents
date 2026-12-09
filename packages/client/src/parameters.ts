import type {
    ButtonParameters,
    CardParameters,
    ListedButton,
    ListedComponent,
    ParameterSlot,
    TemplateParameters,
} from './types.js';

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

const NONE: ParameterSlot = { format: 'none', count: 0, names: [], examples: [] };

/** Distinct placeholder names in a text. Numbered ones sort by number, named ones keep their order. */
function placeholders(text: string | undefined): string[] {
    if (!text) return [];
    const seen: string[] = [];
    for (const match of text.matchAll(PLACEHOLDER)) {
        const name = match[1]!;
        if (!seen.includes(name)) seen.push(name);
    }
    return seen.every((n) => /^\d+$/.test(n)) ? seen.sort((a, b) => Number(a) - Number(b)) : seen;
}

function asStrings(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
    return [];
}

function named(value: unknown): Map<string, string> {
    const out = new Map<string, string>();
    if (!Array.isArray(value)) return out;
    for (const item of value) {
        const entry = item as { param_name?: unknown; example?: unknown };
        if (typeof entry?.param_name === 'string' && typeof entry.example === 'string') out.set(entry.param_name, entry.example);
    }
    return out;
}

function slot(names: string[], examples: (name: string, position: number) => string | undefined): ParameterSlot {
    if (names.length === 0) return NONE;
    return {
        format: names.every((n) => /^\d+$/.test(n)) ? 'numbered' : 'named',
        count: names.length,
        names,
        examples: names.map((n, i) => examples(n, i) ?? ''),
    };
}

function headerSlot(component: ListedComponent | undefined): (ParameterSlot & { media?: string }) | null {
    if (!component) return null;
    const format = component.format ?? 'TEXT';
    if (format !== 'TEXT') {
        // Media and location headers have no placeholders, but a send must still carry one media parameter.
        return { ...NONE, media: format };
    }
    const example = component.example ?? {};
    const byName = named(example.header_text_named_params);
    const positional = asStrings(example.header_text);
    return slot(placeholders(component.text), (n, i) => byName.get(n) ?? positional[i]);
}

function bodySlot(component: ListedComponent | undefined): ParameterSlot | null {
    if (!component) return null;
    const example = component.example ?? {};
    const byName = named(example.body_text_named_params);
    const rows = Array.isArray(example.body_text) ? example.body_text : [];
    const positional = asStrings(rows[0]);
    return slot(placeholders(component.text), (n, i) => byName.get(n) ?? positional[i]);
}

function buttonParameters(button: ListedButton, index: number): ButtonParameters {
    const type = String(button.type ?? '').toUpperCase();
    // A COPY_CODE example is a string and a URL example is a list; both become a list.
    const examples = asStrings(button.example);
    const out: ButtonParameters = { index, type, count: 0, names: [], examples: [] };
    if (type === 'URL') {
        const names = placeholders(button.url);
        out.count = names.length;
        out.names = names;
        out.examples = names.map((_, i) => examples[i] ?? '');
    } else if (type === 'COPY_CODE') {
        // The code is always sent as one parameter.
        out.count = 1;
        out.names = ['1'];
        out.examples = [examples[0] ?? ''];
    } else if (type === 'FLOW') {
        if (button.flow_id !== undefined) out.flow_id = button.flow_id;
        if (button.flow_action !== undefined) out.flow_action = button.flow_action;
        if (button.navigate_screen !== undefined) out.navigate_screen = button.navigate_screen;
    }
    return out;
}

function buttonsOf(components: ListedComponent[]): ButtonParameters[] {
    const list = components.find((c) => c.type?.toUpperCase() === 'BUTTONS')?.buttons;
    return Array.isArray(list) ? list.map(buttonParameters) : [];
}

function find(components: ListedComponent[], type: string): ListedComponent | undefined {
    return components.find((c) => c.type?.toUpperCase() === type);
}

/**
 * Works out how many variables a template needs, from the components the gateway lists.
 * Pure: no network, no mutation. Handles numbered ({{1}}) and named ({{first_name}}) placeholders.
 * Header, body and each button are reported separately, and each carousel card gets its own set.
 */
export function deriveParameters(components: ListedComponent[] | undefined): TemplateParameters {
    const list = Array.isArray(components) ? components : [];
    const carousel = find(list, 'CAROUSEL');
    const cards: CardParameters[] = (Array.isArray(carousel?.cards) ? carousel.cards : []).map((card, index) => {
        const inner = Array.isArray(card?.components) ? card.components : [];
        return {
            index,
            header: headerSlot(find(inner, 'HEADER')),
            body: bodySlot(find(inner, 'BODY')),
            buttons: buttonsOf(inner),
        };
    });
    return {
        header: headerSlot(find(list, 'HEADER')),
        body: bodySlot(find(list, 'BODY')),
        buttons: buttonsOf(list),
        cards,
    };
}
