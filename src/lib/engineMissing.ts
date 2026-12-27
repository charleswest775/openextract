/**
 * Whether a failed call's message says a part of OpenExtract is missing (electron/sidecar.ts
 * PART_MISSING). It already says what to do, so it's shown as it is, and trying again or
 * reopening the app doesn't help.
 */
export function partMissing(error: string): boolean {
  return /^Part of OpenExtract is missing\b/.test(error);
}
