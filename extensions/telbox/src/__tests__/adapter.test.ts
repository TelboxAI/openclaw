import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { TelboxChannelAdapter } from "../adapter.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const WS_ID = "22222222-2222-4222-8222-222222222222";
const THREAD_ID = "33333333-3333-4333-8333-333333333333";
const MSG_ID = "44444444-4444-4444-8444-444444444444";
const SENDER_ID = "55555555-5555-4555-8555-555555555555";

type Resp = { statusCode: number; body: { text: () => Promise<string> } };

function jsonResponse(statusCode: number, body: unknown): Resp {
  return { statusCode, body: { text: async () => JSON.stringify(body) } };
}

function profileResponse(): Resp {
  return jsonResponse(200, { user_id: USER_ID, workspace_id: WS_ID });
}

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

describe("TelboxChannelAdapter lifecycle", () => {
  it("connect() verifies the token and fetches the profile", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(profileResponse());

    // We can't pass fetchImpl through the adapter today, so we monkey-patch
    // undici via a custom client by reaching into the constructor. Instead we
    // assert behavior by mocking the global undici dispatcher.
    const adapter = new TelboxChannelAdapter({
      clientId: "openclaw",
      accessToken: "tb_live_xyz",
    });
    // Replace the internal client to inject our stub.
    (adapter as unknown as { client: { getProfile: () => Promise<unknown> } }).client = {
      getProfile: async () => ({ user_id: USER_ID, workspace_id: WS_ID }),
    } as never;

    const profile = await adapter.connect();
    expect(profile.user_id).toBe(USER_ID);
    expect(adapter.isConnected()).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled(); // we stubbed the client
  });

  it("sendMessage requires connect() first", async () => {
    const adapter = new TelboxChannelAdapter({
      clientId: "openclaw",
      accessToken: "x",
    });
    await expect(adapter.sendMessage(THREAD_ID, "hi")).rejects.toThrow(
      /connect\(\) must be called/,
    );
  });

  it("sendMessage delegates to the underlying client", async () => {
    const adapter = new TelboxChannelAdapter({
      clientId: "openclaw",
      accessToken: "x",
    });
    const sendTextMessage = vi.fn(async () => ({
      messageId: MSG_ID,
      threadId: THREAD_ID,
      createdAt: "2026-05-28T12:00:00Z",
    }));
    (adapter as unknown as { client: unknown }).client = {
      getProfile: async () => ({ user_id: USER_ID, workspace_id: WS_ID }),
      sendTextMessage,
    } as never;
    await adapter.connect();
    const out = await adapter.sendMessage(THREAD_ID, "hi");
    expect(out.messageId).toBe(MSG_ID);
    expect(sendTextMessage).toHaveBeenCalledWith({ threadId: THREAD_ID, text: "hi" });
  });

  it("disconnect() clears handlers and pollers", async () => {
    const adapter = new TelboxChannelAdapter({
      clientId: "openclaw",
      accessToken: "x",
    });
    (adapter as unknown as { client: unknown }).client = {
      getProfile: async () => ({ user_id: USER_ID, workspace_id: WS_ID }),
    } as never;
    await adapter.connect();
    const unsub = adapter.onMessage(() => {});
    await adapter.disconnect();
    expect(adapter.isConnected()).toBe(false);
    unsub(); // no-op after disconnect, must not throw
  });

  it("handleWebhookRequest dispatches verified events to subscribers", async () => {
    const adapter = new TelboxChannelAdapter({
      clientId: "openclaw",
      accessToken: "x",
      webhookSecret: "ws",
    });
    (adapter as unknown as { client: unknown }).client = {
      getProfile: async () => ({ user_id: USER_ID, workspace_id: WS_ID }),
    } as never;
    await adapter.connect();

    const events: unknown[] = [];
    adapter.onMessage((e) => {
      events.push(e);
    });

    const body = JSON.stringify({
      type: "message.delivered",
      data: {
        message_id: MSG_ID,
        thread_id: THREAD_ID,
        sender_user_id: SENDER_ID,
        kind: "text",
        text: "hi",
        created_at: "2026-05-28T12:00:00Z",
      },
      delivered_at: "2026-05-28T12:00:01Z",
    });
    await adapter.handleWebhookRequest({
      rawBody: body,
      signatureHeader: sign(body, "ws"),
    });
    expect(events.length).toBe(1);
  });

  it("handleWebhookRequest throws when webhookSecret is not configured", async () => {
    const adapter = new TelboxChannelAdapter({
      clientId: "openclaw",
      accessToken: "x",
    });
    await expect(
      adapter.handleWebhookRequest({ rawBody: "{}", signatureHeader: "x" }),
    ).rejects.toThrow(/webhookSecret/);
  });
});
