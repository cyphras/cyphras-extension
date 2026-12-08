import {
  Address,
  Networks,
  TransactionBuilder,
  encodeMuxedAccountToAddress,
  xdr,
} from '@stellar/stellar-sdk'
import { encodeMuxedContract } from './strkey'

export type CredentialType = 'sourceAccount' | 'address' | 'addressV2' | 'addressWithDelegates'

export interface DelegateSummary {
  address: string
  // 1 for a delegate of the root signer, 2 or more for a delegate of a delegate.
  depth: number
}

export interface AuthSummary {
  type: CredentialType
  // The root signer; absent when the transaction's own signature covers the entry.
  address?: string
  delegates: DelegateSummary[]
  expiration?: number
  rootContract?: string
  rootFunction?: string
}

export interface InvokeSummary {
  action: 'call' | 'createContract' | 'uploadWasm'
  contract?: string
  function?: string
  auth: AuthSummary[]
}

export interface OperationSummary {
  type: string
  invoke?: InvokeSummary
}

export interface TxSummary {
  // In stroops; for a fee bump, the outer fee.
  fee: string
  feeSource?: string
  operations: OperationSummary[]
}

/**
 * The strkey of any address a contract call can carry, W muxed contracts included. Never
 * shortened; throws on an address type this build does not know.
 */
export function scAddressString(address: xdr.ScAddress): string {
  if (address.switch().value === xdr.ScAddressType.scAddressTypeMuxedContract().value) {
    const muxed = address.muxedContract()
    return encodeMuxedContract(Uint8Array.from(muxed.contractId()), BigInt(muxed.id().toString()))
  }
  return Address.fromScAddress(address).toString()
}

// Bytes only when the string is canonical base64, so what is shown is what was sent.
function canonicalBytes(base64: string): Buffer {
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length === 0 || bytes.toString('base64') !== base64) {
    throw new Error('Not canonical base64')
  }
  return bytes
}

// Decodes and checks that encoding again gives the same bytes, which rules out trailing data and
// any input two readers could parse differently.
function decodeExact<T extends { toXDR(format: 'raw'): Buffer }>(
  base64: string,
  read: (bytes: Buffer) => T
): T {
  const bytes = canonicalBytes(base64)
  const value = read(bytes)
  if (!value.toXDR('raw').equals(bytes)) throw new Error('XDR does not encode back to itself')
  return value
}

/** The node list of an address entry in signing order: the root, then delegates depth first. */
export function addressNodes(
  credentials: xdr.SorobanCredentials
): { node: xdr.SorobanAddressCredentials | xdr.SorobanDelegateSignature; depth: number }[] {
  switch (credentials.switch().value) {
    case xdr.SorobanCredentialsType.sorobanCredentialsAddress().value:
      return [{ node: credentials.address(), depth: 0 }]
    case xdr.SorobanCredentialsType.sorobanCredentialsAddressV2().value:
      return [{ node: credentials.addressV2(), depth: 0 }]
    case xdr.SorobanCredentialsType.sorobanCredentialsAddressWithDelegates().value: {
      const withDelegates = credentials.addressWithDelegates()
      const nodes: ReturnType<typeof addressNodes> = [
        { node: withDelegates.addressCredentials(), depth: 0 },
      ]
      const walk = (delegates: xdr.SorobanDelegateSignature[], depth: number) => {
        for (const delegate of delegates) {
          nodes.push({ node: delegate, depth })
          walk(delegate.nestedDelegates(), depth + 1)
        }
      }
      walk(withDelegates.delegates(), 1)
      return nodes
    }
    default:
      return []
  }
}

// Null for an entry the transaction's own signature covers.
function rootCredentials(
  credentials: xdr.SorobanCredentials
): xdr.SorobanAddressCredentials | null {
  const root = addressNodes(credentials)[0]
  return root ? (root.node as xdr.SorobanAddressCredentials) : null
}

function credentialType(credentials: xdr.SorobanCredentials): CredentialType {
  switch (credentials.switch().value) {
    case xdr.SorobanCredentialsType.sorobanCredentialsSourceAccount().value:
      return 'sourceAccount'
    case xdr.SorobanCredentialsType.sorobanCredentialsAddress().value:
      return 'address'
    case xdr.SorobanCredentialsType.sorobanCredentialsAddressV2().value:
      return 'addressV2'
    case xdr.SorobanCredentialsType.sorobanCredentialsAddressWithDelegates().value:
      return 'addressWithDelegates'
    default:
      throw new Error('Unknown credential type')
  }
}

export function describeAuthEntry(entry: xdr.SorobanAuthorizationEntry): AuthSummary {
  const credentials = entry.credentials()
  const type = credentialType(credentials)
  const nodes = addressNodes(credentials)
  const root = rootCredentials(credentials)
  const fn = entry.rootInvocation().function()
  const call =
    fn.switch().value ===
    xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeContractFn().value
      ? fn.contractFn()
      : null
  return {
    type,
    address: root ? scAddressString(root.address()) : undefined,
    delegates: nodes
      .slice(1)
      .map(({ node, depth }) => ({ address: scAddressString(node.address()), depth })),
    expiration: root?.signatureExpirationLedger(),
    rootContract: call ? scAddressString(call.contractAddress()) : undefined,
    rootFunction: call ? call.functionName().toString() : undefined,
  }
}

/** Decodes one base64 authorization entry exactly as sent, or throws. */
export function decodeAuthEntry(base64: string): xdr.SorobanAuthorizationEntry {
  return decodeExact(base64, (bytes) => xdr.SorobanAuthorizationEntry.fromXDR(bytes))
}

function describeOperation(op: xdr.Operation): OperationSummary {
  const body = op.body()
  const type = body.switch().name
  if (body.switch().value !== xdr.OperationType.invokeHostFunction().value) return { type }
  const invoke = body.invokeHostFunctionOp()
  const fn = invoke.hostFunction()
  const auth = invoke.auth().map(describeAuthEntry)
  switch (fn.switch().value) {
    case xdr.HostFunctionType.hostFunctionTypeInvokeContract().value: {
      const args = fn.invokeContract()
      return {
        type,
        invoke: {
          action: 'call',
          contract: scAddressString(args.contractAddress()),
          function: args.functionName().toString(),
          auth,
        },
      }
    }
    case xdr.HostFunctionType.hostFunctionTypeUploadContractWasm().value:
      return { type, invoke: { action: 'uploadWasm', auth } }
    default:
      return { type, invoke: { action: 'createContract', auth } }
  }
}

/**
 * What a transaction envelope asks to sign, decoded exactly as sent. Throws on anything that is
 * not one canonical envelope, so nothing is signed that the approval page could not show.
 */
export function describeTransaction(base64: string): TxSummary {
  const envelope = decodeExact(base64, (bytes) => xdr.TransactionEnvelope.fromXDR(bytes))
  // The signer signs through the SDK's transaction model, so whatever that model refuses (an asset
  // code the network rejects, say) is refused here too. The passphrase only feeds the hash.
  TransactionBuilder.fromXDR(envelope, Networks.PUBLIC)
  switch (envelope.switch().value) {
    case xdr.EnvelopeType.envelopeTypeTxV0().value: {
      const tx = envelope.v0().tx()
      return { fee: String(tx.fee()), operations: tx.operations().map(describeOperation) }
    }
    case xdr.EnvelopeType.envelopeTypeTx().value: {
      const tx = envelope.v1().tx()
      return { fee: String(tx.fee()), operations: tx.operations().map(describeOperation) }
    }
    case xdr.EnvelopeType.envelopeTypeTxFeeBump().value: {
      const bump = envelope.feeBump().tx()
      const inner = bump.innerTx().v1().tx()
      return {
        fee: bump.fee().toString(),
        feeSource: encodeMuxedAccountToAddress(bump.feeSource()),
        operations: inner.operations().map(describeOperation),
      }
    }
    default:
      throw new Error('Not a transaction envelope')
  }
}

export type AuthEntryPlan =
  | { signable: true; summary: AuthSummary; slot: number }
  | { signable: false; summary: AuthSummary; reason: 'covered' | 'noSlot' | 'unsupportedSigner' }

/**
 * Where the wallet's signature goes in an authorization entry: slot 0 is the root signer, slot n
 * the nth delegate as describeAuthEntry lists them. An entry with delegates is signable only when
 * exactly one of its nodes is the wallet's own account and the SDK can read every node's address,
 * as signing one delegate reads them all (a W address it cannot). This is the check the signer runs
 * first, so the page and the signer refuse the same entries. Throws when the entry does not decode.
 */
export function planAuthEntry(entryXdr: string, wallet: string): AuthEntryPlan {
  const entry = decodeAuthEntry(entryXdr)
  const summary = describeAuthEntry(entry)
  const credentials = entry.credentials()
  if (summary.type === 'sourceAccount') return { signable: false, summary, reason: 'covered' }
  if (summary.type !== 'addressWithDelegates') return { signable: true, summary, slot: 0 }
  const own = new Address(wallet).toScAddress().toXDR()
  const slots = addressNodes(credentials)
    .map(({ node }, slot) => (node.address().toXDR().equals(own) ? slot : -1))
    .filter((slot) => slot >= 0)
  if (slots.length !== 1) return { signable: false, summary, reason: 'noSlot' }
  try {
    for (const { node } of addressNodes(credentials)) Address.fromScAddress(node.address())
  } catch {
    return { signable: false, summary, reason: 'unsupportedSigner' }
  }
  return { signable: true, summary, slot: slots[0] }
}
