import { Keypair, TransactionBuilder, authorizeEntry, hash } from '@stellar/stellar-sdk'
import {
  addressNodes,
  decodeAuthEntry,
  describeTransaction,
  isShowable,
  planAuthEntry,
} from './describe'

// Per-family signing boundary: code that turns key material into signatures
// lives here, so adding a chain family means adding a signer module instead
// of another inline Keypair call site in the service router.

// Signs only what the approval page could show: the same exact decode runs first, so a request
// that reaches the signer without passing the page is refused just the same.
export function signTransactionXdr(xdr: string, networkPassphrase: string, secret: string): string {
  if (!isShowable(describeTransaction(xdr))) throw new Error('An operation cannot be shown')
  const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase)
  tx.sign(Keypair.fromSecret(secret))
  return tx.toEnvelope().toXDR('base64')
}

const SEP53_PREFIX = 'Stellar Signed Message:\n'

// SEP-53: sign SHA-256(prefix || message), never the raw bytes. Raw signing would
// let a dApp pass a transaction hash off as a "message" and get it signed.
export function signMessageSep53(message: string, secret: string): string {
  const payload = Buffer.concat([Buffer.from(SEP53_PREFIX, 'utf8'), Buffer.from(message, 'utf8')])
  return Keypair.fromSecret(secret).sign(hash(payload)).toString('base64')
}

/**
 * Signs the wallet's one node of an authorization entry with the entry's own expiration: the root
 * for ADDRESS and ADDRESS_V2, the wallet's own node for ADDRESS_WITH_DELEGATES. Throws when there
 * is no single such node, or when the result differs from the input in anything but that node's
 * signature.
 */
export async function signAuthEntryXdr(
  entryXdr: string,
  networkPassphrase: string,
  secret: string
): Promise<string> {
  const keypair = Keypair.fromSecret(secret)
  const plan = planAuthEntry(entryXdr, keypair.publicKey(), networkPassphrase)
  if (!plan.signable) throw new Error('This entry has no signature slot for this account')
  // The slot already holds this wallet's verified signature, so signing again changes nothing.
  if (plan.alreadySigned) return entryXdr
  const entry = decodeAuthEntry(entryXdr)
  const expiration = plan.summary.expiration as number
  // 16.4.1 picks the preimage by credential type: the address-bound one for ADDRESS_V2 and
  // ADDRESS_WITH_DELEGATES, so a V1 signature is never produced for either.
  const signed =
    plan.summary.type === 'addressWithDelegates'
      ? await authorizeEntry(entry, keypair, expiration, networkPassphrase, keypair.publicKey())
      : await authorizeEntry(entry, keypair, expiration, networkPassphrase)

  const check = decodeAuthEntry(signed.toXDR('base64'))
  const signedNode = addressNodes(check.credentials())[plan.slot].node
  const before = addressNodes(entry.credentials())[plan.slot].node.signature()
  if (signedNode.signature().toXDR().equals(before.toXDR())) throw new Error('Nothing was signed')
  signedNode.signature(before)
  if (!check.toXDR().equals(entry.toXDR())) {
    throw new Error('Signing changed more than this account signature')
  }
  return signed.toXDR('base64')
}
