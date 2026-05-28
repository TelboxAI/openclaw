# @openclaw/telbox

OpenClaw channel plugin for [Telbox](https://telbox.ai) — an end-to-end-encrypted
voice messenger. **The only E2E-encrypted channel in OpenClaw.**

Telbox is voice-first: most messages arrive as voice notes that the server
transcribes before delivery, so OpenClaw agents receive readable text on the
inbound side while replying via the standard text send path.

## Install

```bash
pnpm add @openclaw/telbox
```

## Configure

Connect your Telbox account using the OAuth 2.1 device-code flow:

```bash
openclaw config add telbox
```

The CLI prints a `user_code` (e.g. `ABCD-EFGH`) and a verification URL. Open
the Telbox iOS app -> Settings -> Connected Apps, enter the code, review the
requested scopes, and approve. The CLI stores the resulting access + refresh
tokens in OpenClaw's secure credential store.

Default scopes:

- `threads:read` — list threads and messages
- `messages:write` — send text messages
- `voice_notes:write` — send voice notes (reserved for a follow-up release)

Workspaces that want the agent to see decrypted message bodies on the inbound
side should also grant `messages:read.raw`. Without it, webhook payloads are
metadata-only and the adapter will surface an empty body — fetch content via
the REST client if you need it.

## Using Telbox from an MCP-aware editor or coding agent?

If you're driving Telbox from an editor / coding agent rather than OpenClaw,
point your MCP-aware client at `https://mcp.telbox.ai` directly. See the
[Telbox developer docs](https://telbox.ai/developers) for setup.

## How it works

- **Transport**: every message is sealed with Envelope v1 (X25519 + AES-256-GCM
  + Ed25519). The server stores ciphertext only.
- **AI**: agent-side processing (transcription, understanding) runs against
  Telbox's no-train Gemini endpoint. Telbox does not train on your data.
- **Webhook delivery**: `message.delivered` events are HMAC-SHA256-signed with
  your workspace's webhook secret (`X-Telbox-Signature` header). The adapter
  verifies signatures in constant time before dispatch.
- **Polling fallback**: if OpenClaw is behind a firewall and can't receive
  webhooks, the adapter can poll `GET /v1/threads/{id}/messages?since=…`
  instead. Enable per-thread via `adapter.startPollingFor(threadId)`.
