export type GateState = 'waiting' | 'match' | 'mismatch'

/** True when the background answered with a version other than this page's, or with none. */
export function isVersionMismatch(pageVersion: string, response: unknown): boolean {
  return (
    typeof response === 'object' &&
    response !== null &&
    (response as { version?: unknown }).version !== pageVersion
  )
}

/** What one status answer means for the page; no answer yet means asking again. */
export function gateStateOf(pageVersion: string, response: unknown, failed: boolean): GateState {
  if (failed || typeof response !== 'object' || response === null) return 'waiting'
  return isVersionMismatch(pageVersion, response) ? 'mismatch' : 'match'
}
