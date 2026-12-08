import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AutomiQClient } from '@automiq/client';
import { createServer } from './server.js';

async function main(): Promise<void> {
    const apiKey = process.env.AUTOMIQ_API_KEY?.trim();
    if (!apiKey) {
        // One line, no stack trace. stdout belongs to the protocol, so this goes to stderr.
        process.stderr.write('automiq-mcp: AUTOMIQ_API_KEY is not set. Create a key in the AutomiQ portal and set it in the environment.\n');
        process.exit(1);
    }
    const server = createServer(new AutomiQClient({ apiKey }));
    await server.connect(new StdioServerTransport());
}

main().catch(() => {
    process.stderr.write('automiq-mcp: could not start.\n');
    process.exit(1);
});
