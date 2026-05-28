import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  receiveWebhook,
  startPolling,
  verifyTelboxSignature,
  WebhookVerificationError,
} from "../webhook-receiver.js";

const MSG_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "22222222-2222-4222-8222-222222222222";
const SENDER_ID = "33333333-3333-4333-8333-333333333333";

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

describe("verifyTelboxSignature", () => {
  it("accepts a correct hex signature", () => {
    const body = '{"a":1}';
    expect(
      verifyTelboxSignature({
        rawBody: body,
        signatureHeader: sign(body, "secret"),
        secret: "secret",
      }),
    ).toBe(true);
  });

  it("accepts a sha256= prefix", () => {
    const body = '{"a":1}';
    expect(
      verifyTelboxSignature({
        rawBody: body,
        signatureHeader: `sha256=${sign(body, "secret")}`,
        secret: "secret",
      }),
    ).toBe(true);
  });

  it("rejects a tampered body", () => {
    const correct = sign('{"a":1}', "secret");
    expect(
      verifyTelboxSignature({
        rawBody: '{"a":2}',
        signatureHeader: correct,
        secret: "secret",
      }),
    ).toBe(false);
  });

  it("rejects a wrong secret", () => {
    const body = '{"a":1}';
    expect(
      verifyTelboxSignature({
        rawBody: body,
        signatureHeader: sign(body, "secret-a"),
        secret: "secret-b",
      }),
    ).toBe(false);
  });

  it("rejects missing signature", () => {
    expect(
      verifyTelboxSignature({
        rawBody: '{"a":1}',
        signatureHeader: undefined,
        secret: "secret",
      }),
    ).toBe(false);
  });
});

describe("receiveWebhook", () => {
  const validBody = JSON.stringify({
    type: "message.delivered",
    data: {
      message_id: MSG_ID,
      thread_id: THREAD_ID,
      sender_user_id: SENDER_ID,
      kind: "voice_note",
      transcript: "ten minutes late",
      created_at: "2026-05-28T12:00:00Z",
    },
    delivered_at: "2026-05-28T12:00:01Z",
  });

  it("verifies + parses into a canonical event", () => {
    const event = receiveWebhook({
      rawBody: validBody,
      signatureHeader: sign(validBody, "ws"),
      secret: "ws",
    });
    expect(event.messageId).toBe(MSG_ID);
    expect(event.text).toBe("ten minutes late");
  });

  it("throws on a bad signature", () => {
    expect(() =>
      receiveWebhook({
        rawBody: validBody,
        signatureHeader: "deadbeef",
        secret: "ws",
      }),
    ).toThrow(WebhookVerificationError);
  });

  it("throws on a schema mismatch", () => {
    const body = JSON.stringify({ type: "unknown" });
    expect(() =>
      receiveWebhook({
        rawBody: body,
        signatureHeader: sign(body, "ws"),
        secret: "ws",
      }),
    ).toThrow(WebhookVerificationError);
  });

  it("throws on malformed JSON", () => {
    const body = "{not-json";
    expect(() =>
      receiveWebhook({
        rawBody: body,
        signatureHeader: sign(body, "ws"),
        secret: "ws",
      }),
    ).toThrow(WebhookVerificationError);
  });
});

describe("startPolling", () => {
  it("emits canonical events for new messages and advances the cursor", async () => {
    const messages = [
      {
        id: MSG_ID,
        thread_id: THREAD_ID,
        sender_user_id: SENDER_ID,
        kind: "text",
        content: "hi",
        created_at: "2026-05-28T12:00:10Z",
      },
    ];
    const listMessages = vi.fn().mockResolvedValueOnce(messages).mockResolvedValueOnce([]);
    const events: unknown[] = [];

    // We drive the polling manually via a queue of scheduled callbacks so we
    // don't need real timers.
    const scheduled: Array<() => void> = [];
    const handle = startPolling({
      client: { listMessages } as never,
      threadId: THREAD_ID,
      since: "2026-05-28T12:00:00Z",
      intervalMs: 1,
      onEvent: (e) => {
        events.push(e);
      },
      setTimeoutImpl: ((fn: () => void) => {
        scheduled.push(fn);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }) as never,
      clearTimeoutImpl: (() => {}) as never,
    });

    // Run the first tick.
    expect(scheduled.length).toBe(1);
    await scheduled.shift()!();
    await new Promise((r) => setImmediate(r));
    expect(events.length).toBe(1);

    // Run the second tick: cursor should have advanced; listMessages still
    // returns empty.
    expect(scheduled.length).toBeGreaterThanOrEqual(1);
    await scheduled.shift()!();
    await new Promise((r) => setImmediate(r));

    expect(listMessages).toHaveBeenCalledTimes(2);
    const secondCallArgs = listMessages.mock.calls[1]?.[0] as { since: string };
    expect(secondCallArgs.since).toBe("2026-05-28T12:00:10Z");

    handle.stop();
  });

  it("invokes onError but keeps polling on a transient failure", async () => {
    const listMessages = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce([]);
    const errors: unknown[] = [];
    const scheduled: Array<() => void> = [];
    const handle = startPolling({
      client: { listMessages } as never,
      threadId: THREAD_ID,
      intervalMs: 1,
      onEvent: () => {},
      onError: (e) => {
        errors.push(e);
      },
      setTimeoutImpl: ((fn: () => void) => {
        scheduled.push(fn);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }) as never,
      clearTimeoutImpl: (() => {}) as never,
    });
    await scheduled.shift()!();
    await new Promise((r) => setImmediate(r));
    expect(errors.length).toBe(1);
    handle.stop();
  });
});
