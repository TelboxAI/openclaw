# Changelog — @openclaw/telbox

## 0.1.0 — 2026-05-28

Initial Telbox channel adapter (E2E channel via OAuth 2.1 device-code flow).

- OAuth 2.1 device-authorization grant (`startDeviceFlow`, `pollForToken`)
  with RFC 8628 polling-error handling (`authorization_pending`, `slow_down`,
  `access_denied`, `expired_token`).
- Refresh-token rotation (`refreshToken`) and token revocation (`revokeToken`).
- `TelboxClient` REST wrapper: `getProfile`, `listThreads`, `listMessages`,
  `sendTextMessage`; zod-validated responses; `TelboxApiError` with status +
  body for upstream classification.
- `TelboxChannelAdapter` lifecycle (`connect` / `disconnect` /
  `sendMessage` / `onMessage`) with automatic refresh-on-401.
- Webhook receiver: constant-time HMAC-SHA256 verification of
  `X-Telbox-Signature`, schema validation of `message.delivered` events.
- Polling fallback (`startPolling`) for users who can't accept inbound
  webhooks.
- Bidirectional translator between Telbox `OutboundDelivery` /
  `TelboxMessage` and OpenClaw's canonical inbound event shape; voice notes
  surface their transcript as text with an `isVoiceNote` meta flag.
- Minimum channel-plugin shell wired through
  `createChatChannelPlugin` so OpenClaw recognises the channel in discovery
  and setup; deeper outbound + security adapters land in a follow-up.
