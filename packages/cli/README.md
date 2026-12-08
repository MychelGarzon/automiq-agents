# @automiq/cli

Command line for the [AutomiQ](https://www.automiq.fi/whatsapp) WhatsApp gateway.

```bash
export AUTOMIQ_API_KEY=amq_live_...
npx @automiq/cli account
npx @automiq/cli deliveries --status failed --limit 10
npx @automiq/cli send-template --number 200000000000001 --to 358401234567 --template order_update --language fi
```

Output is JSON. Exit codes: 0 ok, 1 the gateway refused or failed, 2 usage error. The key is read from `AUTOMIQ_API_KEY` only, never from an argument. Run `automiq --help` for every command.

MIT
