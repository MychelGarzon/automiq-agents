# @automiq/client

Typed client for the [AutomiQ](https://www.automiq.fi/whatsapp) WhatsApp gateway.

```bash
npm install @automiq/client
```

```ts
import { AutomiQClient, AutomiQError } from '@automiq/client';

const client = new AutomiQClient({ apiKey: process.env.AUTOMIQ_API_KEY! });

const numbers = await client.listNumbers();
const failed = await client.listDeliveries({ status: 'failed', limit: 10 });

try {
    await client.sendTemplate({
        numberId: numbers[0].phone_number_id,
        to: '358401234567', // international, digits only, no plus
        template: 'order_update',
        language: 'fi',
    });
} catch (error) {
    if (error instanceof AutomiQError) console.log(error.status, error.code, error.message);
}
```

- Base URL defaults to `https://www.automiq.fi/api/gateway` (override with `baseUrl` or `AUTOMIQ_BASE_URL`).
- The key is sent as a bearer token and is never logged. Text that looks like a key is redacted from errors.
- GETs retry once on a 502. Sends are never retried. A send that times out or loses the connection may still have gone out, so confirm before sending it again.
- Redirects are refused. Calls time out after 10 seconds.
- Needs Node 20 or newer. No runtime dependencies.

MIT
