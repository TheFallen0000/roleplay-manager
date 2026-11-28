/**
 * Shared key for the S139 calibration cache. Kept in the domain so application
 * use cases can record observations without importing infrastructure.
 */
export const buildTokenCalibrationKey = (
  conversationId: string,
  provider: string,
  instanceId: string | null | undefined,
  model: string | null | undefined,
): string =>
  [conversationId, provider, instanceId ?? "", model ?? ""].join(":")
