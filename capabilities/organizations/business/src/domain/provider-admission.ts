/**
 * Shared Merit AI budget for one workspace. Assistant model steps and AI reviews spend it
 * together. Revisit the caps after real use. The review input ceiling is the other number to
 * revisit if legitimate applications are refused as too long.
 */
export const providerAdmissionLimits = {
  inFlight: 2,
  hourly: 60,
  daily: 300,
  /** Unfinished calls and review leases older than this no longer hold a slot. */
  leaseWindowMs: 150_000,
  /**
   * How long a provider request is allowed to run. A review is not sent unless the lease still
   * has this long left, and the request aborts when the lease ends.
   */
  providerTimeoutMs: 90_000,
  reviewInputCharacters: 400_000,
  /** An assistant watch stream asks the client to reconnect after this long. */
  watchLifetimeMs: 10 * 60 * 1000,
} as const;

export type ProviderAdmissionRefusal = "in_flight" | "hourly" | "daily";

/** A refused admission and, for the hourly and daily caps, when the oldest counted call ages out. */
export type ProviderAdmissionBlock =
  | { reason: "in_flight" }
  | { reason: "hourly" | "daily"; retryAt: string };
