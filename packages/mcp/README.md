# @automiq/mcp

MCP server for the [AutomiQ](https://www.automiq.fi/whatsapp) WhatsApp gateway.

```bash
claude mcp add automiq -e AUTOMIQ_API_KEY="$AUTOMIQ_API_KEY" -- npx -y @automiq/mcp@0.1.10
```

Any MCP client can run `npx -y @automiq/mcp@0.1.10` with `AUTOMIQ_API_KEY` in its environment. Use a `read` key unless you want the agent to send.

Tools: `get_account`, `list_numbers`, `get_number`, `list_templates`, `list_deliveries`, `get_delivery`, `webhook_status`, `webhook_test`, `send_template`, `send_text`. The two send tools send real WhatsApp messages and tell the agent to stop on a refusal or a limit. A send is never retried, and after any error the agent is told to let you confirm before it sends again.

To reuse the tools in your own server:

```ts
import { createServer } from '@automiq/mcp';
import { AutomiQClient } from '@automiq/client';

const server = createServer(new AutomiQClient({ apiKey: process.env.AUTOMIQ_API_KEY! }));
```

See the [repository](https://github.com/MychelGarzon/automiq-agents) for the safety model and troubleshooting.

MIT
