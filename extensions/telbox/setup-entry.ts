import { defineBundledChannelSetupEntry } from "openclaw/plugin-sdk/channel-entry-contract";

// Lightweight setup-time entry — loaded during onboarding so OpenClaw can
// inspect the channel without pulling in the full Telbox runtime.
export default defineBundledChannelSetupEntry({
  importMetaUrl: import.meta.url,
  plugin: {
    specifier: "./channel-plugin-api.js",
    exportName: "telboxChannelPlugin",
  },
});
