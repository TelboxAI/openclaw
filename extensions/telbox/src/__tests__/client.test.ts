import { describe, expect, it, vi } from "vitest";
import { TelboxApiError, TelboxClient } from "../client.js";

type FetchStub = (...args: unknown[]) => Promise<{
  statusCode: number;
  body: { text: () => Promise<string> };
}>;

function jsonResponse(statusCode: number, body: unknown) {
  return {
    statusCode,
    body: { text: async () => JSON.stringify(body) },
  };
}

const VALID_UUID = "11111111-1111-4111-8111-111111111111";
const OTHER_UUID = "22222222-2222-4222-8222-222222222222";
const SENDER_UUID = "33333333-3333-4333-8333-333333333333";

describe("TelboxClient", () => {
  it("attaches the Bearer token to every request", async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init: { headers: Record<string, string> }) => {
      expect(init.headers.authorization).toBe("Bearer tb_live_xyz");
      return jsonResponse(200, {
        user_id: VALID_UUID,
        workspace_id: OTHER_UUID,
      });
    }) as unknown as FetchStub;

    const client = new TelboxClient({
      accessToken: "tb_live_xyz",
      fetchImpl: fetchImpl as never,
    });
    await client.getProfile();
    expect(fetchImpl).toHaveBeenCalled();
  });

  it("parses /v1/me into a typed profile", async () => {
    const fetchImpl: FetchStub = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        user_id: VALID_UUID,
        workspace_id: OTHER_UUID,
        display_name: "Wale",
      }),
    );
    const client = new TelboxClient({
      accessToken: "x",
      fetchImpl: fetchImpl as never,
    });
    const profile = await client.getProfile();
    expect(profile.user_id).toBe(VALID_UUID);
    expect(profile.display_name).toBe("Wale");
  });

  it("throws TelboxApiError with status on 401", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, { detail: "invalid_token" }));
    const client = new TelboxClient({
      accessToken: "x",
      fetchImpl: fetchImpl as never,
    });
    await expect(client.getProfile()).rejects.toMatchObject({
      name: "TelboxApiError",
      status: 401,
    });
  });

  it("throws TelboxApiError on 429 with the detail message", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { detail: "rate limit exceeded" }));
    const client = new TelboxClient({
      accessToken: "x",
      fetchImpl: fetchImpl as never,
    });
    await expect(client.getProfile()).rejects.toMatchObject({
      status: 429,
      message: "rate limit exceeded",
    });
  });

  it("propagates network errors from the fetch impl", async () => {
    const fetchImpl: FetchStub = vi.fn().mockRejectedValueOnce(new Error("ENETUNREACH"));
    const client = new TelboxClient({
      accessToken: "x",
      fetchImpl: fetchImpl as never,
    });
    await expect(client.getProfile()).rejects.toThrow("ENETUNREACH");
  });

  it("listThreads accepts both array and { items } shapes", async () => {
    const thread = {
      id: VALID_UUID,
      title: "Mom",
      kind: "direct",
      participant_user_ids: [],
    };
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { items: [thread] }))
      .mockResolvedValueOnce(jsonResponse(200, [thread]));
    const client = new TelboxClient({
      accessToken: "x",
      fetchImpl: fetchImpl as never,
    });
    expect((await client.listThreads()).length).toBe(1);
    expect((await client.listThreads()).length).toBe(1);
  });

  it("sendTextMessage maps the response to {messageId,threadId,createdAt}", async () => {
    const fetchImpl: FetchStub = vi.fn().mockResolvedValueOnce(
      jsonResponse(201, {
        id: VALID_UUID,
        thread_id: OTHER_UUID,
        sender_user_id: SENDER_UUID,
        kind: "text",
        content: "hi",
        created_at: "2026-05-28T12:00:00Z",
      }),
    );
    const client = new TelboxClient({
      accessToken: "x",
      fetchImpl: fetchImpl as never,
    });
    const out = await client.sendTextMessage({
      threadId: OTHER_UUID,
      text: "hi",
    });
    expect(out.messageId).toBe(VALID_UUID);
    expect(out.threadId).toBe(OTHER_UUID);
  });

  it("attaches Idempotency-Key when provided", async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init: { headers: Record<string, string> }) => {
      expect(init.headers["idempotency-key"]).toBe("k-1");
      return jsonResponse(201, {
        id: VALID_UUID,
        thread_id: OTHER_UUID,
        sender_user_id: SENDER_UUID,
        kind: "text",
        content: "hi",
        created_at: "2026-05-28T12:00:00Z",
      });
    }) as unknown as FetchStub;
    const client = new TelboxClient({
      accessToken: "x",
      fetchImpl: fetchImpl as never,
    });
    await client.sendTextMessage({
      threadId: OTHER_UUID,
      text: "hi",
      idempotencyKey: "k-1",
    });
  });
});

describe("TelboxApiError", () => {
  it("preserves status + body for upstream classification", () => {
    const err = new TelboxApiError(500, "boom", { detail: "x" });
    expect(err.status).toBe(500);
    expect(err.body).toEqual({ detail: "x" });
  });
});
