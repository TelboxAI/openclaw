import { defineBundledChannelEntry } from "openclaw/plugin-sdk/channel-entry-contract";

// Bundled channel entry — discovery loads this first, then resolves the
// `plugin` specifier when the channel is enabled. Keep this file
// import-graph-narrow.
export default defineBundledChannelEntry({
  id: "telbox",
  name: "Telbox",
  description: "Telbox end-to-end-encrypted voice messaging channel",
  importMetaUrl: import.meta.url,
  plugin: {
    specifier: "./channel-plugin-api.js",
    exportName: "telboxChannelPlugin",
  },
});
