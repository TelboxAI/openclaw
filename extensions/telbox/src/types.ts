// Telbox REST API + OAuth schemas, validated with zod.
//
// The Telbox API speaks JSON over HTTPS at https://api.telbox.ai/v1. Bearer
// tokens issued by the OAuth 2.1 device-code flow look like `tb_live_<…>` and
// are passed in the `Authorization` header on every call.
//
// Source of truth for these shapes lives in
// services/api/telbox/api/{threads,messages,oauth}.py and the OutboundDelivery
// schema in services/api/telbox/modules/text_chat/service.py.

import { z } from "zod";

// ---- OAuth (device-code flow) -------------------------------------------------

export const OAuthDeviceCodeResponseSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  verification_uri_complete: z.string().url().optional(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive().default(5),
});
export type OAuthDeviceCodeResponse = z.infer<typeof OAuthDeviceCodeResponseSchema>;

export const OAuthTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default("Bearer"),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});
export type OAuthTokenResponse = z.infer<typeof OAuthTokenResponseSchema>;

export const OAuthErrorResponseSchema = z.object({
  error: z.string().min(1),
  error_description: z.string().optional(),
});
export type OAuthErrorResponse = z.infer<typeof OAuthErrorResponseSchema>;

// Standard RFC 8628 polling errors that the token endpoint may return while a
// device-code is pending or denied. `slow_down` instructs the client to back
// off; `authorization_pending` means "keep polling"; `access_denied` /
// `expired_token` are terminal.
export type OAuthPollingError =
  | "authorization_pending"
  | "slow_down"
  | "access_denied"
  | "expired_token";

// ---- Threads / Messages -------------------------------------------------------

export const TelboxThreadSchema = z.object({
  id: z.string().uuid(),
  title: z.string().nullable().optional(),
  kind: z.enum(["direct", "group", "channel"]).default("direct"),
  participant_user_ids: z.array(z.string().uuid()).default([]),
  last_message_at: z.string().datetime().nullable().optional(),
  unread_count: z.number().int().nonnegative().default(0),
});
export type TelboxThread = z.infer<typeof TelboxThreadSchema>;

export const TelboxMessageSchema = z.object({
  id: z.string().uuid(),
  thread_id: z.string().uuid(),
  sender_user_id: z.string().uuid(),
  kind: z.enum(["text", "voice_note", "system"]),
  // Telbox stores ciphertext server-side. `content` and `transcript` are only
  // populated when the caller has the `messages:read.raw` scope (workspace
  // owners + first-party apps); without it these are null.
  content: z.string().nullable().optional(),
  transcript: z.string().nullable().optional(),
  voice_note: z
    .object({
      duration_ms: z.number().int().nonnegative(),
      transcript: z.string().nullable().optional(),
      blob_url: z.string().url().nullable().optional(),
    })
    .nullable()
    .optional(),
  created_at: z.string().datetime(),
});
export type TelboxMessage = z.infer<typeof TelboxMessageSchema>;

export const TelboxVoiceNoteSchema = z.object({
  message_id: z.string().uuid(),
  thread_id: z.string().uuid(),
  duration_ms: z.number().int().nonnegative(),
  transcript: z.string(),
  blob_url: z.string().url().nullable().optional(),
  created_at: z.string().datetime(),
});
export type TelboxVoiceNote = z.infer<typeof TelboxVoiceNoteSchema>;

// `OutboundDelivery` is the canonical envelope the Telbox `text_chat.service`
// hands to delivery + webhook consumers. We accept the superset of fields and
// rely on the translator to normalise into OpenClaw's canonical message event.
export const OutboundDeliverySchema = z.object({
  message_id: z.string().uuid(),
  thread_id: z.string().uuid(),
  sender_user_id: z.string().uuid(),
  content_type: z.enum(["text", "voice_note", "system"]),
  text: z.string().nullable().optional(),
  transcript: z.string().nullable().optional(),
  created_at: z.string().datetime(),
});
export type OutboundDelivery = z.infer<typeof OutboundDeliverySchema>;

// ---- Webhook event envelope ---------------------------------------------------

export const WebhookEventSchema = z.object({
  type: z.literal("message.delivered"),
  // Day 4 dispatcher: metadata-only payload. Content surfaces only when the
  // workspace's webhook config has been upgraded to `messages:read.raw` (Day 5+).
  data: z.object({
    message_id: z.string().uuid(),
    thread_id: z.string().uuid(),
    sender_user_id: z.string().uuid(),
    kind: z.enum(["text", "voice_note", "system"]),
    created_at: z.string().datetime(),
    // Optional when the workspace upgraded to `messages:read.raw` scope:
    transcript: z.string().nullable().optional(),
    text: z.string().nullable().optional(),
  }),
  delivered_at: z.string().datetime(),
});
export type WebhookEvent = z.infer<typeof WebhookEventSchema>;

// ---- Sender / profile ---------------------------------------------------------

export const TelboxProfileSchema = z.object({
  user_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  personal_workspace_id: z.string().uuid().nullable().optional(),
  display_name: z.string().nullable().optional(),
});
export type TelboxProfile = z.infer<typeof TelboxProfileSchema>;

// ---- OpenClaw canonical message event (for the translator) --------------------

// We deliberately do not import OpenClaw's full inbound-event types here; the
// translator returns a structurally-compatible plain object so this module can
// be tested in isolation and dropped into the channel adapter at the seam.
export type CanonicalInboundEvent = {
  channelId: "telbox";
  threadId: string;
  messageId: string;
  senderId: string;
  text: string;
  kind: "text" | "voice_note" | "system";
  // Voice notes carry text-first content because Telbox transcribes server-side
  // before delivering. `text` always holds the readable body the agent reads.
  meta: {
    createdAt: string;
    isVoiceNote: boolean;
    durationMs?: number;
    blobUrl?: string | null;
  };
};
