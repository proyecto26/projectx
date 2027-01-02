export type TemporalSecurity = { tls?: true; apiKey?: string };

/**
 * Connection options for a Temporal server that needs TLS or an API key, such
 * as Temporal Cloud. Empty without TEMPORAL_TLS and TEMPORAL_API_KEY.
 */
export function temporalSecurity(
  env: NodeJS.ProcessEnv = process.env,
): TemporalSecurity {
  const tls = env.TEMPORAL_TLS?.trim() || "false";
  if (tls !== "true" && tls !== "false")
    throw new Error('Invalid TEMPORAL_TLS, use "true" or "false"');
  const apiKey = env.TEMPORAL_API_KEY?.trim();
  // A key is never sent in plain text
  if (apiKey) return { tls: true, apiKey };
  return tls === "true" ? { tls: true } : {};
}
