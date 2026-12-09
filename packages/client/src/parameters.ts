import type {
    ButtonParameters,
    CardParameters,
    ListedComponent,
    ParameterSlot,
    TemplateParameters,
} from './types.js';

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/** Longest text that is searched for placeholders. Meta caps template text well below this. */
export const MAX_TEXT_LENGTH = 4096;
/** Most buttons and most carousel cards read from one template or card. */
export const MAX_ITEMS = 10;
/** Longest flow_id, flow_action or navigate_screen that is passed through. */
const MAX_FLOW_FIELD = 128;

const NONE: ParameterSlot = { format: 'none', count: 0, names: [], examples: [] };

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Only the entries that are objects, at most MAX_ITEMS of them. */
function objects(value: unknown): Obj[] {
    return Array.isArray(value) ? value.filter(isObject).slice(0, MAX_ITEMS) : [];
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

/** Distinct placeholder names in a text, in order of appearance. */
function placeholders(value: unknown): string[] {
    const source = text(value);
    if (!source) return [];
    const seen = new Set<string>();
    for (const match of source.slice(0, MAX_TEXT_LENGTH).matchAll(PLACEHOLDER)) seen.add(match[1]!);
    return [...seen];
}

const isNumber = (name: string) => /^\d+$/.test(name);

/**
 * numbered: {{1}} {{2}} with no gaps, sorted. named: only names. invalid: numbered and named mixed,
 * or numbered with a gap such as {{1}} {{3}}, which Meta would not have approved.
 */
function classify(names: string[]): { format: ParameterSlot['format']; names: string[] } {
    if (names.length === 0) return { format: 'none', names };
    const numbered = names.filter(isNumber);
    if (numbered.length === 0) return { format: 'named', names };
    if (numbered.length !== names.length) return { format: 'invalid', names };
    const sorted = [...names].sort((a, b) => Number(a) - Number(b));
    const contiguous = sorted.every((n, i) => Number(n) === i + 1);
    return { format: contiguous ? 'numbered' : 'invalid', names: sorted };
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
        if (!isObject(item)) continue;
        if (typeof item.param_name === 'string' && typeof item.example === 'string') out.set(item.param_name, item.example);
    }
    return out;
}

function slot(source: unknown, examples: (name: string, position: number) => string | undefined): ParameterSlot {
    const { format, names } = classify(placeholders(source));
    if (format === 'none') return NONE;
    return { format, count: names.length, names, examples: names.map((n, i) => examples(n, i) ?? '') };
}

function headerSlot(component: Obj | undefined): (ParameterSlot & { media?: string }) | null {
    if (!component) return null;
    const format = (text(component.format) ?? 'TEXT').toUpperCase();
    if (format !== 'TEXT') {
        // Media and location headers have no placeholders, but a send must still carry one media parameter.
        return { ...NONE, media: format };
    }
    const example = isObject(component.example) ? component.example : {};
    const byName = named(example.header_text_named_params);
    const positional = asStrings(example.header_text);
    return slot(component.text, (n, i) => byName.get(n) ?? positional[i]);
}

function bodySlot(component: Obj | undefined): ParameterSlot | null {
    if (!component) return null;
    const example = isObject(component.example) ? component.example : {};
    const byName = named(example.body_text_named_params);
    const rows = Array.isArray(example.body_text) ? example.body_text : [];
    const positional = asStrings(rows[0]);
    return slot(component.text, (n, i) => byName.get(n) ?? positional[i]);
}

/** A flow field is passed through only when it is a short string. */
function flowField(value: unknown): string | undefined {
    return typeof value === 'string' && value.length <= MAX_FLOW_FIELD ? value : undefined;
}

function buttonParameters(button: Obj, index: number): ButtonParameters {
    const type = (text(button.type) ?? '').toUpperCase();
    // A COPY_CODE example is a string and a URL example is a list; both become a list.
    const examples = asStrings(button.example);
    const out: ButtonParameters = { index, type, count: 0, names: [], examples: [] };
    if (type === 'URL') {
        const { format, names } = classify(placeholders(button.url));
        out.count = names.length;
        out.names = names;
        out.examples = names.map((_, i) => examples[i] ?? '');
        if (format === 'invalid') out.format = 'invalid';
    } else if (type === 'COPY_CODE' || type === 'OTP') {
        // The code is always sent as one parameter.
        out.count = 1;
        out.names = ['1'];
        out.examples = [examples[0] ?? ''];
    } else if (type === 'FLOW') {
        const flowId = flowField(button.flow_id);
        const flowAction = flowField(button.flow_action);
        const screen = flowField(button.navigate_screen);
        if (flowId !== undefined) out.flow_id = flowId;
        if (flowAction !== undefined) out.flow_action = flowAction;
        if (screen !== undefined) out.navigate_screen = screen;
    }
    return out;
}

function buttonsOf(components: Obj[]): ButtonParameters[] {
    const list = find(components, 'BUTTONS')?.buttons;
    return objects(list).map((button, index) => buttonParameters(button, index));
}

function find(components: Obj[], type: string): Obj | undefined {
    return components.find((c) => text(c.type)?.toUpperCase() === type);
}

/**
 * Works out how many variables a template needs, from the components the gateway lists.
 * Pure: no network, no mutation. Handles numbered ({{1}}) and named ({{first_name}}) placeholders.
 * Header, body and each button are reported separately, and each carousel card gets its own set.
 * Malformed entries are skipped; text is searched up to 4096 characters, and at most 10 buttons
 * and 10 cards are read.
 */
export function deriveParameters(components: ListedComponent[] | undefined): TemplateParameters {
    const list = Array.isArray(components) ? (components as unknown[]).filter(isObject) : [];
    const carousel = find(list, 'CAROUSEL');
    const cards: CardParameters[] = objects(carousel?.cards).map((card, index) => {
        const inner = Array.isArray(card.components) ? card.components.filter(isObject) : [];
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
