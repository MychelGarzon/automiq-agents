import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AutomiQClient } from '@automiq/client';
import { startupFromEnv } from './env.js';
import { createServer } from './server.js';

async function main(): Promise<void> {
    const startup = startupFromEnv(process.env);
    if (!startup.ok) {
        // One line, no stack trace. stdout belongs to the protocol, so this goes to stderr.
        process.stderr.write(`${startup.message}\n`);
        process.exit(1);
    }
    const server = createServer(new AutomiQClient({ apiKey: startup.apiKey, baseUrl: startup.baseUrl }));
    await server.connect(new StdioServerTransport());
}

main().catch(() => {
    process.stderr.write('automiq-mcp: could not start.\n');
    process.exit(1);
});
