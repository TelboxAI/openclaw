// Thin HTTP client for the Telbox REST API.
//
// One method per endpoint we call. Every response is validated through zod so
// we fail loud on a schema drift rather than silently passing through garbage.
// Errors are normalised into `TelboxApiError` with status + body for upstream
// retry/observability.

import { request } from "undici";
import {
  TelboxMessageSchema,
  TelboxProfileSchema,
  TelboxThreadSchema,
  type TelboxMessage,
  type TelboxProfile,
  type TelboxThread,
} from "./types.js";

const DEFAULT_API_BASE = "https://api.telbox.ai";

export class TelboxApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "TelboxApiError";
  }
}

export type TelboxClientOptions = {
  apiBase?: string;
  accessToken: string;
  fetchImpl?: typeof request;
  userAgent?: string;
};

export type SendTextMessageInput = {
  threadId: string;
  text: string;
  // Optional client-side dedupe id — Telbox will return the same message_id if
  // you POST twice with the same idempotency key inside the dedupe window.
  idempotencyKey?: string;
};

export type SendMessageResult = {
  messageId: string;
  threadId: string;
  createdAt: string;
};

const SendMessageResultSchema = TelboxMessageSchema.transform((m) => ({
  messageId: m.id,
  threadId: m.thread_id,
  createdAt: m.created_at,
}));

export class TelboxClient {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof request;
  private readonly userAgent: string;

  constructor(private readonly opts: TelboxClientOptions) {
    this.apiBase = (opts.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? request;
    this.userAgent = opts.userAgent ?? "openclaw-telbox/0.1.0";
  }

  private async call(params: {
    path: string;
    method?: "GET" | "POST" | "DELETE";
    query?: Record<string, string | number | undefined>;
    body?: unknown;
    extraHeaders?: Record<string, string>;
  }): Promise<unknown> {
    const url = new URL(`${this.apiBase}${params.path}`);
    if (params.query) {
      for (const [k, v] of Object.entries(params.query)) {
        if (v !== undefined && v !== null) {
          url.searchParams.set(k, String(v));
        }
      }
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.opts.accessToken}`,
      accept: "application/json",
      "user-agent": this.userAgent,
      ...(params.extraHeaders ?? {}),
    };
    let bodyText: string | undefined;
    if (params.body !== undefined) {
      bodyText = JSON.stringify(params.body);
      headers["content-type"] = "application/json";
    }
    const res = await this.fetchImpl(url.toString(), {
      method: params.method ?? "GET",
      ...(bodyText !== undefined ? { body: bodyText } : {}),
      headers,
    });
    const text = await res.body.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
    }
    if (res.statusCode >= 400) {
      const message =
        typeof json === "object" && json !== null && "detail" in json
          ? String((json as { detail: unknown }).detail)
          : `Telbox API ${params.method ?? "GET"} ${params.path} -> HTTP ${res.statusCode}`;
      throw new TelboxApiError(res.statusCode, message, json);
    }
    return json;
  }

  async getProfile(): Promise<TelboxProfile> {
    const raw = await this.call({ path: "/v1/me" });
    return TelboxProfileSchema.parse(raw);
  }

  async listThreads(params?: { limit?: number; cursor?: string }): Promise<TelboxThread[]> {
    const raw = (await this.call({
      path: "/v1/threads",
      query: { limit: params?.limit, cursor: params?.cursor },
    })) as { items?: unknown[] } | unknown[];
    const items = Array.isArray(raw) ? raw : (raw.items ?? []);
    return items.map((row) => TelboxThreadSchema.parse(row));
  }

  async listMessages(params: {
    threadId: string;
    limit?: number;
    /** ISO-8601 cursor; only messages newer than this are returned. */
    since?: string;
  }): Promise<TelboxMessage[]> {
    const raw = (await this.call({
      path: `/v1/threads/${encodeURIComponent(params.threadId)}/messages`,
      query: { limit: params.limit, since: params.since },
    })) as { items?: unknown[] } | unknown[];
    const items = Array.isArray(raw) ? raw : (raw.items ?? []);
    return items.map((row) => TelboxMessageSchema.parse(row));
  }

  async sendTextMessage(input: SendTextMessageInput): Promise<SendMessageResult> {
    const extraHeaders: Record<string, string> = {};
    if (input.idempotencyKey) {
      extraHeaders["idempotency-key"] = input.idempotencyKey;
    }
    const raw = await this.call({
      path: "/v1/messages/send",
      method: "POST",
      body: {
        thread_id: input.threadId,
        kind: "text",
        text: input.text,
      },
      extraHeaders,
    });
    return SendMessageResultSchema.parse(raw);
  }
}
