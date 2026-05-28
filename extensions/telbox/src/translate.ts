// Bidirectional translation between Telbox's wire formats and OpenClaw's
// canonical message event shape.
//
// The Telbox client speaks text-first messages even for voice notes because
// the server transcribes voice notes before delivery. The translator surfaces
// transcripts as plain text and tags them with `isVoiceNote` so downstream
// agents can show the voice-origin badge if they want.

import {
  OutboundDeliverySchema,
  TelboxMessageSchema,
  type CanonicalInboundEvent,
  type OutboundDelivery,
  type TelboxMessage,
  type WebhookEvent,
} from "./types.js";

const CHANNEL_ID = "telbox" as const;

/**
 * Telbox `OutboundDelivery` (the canonical post-encrypt envelope used by the
 * text_chat.service) -> OpenClaw canonical inbound event.
 */
export function outboundDeliveryToCanonical(
  raw: unknown,
): CanonicalInboundEvent {
  const d: OutboundDelivery = OutboundDeliverySchema.parse(raw);
  const isVoiceNote = d.content_type === "voice_note";
  const body =
    (d.transcript ?? d.text ?? "").trim() ||
    (isVoiceNote ? "[voice note — transcript pending]" : "");
  return {
    channelId: CHANNEL_ID,
    threadId: d.thread_id,
    messageId: d.message_id,
    senderId: d.sender_user_id,
    text: body,
    kind: d.content_type,
    meta: {
      createdAt: d.created_at,
      isVoiceNote,
    },
  };
}

/**
 * `GET /v1/threads/{id}/messages` row -> canonical inbound event.
 * Used by the polling fallback.
 */
export function telboxMessageToCanonical(raw: unknown): CanonicalInboundEvent {
  const m: TelboxMessage = TelboxMessageSchema.parse(raw);
  const isVoiceNote = m.kind === "voice_note";
  const transcript = m.voice_note?.transcript ?? m.transcript ?? null;
  const body =
    (transcript ?? m.content ?? "").trim() ||
    (isVoiceNote ? "[voice note — transcript pending]" : "");
  return {
    channelId: CHANNEL_ID,
    threadId: m.thread_id,
    messageId: m.id,
    senderId: m.sender_user_id,
    text: body,
    kind: m.kind,
    meta: {
      createdAt: m.created_at,
      isVoiceNote,
      ...(m.voice_note?.duration_ms !== undefined
        ? { durationMs: m.voice_note.duration_ms }
        : {}),
      ...(m.voice_note?.blob_url !== undefined
        ? { blobUrl: m.voice_note.blob_url }
        : {}),
    },
  };
}

/**
 * Webhook event -> canonical inbound event. Metadata-only events (Day 4
 * default) come through with an empty `text` body so the agent can decide
 * whether to fetch the content separately via the REST API.
 */
export function webhookEventToCanonical(event: WebhookEvent): CanonicalInboundEvent {
  const { data } = event;
  const isVoiceNote = data.kind === "voice_note";
  const body = (data.transcript ?? data.text ?? "").trim();
  return {
    channelId: CHANNEL_ID,
    threadId: data.thread_id,
    messageId: data.message_id,
    senderId: data.sender_user_id,
    text: body,
    kind: data.kind,
    meta: {
      createdAt: data.created_at,
      isVoiceNote,
    },
  };
}

/**
 * Reverse direction: an OpenClaw outbound text message -> the JSON body the
 * Telbox `POST /v1/messages/send` endpoint expects. Kept as a typed transform
 * so future media/voice support has a single seam to extend.
 */
export type OpenClawOutboundText = {
  threadId: string;
  text: string;
};

export function openclawTextToTelboxSend(msg: OpenClawOutboundText): {
  thread_id: string;
  kind: "text";
  text: string;
} {
  return {
    thread_id: msg.threadId,
    kind: "text",
    text: msg.text,
  };
}
