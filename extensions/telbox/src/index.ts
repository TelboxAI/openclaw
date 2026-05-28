// Public barrel for @openclaw/telbox. Stable surface for downstream consumers.
//
// The deeper integration with OpenClaw's channel-plugin SDK (security,
// pairing, threading, full outbound adapter) ships in a follow-up; this v0
// exposes the OAuth + REST + webhook plumbing so the channel-plugin shell can
// wire it into OpenClaw's seams without re-implementing protocol details.

export {
  TelboxChannelAdapter,
  type InboundMessageHandler,
  type SendOptions,
  type TelboxChannelAdapterOptions,
} from "./adapter.js";

export {
  pollForToken,
  refreshToken,
  revokeToken,
  startDeviceFlow,
  TelboxAuthError,
  type DeviceFlowStart,
  type PollForTokenOptions,
  type TelboxAuthOptions,
} from "./auth.js";

export {
  TelboxApiError,
  TelboxClient,
  type SendMessageResult,
  type SendTextMessageInput,
  type TelboxClientOptions,
} from "./client.js";

export {
  openclawTextToTelboxSend,
  outboundDeliveryToCanonical,
  telboxMessageToCanonical,
  webhookEventToCanonical,
  type OpenClawOutboundText,
} from "./translate.js";

export {
  receiveWebhook,
  startPolling,
  verifyTelboxSignature,
  WebhookVerificationError,
  type PollingHandle,
  type ReceiveWebhookParams,
  type StartPollingParams,
} from "./webhook-receiver.js";

export {
  OAuthDeviceCodeResponseSchema,
  OAuthErrorResponseSchema,
  OAuthTokenResponseSchema,
  OutboundDeliverySchema,
  TelboxMessageSchema,
  TelboxProfileSchema,
  TelboxThreadSchema,
  TelboxVoiceNoteSchema,
  WebhookEventSchema,
  type CanonicalInboundEvent,
  type OAuthDeviceCodeResponse,
  type OAuthErrorResponse,
  type OAuthPollingError,
  type OAuthTokenResponse,
  type OutboundDelivery,
  type TelboxMessage,
  type TelboxProfile,
  type TelboxThread,
  type TelboxVoiceNote,
  type WebhookEvent,
} from "./types.js";
