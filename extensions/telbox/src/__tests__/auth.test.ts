import { describe, expect, it, vi } from "vitest";
import {
  pollForToken,
  refreshToken,
  revokeToken,
  startDeviceFlow,
  TelboxAuthError,
} from "../auth.js";

type FetchStub = (...args: unknown[]) => Promise<{
  statusCode: number;
  body: { text: () => Promise<string> };
}>;

function jsonResponse(statusCode: number, body: unknown): {
  statusCode: number;
  body: { text: () => Promise<string> };
} {
  return {
    statusCode,
    body: { text: async () => JSON.stringify(body) },
  };
}

describe("startDeviceFlow", () => {
  it("returns user_code + verification_uri + a printable instruction", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          device_code: "dev-123",
          user_code: "ABCD-EFGH",
          verification_uri: "https://telbox.ai/oauth/device",
          expires_in: 900,
          interval: 5,
        }),
      );

    const out = await startDeviceFlow({
      clientId: "openclaw",
      fetchImpl: fetchImpl as never,
    });
    expect(out.device_code).toBe("dev-123");
    expect(out.user_code).toBe("ABCD-EFGH");
    expect(out.instruction).toContain("ABCD-EFGH");
    expect(out.instruction).toContain("https://telbox.ai/oauth/device");
  });

  it("throws TelboxAuthError on 4xx", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(400, { error: "invalid_client", error_description: "no such client" }),
      );
    await expect(
      startDeviceFlow({ clientId: "x", fetchImpl: fetchImpl as never }),
    ).rejects.toMatchObject({ name: "TelboxAuthError", code: "invalid_client" });
  });
});

describe("pollForToken", () => {
  it("returns the token pair on approval (happy path)", async () => {
    const fetchImpl: FetchStub = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        access_token: "tb_live_xyz",
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: "tb_refresh_abc",
        scope: "threads:read messages:write voice_notes:write",
      }),
    );
    const token = await pollForToken("dev-1", {
      clientId: "openclaw",
      fetchImpl: fetchImpl as never,
      sleep: async () => {},
      now: () => 0,
    });
    expect(token.access_token).toBe("tb_live_xyz");
    expect(token.refresh_token).toBe("tb_refresh_abc");
  });

  it("retries on authorization_pending then succeeds", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(400, { error: "authorization_pending" }))
      .mockResolvedValueOnce(jsonResponse(400, { error: "authorization_pending" }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          access_token: "tb_live_xyz",
          expires_in: 3600,
        }),
      );
    let sleeps = 0;
    const token = await pollForToken("dev-1", {
      clientId: "openclaw",
      fetchImpl: fetchImpl as never,
      sleep: async () => {
        sleeps += 1;
      },
      now: () => 0,
    });
    expect(token.access_token).toBe("tb_live_xyz");
    expect(sleeps).toBeGreaterThanOrEqual(2);
  });

  it("respects slow_down by widening the interval", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(400, { error: "slow_down" }))
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "ok", expires_in: 3600 }));
    const intervals: number[] = [];
    const onSlowDown = vi.fn((ms: number) => intervals.push(ms));
    await pollForToken("dev-1", {
      clientId: "openclaw",
      fetchImpl: fetchImpl as never,
      sleep: async () => {},
      now: () => 0,
      initialIntervalMs: 5_000,
      onSlowDown,
    });
    expect(onSlowDown).toHaveBeenCalledWith(10_000);
    expect(intervals).toEqual([10_000]);
  });

  it("throws TelboxAuthError on access_denied", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(400, { error: "access_denied" }));
    await expect(
      pollForToken("dev-1", {
        clientId: "openclaw",
        fetchImpl: fetchImpl as never,
        sleep: async () => {},
        now: () => 0,
      }),
    ).rejects.toMatchObject({ name: "TelboxAuthError", code: "access_denied" });
  });

  it("throws expired_token after the timeout window", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValue(jsonResponse(400, { error: "authorization_pending" }));
    let now = 0;
    await expect(
      pollForToken("dev-1", {
        clientId: "openclaw",
        fetchImpl: fetchImpl as never,
        sleep: async () => {
          now += 100;
        },
        now: () => now,
        totalTimeoutMs: 50,
      }),
    ).rejects.toMatchObject({ name: "TelboxAuthError", code: "expired_token" });
  });
});

describe("refreshToken", () => {
  it("exchanges a refresh token for a new access token", async () => {
    const fetchImpl: FetchStub = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        access_token: "tb_live_new",
        expires_in: 3600,
        refresh_token: "tb_refresh_new",
      }),
    );
    const out = await refreshToken("tb_refresh_old", {
      clientId: "openclaw",
      fetchImpl: fetchImpl as never,
    });
    expect(out.access_token).toBe("tb_live_new");
    expect(out.refresh_token).toBe("tb_refresh_new");
  });

  it("surfaces invalid_grant as TelboxAuthError", async () => {
    const fetchImpl: FetchStub = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(400, { error: "invalid_grant" }));
    await expect(
      refreshToken("bad", { clientId: "openclaw", fetchImpl: fetchImpl as never }),
    ).rejects.toBeInstanceOf(TelboxAuthError);
  });
});

describe("revokeToken", () => {
  it("treats 200 as success", async () => {
    const fetchImpl: FetchStub = vi.fn().mockResolvedValueOnce(jsonResponse(200, {}));
    await expect(
      revokeToken("t", "access_token", {
        clientId: "openclaw",
        fetchImpl: fetchImpl as never,
      }),
    ).resolves.toBeUndefined();
  });

  it("throws on 5xx", async () => {
    const fetchImpl: FetchStub = vi.fn().mockResolvedValueOnce(jsonResponse(503, {}));
    await expect(
      revokeToken("t", "access_token", {
        clientId: "openclaw",
        fetchImpl: fetchImpl as never,
      }),
    ).rejects.toBeInstanceOf(TelboxAuthError);
  });
});
