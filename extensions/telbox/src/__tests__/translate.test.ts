import { describe, expect, it } from "vitest";
import {
  openclawTextToTelboxSend,
  outboundDeliveryToCanonical,
  telboxMessageToCanonical,
  webhookEventToCanonical,
} from "../translate.js";

const MSG_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "22222222-2222-4222-8222-222222222222";
const SENDER_ID = "33333333-3333-4333-8333-333333333333";

describe("outboundDeliveryToCanonical", () => {
  it("maps a text delivery into the canonical OpenClaw event", () => {
    const event = outboundDeliveryToCanonical({
      message_id: MSG_ID,
      thread_id: THREAD_ID,
      sender_user_id: SENDER_ID,
      content_type: "text",
      text: "hello agent",
      created_at: "2026-05-28T12:00:00Z",
    });
    expect(event).toMatchObject({
      channelId: "telbox",
      threadId: THREAD_ID,
      messageId: MSG_ID,
      senderId: SENDER_ID,
      text: "hello agent",
      kind: "text",
      meta: { isVoiceNote: false, createdAt: "2026-05-28T12:00:00Z" },
    });
  });

  it("surfaces the transcript as text for a voice note", () => {
    const event = outboundDeliveryToCanonical({
      message_id: MSG_ID,
      thread_id: THREAD_ID,
      sender_user_id: SENDER_ID,
      content_type: "voice_note",
      transcript: "thanks for the heads up",
      created_at: "2026-05-28T12:00:00Z",
    });
    expect(event.text).toBe("thanks for the heads up");
    expect(event.kind).toBe("voice_note");
    expect(event.meta.isVoiceNote).toBe(true);
  });

  it("falls back to a placeholder when a voice note has no transcript yet", () => {
    const event = outboundDeliveryToCanonical({
      message_id: MSG_ID,
      thread_id: THREAD_ID,
      sender_user_id: SENDER_ID,
      content_type: "voice_note",
      created_at: "2026-05-28T12:00:00Z",
    });
    expect(event.text).toContain("voice note");
  });

  it("throws on a schema-incompatible payload", () => {
    expect(() =>
      outboundDeliveryToCanonical({ message_id: "not-a-uuid" }),
    ).toThrow();
  });
});

describe("telboxMessageToCanonical", () => {
  it("prefers voice_note.transcript when present", () => {
    const event = telboxMessageToCanonical({
      id: MSG_ID,
      thread_id: THREAD_ID,
      sender_user_id: SENDER_ID,
      kind: "voice_note",
      content: null,
      voice_note: {
        duration_ms: 3200,
        transcript: "I'll grab milk on the way home",
        blob_url: "https://blobs.telbox.ai/x.opus",
      },
      created_at: "2026-05-28T12:00:00Z",
    });
    expect(event.text).toBe("I'll grab milk on the way home");
    expect(event.meta.durationMs).toBe(3200);
    expect(event.meta.blobUrl).toBe("https://blobs.telbox.ai/x.opus");
  });
});

describe("webhookEventToCanonical", () => {
  it("returns an empty text body for metadata-only events (Day 4 default)", () => {
    const event = webhookEventToCanonical({
      type: "message.delivered",
      data: {
        message_id: MSG_ID,
        thread_id: THREAD_ID,
        sender_user_id: SENDER_ID,
        kind: "text",
        created_at: "2026-05-28T12:00:00Z",
      },
      delivered_at: "2026-05-28T12:00:01Z",
    });
    expect(event.text).toBe("");
    expect(event.channelId).toBe("telbox");
  });

  it("surfaces a transcript when messages:read.raw is wired (Day 5+)", () => {
    const event = webhookEventToCanonical({
      type: "message.delivered",
      data: {
        message_id: MSG_ID,
        thread_id: THREAD_ID,
        sender_user_id: SENDER_ID,
        kind: "voice_note",
        transcript: "running late, ten minutes",
        created_at: "2026-05-28T12:00:00Z",
      },
      delivered_at: "2026-05-28T12:00:01Z",
    });
    expect(event.text).toBe("running late, ten minutes");
    expect(event.meta.isVoiceNote).toBe(true);
  });
});

describe("openclawTextToTelboxSend", () => {
  it("produces the JSON body the send endpoint expects", () => {
    const body = openclawTextToTelboxSend({
      threadId: THREAD_ID,
      text: "ack",
    });
    expect(body).toEqual({
      thread_id: THREAD_ID,
      kind: "text",
      text: "ack",
    });
  });
});
