// OpenClaw channel-plugin shell for Telbox.
//
// Day-13 v0: ship the OAuth + REST + webhook plumbing under a minimal
// ChannelPlugin shell so OpenClaw can recognise the channel id and surface it
// in discovery / setup. The deeper outbound + security wiring is intentionally
// deferred to day 14 / the PR-review pass, where it will be informed by what
// OpenClaw's maintainers actually want the E2E channel to expose (e.g.
// allowlists, threading semantics, message live capabilities). The pieces
// that *do* land today — the standalone `TelboxChannelAdapter`, the OAuth
// device flow, the REST client, the webhook receiver, the polling fallback,
// and the translator — are all callable from the CLI today via the public
// barrel in `./src/index.ts` and are individually unit-tested.

import {
  createChannelPluginBase,
  createChatChannelPlugin,
  type ChannelPlugin,
  type OpenClawConfig,
} from "openclaw/plugin-sdk/channel-core";
import { TelboxClient } from "./client.js";

const CHANNEL_ID = "telbox";

export type ResolvedTelboxAccount = {
  accountId: string | null;
  accessToken: string;
  refreshToken: string | null;
  clientId: string;
  webhookSecret: string | null;
};

function getTelboxSection(cfg: OpenClawConfig): Record<string, unknown> {
  const channels = (cfg as { channels?: Record<string, unknown> }).channels ?? {};
  const section = (channels as Record<string, unknown>)[CHANNEL_ID];
  if (section && typeof section === "object") {
    return section as Record<string, unknown>;
  }
  return {};
}

function readString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function resolveAccount(
  cfg: OpenClawConfig,
  accountId?: string | null,
): ResolvedTelboxAccount {
  const section = getTelboxSection(cfg);
  // Multi-account is straightforward but out-of-scope for v0; we fall back to
  // the default-account fields.
  const accounts = section.accounts as Record<string, Record<string, unknown>> | undefined;
  const accountSection = accountId && accounts ? accounts[accountId] : undefined;

  const accessToken =
    readString(accountSection ?? {}, "accessToken") ?? readString(section, "accessToken");
  const refreshToken =
    readString(accountSection ?? {}, "refreshToken") ?? readString(section, "refreshToken");
  const clientId =
    readString(accountSection ?? {}, "clientId") ?? readString(section, "clientId");
  const webhookSecret =
    readString(accountSection ?? {}, "webhookSecret") ?? readString(section, "webhookSecret");

  if (!accessToken) {
    throw new Error(
      "telbox channel: accessToken is required (run `openclaw config add telbox` to obtain one via the device-code flow)",
    );
  }
  if (!clientId) {
    throw new Error("telbox channel: clientId is required");
  }
  return {
    accountId: accountId ?? null,
    accessToken,
    refreshToken,
    clientId,
    webhookSecret,
  };
}

function inspectAccount(cfg: OpenClawConfig, accountId?: string | null) {
  const section = getTelboxSection(cfg);
  const accounts = section.accounts as Record<string, Record<string, unknown>> | undefined;
  const accountSection = accountId && accounts ? accounts[accountId] : undefined;
  const accessToken =
    readString(accountSection ?? {}, "accessToken") ?? readString(section, "accessToken");
  return {
    enabled: accessToken != null,
    configured: accessToken != null,
    tokenStatus: accessToken ? "available" : "missing",
  };
}

// Minimal setup adapter — `applyAccountConfig` is the only strictly-required
// hook. It writes the device-flow result into the channel config section so
// the runtime can read it back on the next load.
type SetupInputShape = {
  accessToken?: string;
  refreshToken?: string;
  clientId?: string;
  webhookSecret?: string;
};

function applyAccountConfig(params: {
  cfg: OpenClawConfig;
  accountId: string;
  input: SetupInputShape;
}): OpenClawConfig {
  // Shallow merge the channel section without disturbing other channels.
  const cfgClone = { ...params.cfg } as OpenClawConfig & {
    channels?: Record<string, unknown>;
  };
  const channels = { ...((cfgClone.channels as Record<string, unknown>) ?? {}) };
  const existing = (channels[CHANNEL_ID] as Record<string, unknown>) ?? {};
  channels[CHANNEL_ID] = {
    ...existing,
    ...(params.input.accessToken !== undefined
      ? { accessToken: params.input.accessToken }
      : {}),
    ...(params.input.refreshToken !== undefined
      ? { refreshToken: params.input.refreshToken }
      : {}),
    ...(params.input.clientId !== undefined ? { clientId: params.input.clientId } : {}),
    ...(params.input.webhookSecret !== undefined
      ? { webhookSecret: params.input.webhookSecret }
      : {}),
  };
  cfgClone.channels = channels;
  return cfgClone;
}

/**
 * The exported plugin object. Only the minimum surface OpenClaw needs to
 * recognise the channel in discovery / setup is wired today; the deep
 * adapters (security/pairing/threading/full outbound) intentionally land in
 * a follow-up after PR review feedback shapes the contract.
 */
// The base object is assembled via `createChannelPluginBase` (which marks
// everything but `id`/`meta`/`setup` as optional) and then cast into the
// `createChatChannelPlugin` base slot — the cast follows the same pattern the
// bundled `signal` plugin uses to bridge the looser SDK base return type into
// the chat-plugin builder's stricter input type.
const telboxBase = createChannelPluginBase<ResolvedTelboxAccount>({
  id: CHANNEL_ID,
  setup: {
    applyAccountConfig: ({ cfg, accountId, input }) =>
      applyAccountConfig({
        cfg,
        accountId,
        input: input as SetupInputShape,
      }),
  },
  config: {
    listAccountIds: (cfg) => {
      const section = getTelboxSection(cfg);
      const accounts = section.accounts as Record<string, unknown> | undefined;
      return accounts ? Object.keys(accounts) : [];
    },
    resolveAccount,
    inspectAccount,
    hasConfiguredState: ({ cfg, env }) => {
      if (env?.TELBOX_ACCESS_TOKEN && env.TELBOX_ACCESS_TOKEN.trim().length > 0) {
        return true;
      }
      const section = getTelboxSection(cfg);
      return readString(section, "accessToken") !== null;
    },
  },
});

/**
 * The exported plugin object. Only the minimum surface OpenClaw needs to
 * recognise the channel in discovery / setup is wired today; the deep
 * adapters (security/pairing/threading/full outbound) intentionally land in
 * a follow-up after PR review feedback shapes the contract.
 */
export const telboxChannelPlugin: ChannelPlugin<ResolvedTelboxAccount> =
  createChatChannelPlugin<ResolvedTelboxAccount>({
    // `createChannelPluginBase`'s return type marks fields like `config` as
    // optional, but `createChatChannelPlugin` wants them required-when-present.
    // The cast matches the runtime contract: we *do* pass `config` and
    // `setup`, the type system just can't narrow that here without a generic.
    base: telboxBase as Parameters<
      typeof createChatChannelPlugin<ResolvedTelboxAccount>
    >[0]["base"],

    // Outbound: route through the REST client. This is the single seam that
    // makes the channel usable end-to-end; deeper adapter capabilities (media,
    // polls, live preview) are deferred.
    outbound: {
      attachedResults: {
        channel: CHANNEL_ID,
        sendText: async ({ to, text, accountId, cfg }) => {
          const account = resolveAccount(cfg, accountId);
          const client = new TelboxClient({
            accessToken: account.accessToken,
          });
          const result = await client.sendTextMessage({ threadId: to, text });
          return { messageId: result.messageId };
        },
      },
      base: {
        // No media / polls for v0. `deliveryMode: "direct"` says the channel
        // sends directly to the platform (not via OpenClaw's gateway). That's
        // the right shape for an external REST API.
        deliveryMode: "direct",
      },
    },
  });
