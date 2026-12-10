# AutomiQ agents

Tools that let AI agents work with the [AutomiQ WhatsApp gateway](https://www.automiq.fi/whatsapp), the official WhatsApp Cloud API with one key per client.

| Package | What it is |
|---|---|
| [`@automiq/client`](packages/client) | Typed client for the gateway. The other two use it. |
| [`@automiq/mcp`](packages/mcp) | MCP server. Run it locally with `npx`, or use the hosted endpoint. |
| [`@automiq/cli`](packages/cli) | Command line, for scripts and agents that have a shell. |

An agent skill for Claude Code and Codex is in [`skills/automiq-whatsapp`](skills/automiq-whatsapp/SKILL.md) and [`AGENTS.md`](AGENTS.md).

## Get a key

Sign in to the AutomiQ portal, open **Keys** and create a key. Pick the narrowest scope that does the job:

| Scope | Can do |
|---|---|
| `read` | Look at the account, numbers, templates and webhook deliveries. Cannot send. |
| `send` | Everything in `read`, plus send approved templates, up to a daily cap. Free text only if you turn it on for that key. |

Set the key in your environment. Never paste it into a chat or a command line.

```bash
export AUTOMIQ_API_KEY=amq_live_...
```

## Connect an agent

**Claude Code, local server**

```bash
claude mcp add automiq -e AUTOMIQ_API_KEY="$AUTOMIQ_API_KEY" -- npx -y @automiq/mcp@0.1.10
```

**Claude Code, hosted server**

```bash
claude mcp add --transport http --scope user automiq https://www.automiq.fi/mcp --header "Authorization: Bearer $AUTOMIQ_API_KEY"
```

**Codex, hosted server**

```bash
codex mcp add automiq --url https://www.automiq.fi/mcp --bearer-token-env-var AUTOMIQ_API_KEY
```

**Any MCP client, local server:** run `npx -y @automiq/mcp@0.1.10` with `AUTOMIQ_API_KEY` in its environment.

The hosted endpoint is `https://www.automiq.fi/mcp`. Keep the `www`: `automiq.fi` redirects, and the redirect drops the `Authorization` header.

Then ask your agent, for example: "Why did last night's webhook deliveries fail?"

## Tools

Read only:

| Tool | Use it to |
|---|---|
| `get_account` | See the account, usage and latest webhook delivery. Start here. |
| `list_numbers` | List the WhatsApp numbers and their `phone_number_id`. |
| `get_number` | Check a number's quality rating and messaging limit tier. |
| `list_templates` | List message templates, their approval status and a `parameters` field: how many variables the header, the body, each button and each carousel card needs. |
| `list_deliveries` | Find failed or skipped webhook deliveries. |
| `get_delivery` | Read one delivery. |
| `webhook_status` | Check whether a webhook is set up. |

Acting tools (the key must be allowed to send):

| Tool | Use it to |
|---|---|
| `send_template` | Send an approved template to a recipient. |
| `send_text` | Send free text. Only inside WhatsApp's 24 hour window, and only if the key allows it. |

Needs a full access key (a read-only key and a send key are both refused):

| Tool | Use it to |
|---|---|
| `webhook_test` | Send a test ping to your own webhook. No WhatsApp message is sent. |

Call `list_templates` before `send_template` and match the template's `parameters` field. It handles numbered (`{{1}}`) and named (`{{first_name}}`) placeholders, a URL button with a variable, a copy code button, Flow buttons (`flow_id`, `flow_action`, `navigate_screen`) and carousel cards, which are reported one by one. A header or body the template does not have is `null`.

The gateway keeps no message bodies, so there is no tool that reads customer messages. An agent cannot be steered by what a customer wrote.

## Safety model

- New agent keys are `read`. Sending is a separate, deliberate choice.
- A `send` key sends templates only by default, with a daily cap.
- Recipients must be in international format, digits only, no plus (`15555550100`). Anything else is refused before a call is made.
- A refused call (403) or a limit (429) tells the agent to stop and tell you. It does not retry or look for another way.
- A send is never retried. After any send error, confirm whether the message arrived before sending it again. `list_deliveries` lists webhook deliveries and cannot confirm a specific message.
- Errors never contain the raw response or the key. Keys that appear in text are redacted.
- Redirects are refused, so a key cannot be sent to another host.
- Every call is logged by AutomiQ with the key and the tool, never the message text.

## Troubleshooting

| Message | Meaning and fix |
|---|---|
| `AUTOMIQ_API_KEY is not set` | Export the key in the environment that starts the server or CLI. |
| `invalid_key` (401) | The key is wrong or revoked. Create a new one in the portal. |
| `scope_read_only` (403) | The key cannot send. Create a `send` key if you want that. |
| `scope_template_only` (403) | The key may only send templates. Use `send_template`. |
| `scope_template_params` (403) | The key cannot send this template with these parameters, for example a media link or a parameter type the key does not allow. Change the parameters or use a key that allows them. |
| `scope_send_only` (403) | The key is not allowed to make this call. |
| `scope_recipient_not_allowed` (403) | The key may only send to its allowed numbers, and this number is not one of them. The key owner can create a new key that includes it. |
| `key_daily_cap_unavailable` (503) | The daily cap could not be checked, so nothing was sent. Try again later. |
| `key_daily_cap` (429) | The key reached its daily send cap. Try again after the time given. |
| `rate_limited` (429) | Too many calls. Wait for the time given. |
| `client_suspended` (403) | The AutomiQ account is suspended. Contact AutomiQ. |
| `upstream_unavailable` (502) | Meta could not be reached. Reads retry once; sends never retry. |
| `invalid_input` | The recipient or number id has the wrong format. |

## Development

```bash
npm ci
npm run build
npm run lint
npm test
```

Releases are published from GitHub Actions with npm provenance when a `v*` tag is pushed. Each package needs this repository and `release.yml` set as its trusted publisher on npmjs.com.

## License

MIT
