/**
 * Member API v1 is off unless a deployment explicitly enables a gate.
 * Writes are a separate gate from reads. MCP exposure is not one of these.
 */
export function memberApiReadsEnabled(): boolean {
  return process.env.MEMBER_API_V1_READS_ENABLED === 'true';
}

export function memberApiWritesEnabled(): boolean {
  return process.env.MEMBER_API_V1_WRITES_ENABLED === 'true';
}
