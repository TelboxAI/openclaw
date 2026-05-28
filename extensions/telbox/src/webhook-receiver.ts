// Telbox webhook receiver + polling fallback.
//
// Telbox dispatches `message.delivered` events to a registered webhook URL
// (see services/api/telbox/modules/webhooks/dispatcher.py). Every request
// carries an `X-Telbox-Signature` HMAC-SHA256 header computed over the raw
// request body with the workspace's webhook signing secret. This module
// verifies the signature, decodes the envelope, and hands the canonical event
// to a user-supplied handler.
//
// For OpenClaw users behind firewalls who can't accept inbound webhooks we
// expose `startPolling(...)`: a cancellable interval that calls
// `GET /v1/threads/{id}/messages?since=…` and emits the same canonical events.

import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookEventSchema, type CanonicalInboundEvent } from "./types.js";
import { telboxMessageToCanonical, webhookEventToCanonical } from "./translate.js";
import type { TelboxClient } from "./client.js";

export class WebhookVerificationError extends Error {
  constructor(public readonly reason: string) {
    super(`telbox webhook verification failed: ${reason}`);
    this.name = "WebhookVerificationError";
  }
}

/**
 * Constant-time signature verification. The header format is the hex digest
 * of HMAC-SHA256(secret, rawBody); we accept an optional `sha256=` prefix
 * (RFC-style) so both the bare digest and the prefixed form work.
 */
export function verifyTelboxSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string | undefined | null;
  secret: string;
}): boolean {
  if (!params.signatureHeader || !params.secret) {
    return false;
  }
  const provided = params.signatureHeader.startsWith("sha256=")
    ? params.signatureHeader.slice("sha256=".length)
    : params.signatureHeader;
  const body = typeof params.rawBody === "string" ? params.rawBody : params.rawBody.toString("utf8");
  const expected = createHmac("sha256", params.secret).update(body, "utf8").digest("hex");
  if (provided.length !== expected.length) {
    return false;
  }
  try {
    return timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

export type ReceiveWebhookParams = {
  rawBody: string | Buffer;
  signatureHeader: string | undefined | null;
  secret: string;
};

/**
 * Verify + parse a single inbound webhook request. Throws
 * `WebhookVerificationError` for bad signatures or schema drift; returns the
 * canonical event on success. For metadata-only events the caller may want to
 * fetch full content via the REST client before forwarding to OpenClaw.
 */
export function receiveWebhook(params: ReceiveWebhookParams): CanonicalInboundEvent {
  if (!verifyTelboxSignature(params)) {
    throw new WebhookVerificationError("bad signature");
  }
  const body = typeof params.rawBody === "string" ? params.rawBody : params.rawBody.toString("utf8");
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (err) {
    throw new WebhookVerificationError(`invalid JSON: ${(err as Error).message}`);
  }
  const parsed = WebhookEventSchema.safeParse(json);
  if (!parsed.success) {
    throw new WebhookVerificationError(`schema mismatch: ${parsed.error.message}`);
  }
  return webhookEventToCanonical(parsed.data);
}

// ---- Polling fallback --------------------------------------------------------

export type PollingHandle = {
  stop: () => void;
};

export type StartPollingParams = {
  client: TelboxClient;
  threadId: string;
  /** Polling interval in ms. */
  intervalMs?: number;
  /**
   * ISO-8601 cursor — only messages strictly newer than this are emitted.
   * Defaults to the time `startPolling` is called.
   */
  since?: string;
  onEvent: (event: CanonicalInboundEvent) => void | Promise<void>;
  onError?: (err: unknown) => void;
  /** Override the timer / sleep impl for tests. */
  setTimeoutImpl?: (fn: () => void, ms: number) => NodeJS.Timeout | ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (handle: ReturnType<typeof setTimeout>) => void;
};

/**
 * Polling fallback for users behind firewalls. Calls the REST API on an
 * interval and emits new messages as canonical events. Stops cleanly via
 * `handle.stop()`.
 */
export function startPolling(params: StartPollingParams): PollingHandle {
  const interval = params.intervalMs ?? 15_000;
  const setT = params.setTimeoutImpl ?? setTimeout;
  const clearT = params.clearTimeoutImpl ?? clearTimeout;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cursor = params.since ?? new Date().toISOString();

  const tick = async () => {
    if (stopped) return;
    try {
      const messages = await params.client.listMessages({
        threadId: params.threadId,
        since: cursor,
      });
      // Telbox returns messages in created_at-asc order; advance cursor to the
      // newest delivered timestamp.
      for (const msg of messages) {
        const event = telboxMessageToCanonical(msg);
        await params.onEvent(event);
        if (msg.created_at > cursor) {
          cursor = msg.created_at;
        }
      }
    } catch (err) {
      params.onError?.(err);
    } finally {
      if (!stopped) {
        timer = setT(() => {
          void tick();
        }, interval) as ReturnType<typeof setTimeout>;
      }
    }
  };

  timer = setT(() => {
    void tick();
  }, interval) as ReturnType<typeof setTimeout>;

  return {
    stop: () => {
      stopped = true;
      if (timer) {
        clearT(timer);
        timer = null;
      }
    },
  };
}
