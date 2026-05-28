// OAuth 2.1 device-code authorization for Telbox.
//
// CLI flow:
//   1. startDeviceFlow()           -> show user_code + verification_uri to user
//   2. pollForToken(deviceCode)    -> long-poll until token is granted/denied
//   3. refreshToken(refreshToken)  -> exchange a refresh token for a new access
//      token before/after expiry
//   4. revokeToken(token)          -> invalidate an access or refresh token
//
// The Telbox OAuth endpoints follow RFC 8628 with the standard polling-error
// codes (authorization_pending, slow_down, access_denied, expired_token).

import { request } from "undici";
import {
  OAuthDeviceCodeResponseSchema,
  OAuthErrorResponseSchema,
  OAuthTokenResponseSchema,
  type OAuthDeviceCodeResponse,
  type OAuthPollingError,
  type OAuthTokenResponse,
} from "./types.js";

const DEFAULT_API_BASE = "https://api.telbox.ai";

export type TelboxAuthOptions = {
  apiBase?: string;
  clientId: string;
  // Allow injecting a custom fetch impl for tests.
  fetchImpl?: typeof request;
};

export type DeviceFlowStart = OAuthDeviceCodeResponse & {
  // Convenience helper for the CLI: an instruction string with the user_code
  // embedded ready to print to stdout.
  instruction: string;
};

export type PollForTokenOptions = {
  /** Maximum total time to poll, in ms. Defaults to the device_code expiry. */
  totalTimeoutMs?: number;
  /** Hook called whenever the server returns slow_down (so the CLI can log). */
  onSlowDown?: (newIntervalMs: number) => void;
  /** AbortSignal lets the CLI cancel a polling loop on Ctrl-C. */
  signal?: AbortSignal;
  /** Override the polling interval (ms) the server told us to use. */
  initialIntervalMs?: number;
  /** Total expiry window from startDeviceFlow (`expires_in * 1000`). */
  expiresInMs?: number;
  /** Optional clock + sleep injection for tests. */
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

const TERMINAL_ERRORS: ReadonlySet<OAuthPollingError> = new Set([
  "access_denied",
  "expired_token",
]);

const POLLING_ERRORS: ReadonlySet<OAuthPollingError> = new Set([
  "authorization_pending",
  "slow_down",
  "access_denied",
  "expired_token",
]);

export class TelboxAuthError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "TelboxAuthError";
  }
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      const abortHandler = () => {
        clearTimeout(timer);
        reject(new TelboxAuthError("aborted", "polling aborted"));
      };
      if (signal.aborted) {
        clearTimeout(timer);
        reject(new TelboxAuthError("aborted", "polling aborted"));
        return;
      }
      signal.addEventListener("abort", abortHandler, { once: true });
    }
  });
}

async function postForm(
  url: string,
  body: Record<string, string>,
  fetchImpl: typeof request,
): Promise<{ statusCode: number; json: unknown }> {
  const params = new URLSearchParams(body).toString();
  const res = await fetchImpl(url, {
    method: "POST",
    body: params,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
  });
  const text = await res.body.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: "invalid_json", error_description: text };
    }
  }
  return { statusCode: res.statusCode, json };
}

/**
 * Begins the device-authorization flow. The caller (CLI) should display the
 * returned `user_code` + `verification_uri` to the user and then call
 * `pollForToken(device_code, …)`.
 */
export async function startDeviceFlow(
  opts: TelboxAuthOptions,
  scopes: readonly string[] = ["threads:read", "messages:write", "voice_notes:write"],
): Promise<DeviceFlowStart> {
  const apiBase = (opts.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? request;
  const { statusCode, json } = await postForm(
    `${apiBase}/v1/oauth/device_authorization`,
    {
      client_id: opts.clientId,
      scope: scopes.join(" "),
    },
    fetchImpl,
  );
  if (statusCode >= 400) {
    const err = OAuthErrorResponseSchema.safeParse(json);
    throw new TelboxAuthError(
      err.success ? err.data.error : "device_authorization_failed",
      err.success && err.data.error_description
        ? err.data.error_description
        : `device_authorization failed with HTTP ${statusCode}`,
      statusCode,
    );
  }
  const parsed = OAuthDeviceCodeResponseSchema.parse(json);
  return {
    ...parsed,
    instruction: `Open ${parsed.verification_uri} and enter ${parsed.user_code}`,
  };
}

/**
 * Polls the token endpoint until the user approves the device code, denies it,
 * or the code expires. Returns the access + refresh token on success. Throws
 * `TelboxAuthError` with `code='access_denied'` / `'expired_token'` on
 * terminal errors, or `code='aborted'` if the signal fires.
 */
export async function pollForToken(
  deviceCode: string,
  opts: TelboxAuthOptions & PollForTokenOptions,
): Promise<OAuthTokenResponse> {
  const apiBase = (opts.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? request;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const expiresInMs = opts.expiresInMs ?? 900_000;
  const totalTimeout = opts.totalTimeoutMs ?? expiresInMs;
  const startedAt = now();
  let intervalMs = opts.initialIntervalMs ?? 5_000;

  for (;;) {
    if (opts.signal?.aborted) {
      throw new TelboxAuthError("aborted", "polling aborted");
    }
    if (now() - startedAt > totalTimeout) {
      throw new TelboxAuthError("expired_token", "device-code polling exceeded timeout");
    }
    const { statusCode, json } = await postForm(
      `${apiBase}/v1/oauth/token`,
      {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: opts.clientId,
      },
      fetchImpl,
    );
    if (statusCode < 400) {
      return OAuthTokenResponseSchema.parse(json);
    }
    const errParsed = OAuthErrorResponseSchema.safeParse(json);
    const code = errParsed.success ? errParsed.data.error : "unknown_error";
    if (!POLLING_ERRORS.has(code as OAuthPollingError)) {
      throw new TelboxAuthError(
        code,
        errParsed.success && errParsed.data.error_description
          ? errParsed.data.error_description
          : `token endpoint failed with HTTP ${statusCode}`,
        statusCode,
      );
    }
    if (TERMINAL_ERRORS.has(code as OAuthPollingError)) {
      throw new TelboxAuthError(code, `device-code flow terminated: ${code}`, statusCode);
    }
    if (code === "slow_down") {
      intervalMs += 5_000;
      opts.onSlowDown?.(intervalMs);
    }
    await sleep(intervalMs, opts.signal);
  }
}

/**
 * Exchanges a refresh token for a new access token. Telbox issues a fresh
 * refresh token on every successful refresh (rotating refresh tokens).
 */
export async function refreshToken(
  refreshTokenValue: string,
  opts: TelboxAuthOptions,
): Promise<OAuthTokenResponse> {
  const apiBase = (opts.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? request;
  const { statusCode, json } = await postForm(
    `${apiBase}/v1/oauth/token`,
    {
      grant_type: "refresh_token",
      refresh_token: refreshTokenValue,
      client_id: opts.clientId,
    },
    fetchImpl,
  );
  if (statusCode >= 400) {
    const err = OAuthErrorResponseSchema.safeParse(json);
    throw new TelboxAuthError(
      err.success ? err.data.error : "refresh_failed",
      err.success && err.data.error_description
        ? err.data.error_description
        : `refresh failed with HTTP ${statusCode}`,
      statusCode,
    );
  }
  return OAuthTokenResponseSchema.parse(json);
}

/**
 * Revokes an access or refresh token. RFC 7009 — the endpoint always returns
 * 200 on a recognised token, regardless of whether it was already revoked.
 */
export async function revokeToken(
  token: string,
  tokenTypeHint: "access_token" | "refresh_token",
  opts: TelboxAuthOptions,
): Promise<void> {
  const apiBase = (opts.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? request;
  const { statusCode } = await postForm(
    `${apiBase}/v1/oauth/revoke`,
    {
      token,
      token_type_hint: tokenTypeHint,
      client_id: opts.clientId,
    },
    fetchImpl,
  );
  // RFC 7009: 200 means success or unknown-token; only treat 5xx + auth errors
  // as failure.
  if (statusCode >= 500 || statusCode === 401 || statusCode === 403) {
    throw new TelboxAuthError(
      "revoke_failed",
      `revoke endpoint failed with HTTP ${statusCode}`,
      statusCode,
    );
  }
}
