import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools, type ClientSource } from './tools.js';

export const SERVER_NAME = 'automiq';
/** Must match the version in package.json; a test fails if it does not. */
export const SERVER_VERSION = '0.1.5';

// Largest number of array items and object members one tool call may carry. A real template call
// has a few dozen, so this only stops oversized input before it is validated.
const MAX_INPUT_ELEMENTS = 200;

const INSTRUCTIONS = [
    'AutomiQ WhatsApp gateway. Start with get_account and list_numbers, and stay read-only unless the user asks you to send.',
    'Never send to a recipient the user did not give you. Never create, print or ask for API keys.',
    'If a call is refused (403) or limited (429), stop and tell the user.',
].join(' ');

/** A new MCP server with every AutomiQ tool registered. */
export function createServer(source: ClientSource): McpServer {
    const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS, maxToolInputElements: MAX_INPUT_ELEMENTS });
    registerTools(server, source);
    return server;
}
