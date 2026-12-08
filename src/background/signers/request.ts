// A signing request is bound to the network and account it was made on: the approval payload
// carries them, the page shows and plans with them, and page and background both refuse the request
// once the wallet's network or account is no longer the same.

export interface RequestContext {
  networkPassphrase: string
  networkId: string
  networkName: string
  publicKey: string
}

/** The approval payload fields that bind a request to its network and account. */
export function requestFields(
  network: { id: string; name: string; passphrase: string },
  publicKey: string
): Record<string, string> {
  return {
    networkPassphrase: network.passphrase,
    networkId: network.id,
    networkName: network.name,
    publicKey,
  }
}

/** The request's network and account from its approval payload, or null when any is missing. */
export function requestContextOf(
  payload: Record<string, string> | undefined
): RequestContext | null {
  const { networkPassphrase, networkId, networkName, publicKey } = payload ?? {}
  if (!networkPassphrase || !networkId || !networkName || !publicKey) return null
  return { networkPassphrase, networkId, networkName, publicKey }
}

/**
 * What changed in the wallet since the request was made, network first; empty when it is still on
 * the same network and account. A locked wallet (no account) counts as an account change.
 */
export function requestChanges(
  request: { networkPassphrase: string; publicKey: string },
  live: { networkPassphrase: string; publicKey: string | null }
): ('network' | 'account')[] {
  const changes: ('network' | 'account')[] = []
  if (live.networkPassphrase !== request.networkPassphrase) changes.push('network')
  if (live.publicKey !== request.publicKey) changes.push('account')
  return changes
}
