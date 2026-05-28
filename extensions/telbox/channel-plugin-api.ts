// Narrow re-export so the bundled channel-entry can load the plugin object
// without dragging the full Telbox API barrel into discovery-time loads.
export { telboxChannelPlugin } from "./src/channel.js";
