// Static configured-state probe for the discovery path. Returns true when an
// OAuth access token is present in the environment so OpenClaw can mark the
// channel as configured without loading the full runtime.

export function hasTelboxConfiguredState(params: { env?: NodeJS.ProcessEnv }): boolean {
  return (
    typeof params.env?.TELBOX_ACCESS_TOKEN === "string" &&
    params.env.TELBOX_ACCESS_TOKEN.trim().length > 0
  );
}
