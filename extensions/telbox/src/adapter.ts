// The Telbox channel adapter.
//
// `TelboxChannelAdapter` is a stable, OAuth-aware wrapper around the Telbox
// REST client + webhook receiver + polling fallback. It is the seam OpenClaw's
// channel-plugin shell calls into to send outbound messages and observe
// inbound message events.
//
// Lifecycle:
//   const adapter = new TelboxChannelAdapter({ accessToken, clientId })
//   await adapter.connect()                            // verifies token, fetches profile
//   adapter.onMessage((event) => …)                    // subscribe
//   await adapter.sendMessage(threadId, "hello")       // send
//   await adapter.disconnect({ revoke: true })         // optional token revoke
//
// Reconnect: if `connect()` discovers an expired access token AND a refresh
// token is configured, it refreshes once before failing. Inbound subscription
// is webhook-first; the polling fallback can be enabled per-thread via
// `startPollingFor(threadId)`.

import {
  refreshToken as oauthRefreshToken,
  revokeToken as oauthRevokeToken,
  TelboxAuthError,
} from "./auth.js";
import { TelboxApiError, TelboxClient } from "./client.js";
import {
  receiveWebhook,
  startPolling,
  type PollingHandle,
  type ReceiveWebhookParams,
} from "./webhook-receiver.js";
import type { CanonicalInboundEvent, TelboxProfile } from "./types.js";

export type TelboxChannelAdapterOptions = {
  apiBase?: string;
  clientId: string;
  accessToken: string;
  refreshToken?: string;
  /** Workspace webhook signing secret — required to verify inbound webhooks. */
  webhookSecret?: string;
  /**
   * Optional callback fired whenever a refresh produces a new token pair.
   * The CLI persists these to keytar / libsecret.
   */
  onTokensRefreshed?: (next: {
    accessToken: string;
    refreshToken?: string;
    expiresAt: number;
  }) => void | Promise<void>;
  userAgent?: string;
};

export type InboundMessageHandler = (event: CanonicalInboundEvent) => void | Promise<void>;

export type SendOptions = {
  idempotencyKey?: string;
};

export class TelboxChannelAdapter {
  private accessToken: string;
  private refreshTokenValue: string | undefined;
  private client: TelboxClient;
  private connected = false;
  private profile: TelboxProfile | null = null;
  private readonly handlers = new Set<InboundMessageHandler>();
  private readonly pollingHandles = new Map<string, PollingHandle>();

  constructor(private readonly opts: TelboxChannelAdapterOptions) {
    this.accessToken = opts.accessToken;
    this.refreshTokenValue = opts.refreshToken;
    this.client = this.buildClient();
  }

  private buildClient(): TelboxClient {
    return new TelboxClient({
      ...(this.opts.apiBase ? { apiBase: this.opts.apiBase } : {}),
      accessToken: this.accessToken,
      ...(this.opts.userAgent ? { userAgent: this.opts.userAgent } : {}),
    });
  }

  /**
   * Verifies the access token by hitting `GET /v1/me`. If the token is
   * expired and a refresh token is available, refreshes once and retries.
   */
  async connect(): Promise<TelboxProfile> {
    try {
      this.profile = await this.client.getProfile();
    } catch (err) {
      if (err instanceof TelboxApiError && err.status === 401 && this.refreshTokenValue) {
        await this.refreshAccessToken();
        this.profile = await this.client.getProfile();
      } else {
        throw err;
      }
    }
    this.connected = true;
    return this.profile;
  }

  /**
   * Cleans up timers + subscriptions. If `revoke: true` is passed and a token
   * is available, revokes it at the OAuth endpoint as well.
   */
  async disconnect(opts?: { revoke?: boolean }): Promise<void> {
    for (const handle of this.pollingHandles.values()) {
      handle.stop();
    }
    this.pollingHandles.clear();
    this.handlers.clear();
    this.connected = false;
    if (opts?.revoke) {
      const revokes: Array<Promise<void>> = [];
      if (this.refreshTokenValue) {
        revokes.push(
          oauthRevokeToken(this.refreshTokenValue, "refresh_token", {
            ...(this.opts.apiBase ? { apiBase: this.opts.apiBase } : {}),
            clientId: this.opts.clientId,
          }).catch(() => undefined),
        );
      }
      revokes.push(
        oauthRevokeToken(this.accessToken, "access_token", {
          ...(this.opts.apiBase ? { apiBase: this.opts.apiBase } : {}),
          clientId: this.opts.clientId,
        }).catch(() => undefined),
      );
      await Promise.all(revokes);
    }
  }

  /** True when `connect()` has succeeded and the adapter has a valid profile. */
  isConnected(): boolean {
    return this.connected;
  }

  /** Read-only profile snapshot captured during `connect()`. */
  getProfile(): TelboxProfile | null {
    return this.profile;
  }

  /**
   * Sends a text message to a Telbox thread. Voice send is intentionally out
   * of scope for v0; the adapter routes everything through the text endpoint.
   * The receiving Telbox client treats agent-sent text as a normal text
   * message.
   */
  async sendMessage(
    threadId: string,
    text: string,
    opts?: SendOptions,
  ): Promise<{ messageId: string }> {
    this.requireConnected();
    const out = await this.withTokenRefresh(() =>
      this.client.sendTextMessage({
        threadId,
        text,
        ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      }),
    );
    return { messageId: out.messageId };
  }

  /** Register a handler for inbound events (webhooks or polling fallback). */
  onMessage(handler: InboundMessageHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /**
   * Verify + dispatch a single inbound webhook request to all registered
   * handlers. Throws `WebhookVerificationError` on bad signature / schema.
   */
  async handleWebhookRequest(params: Omit<ReceiveWebhookParams, "secret">): Promise<void> {
    if (!this.opts.webhookSecret) {
      throw new Error("telbox adapter: webhookSecret not configured");
    }
    const event = receiveWebhook({ ...params, secret: this.opts.webhookSecret });
    await this.dispatchEvent(event);
  }

  /**
   * Enable the polling fallback for a specific thread. Returns a stop handle
   * the caller can invoke to cancel. The adapter remembers the handle so
   * `disconnect()` can stop every poller cleanly.
   */
  startPollingFor(threadId: string, intervalMs?: number): PollingHandle {
    this.requireConnected();
    if (this.pollingHandles.has(threadId)) {
      return this.pollingHandles.get(threadId)!;
    }
    const handle = startPolling({
      client: this.client,
      threadId,
      ...(intervalMs !== undefined ? { intervalMs } : {}),
      onEvent: (event) => this.dispatchEvent(event),
      onError: (_err) => {
        // Polling errors are best-effort; we swallow them so an intermittent
        // 5xx doesn't kill the loop. A future revision should surface these
        // through the OpenClaw status sink.
      },
    });
    this.pollingHandles.set(threadId, handle);
    return {
      stop: () => {
        handle.stop();
        this.pollingHandles.delete(threadId);
      },
    };
  }

  // ---- internals ------------------------------------------------------------

  private async dispatchEvent(event: CanonicalInboundEvent): Promise<void> {
    for (const handler of this.handlers) {
      try {
        await handler(event);
      } catch {
        // Handlers must not break each other; swallow + continue.
      }
    }
  }

  private requireConnected() {
    if (!this.connected) {
      throw new Error("telbox adapter: connect() must be called before sending");
    }
  }

  private async refreshAccessToken(): Promise<void> {
    if (!this.refreshTokenValue) {
      throw new TelboxAuthError("no_refresh_token", "no refresh token configured");
    }
    const result = await oauthRefreshToken(this.refreshTokenValue, {
      ...(this.opts.apiBase ? { apiBase: this.opts.apiBase } : {}),
      clientId: this.opts.clientId,
    });
    this.accessToken = result.access_token;
    if (result.refresh_token) {
      this.refreshTokenValue = result.refresh_token;
    }
    this.client = this.buildClient();
    if (this.opts.onTokensRefreshed) {
      await this.opts.onTokensRefreshed({
        accessToken: result.access_token,
        ...(result.refresh_token ? { refreshToken: result.refresh_token } : {}),
        expiresAt: Date.now() + result.expires_in * 1000,
      });
    }
  }

  /** Runs `fn` and, on a single 401, refreshes the token and retries once. */
  private async withTokenRefresh<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof TelboxApiError && err.status === 401 && this.refreshTokenValue) {
        await this.refreshAccessToken();
        return await fn();
      }
      throw err;
    }
  }
}
