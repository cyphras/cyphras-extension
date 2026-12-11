import {
  Address,
  Keypair,
  Networks,
  TransactionBuilder,
  buildAuthorizationEntryPreimage,
  StrKey,
  encodeMuxedAccountToAddress,
  hash,
  scValToBigInt,
  xdr,
} from '@stellar/stellar-sdk'
import { describeClassic, type ClassicSummary, type RowValue } from './classic'
import { encodeMuxedContract } from './strkey'

export type CredentialType = 'sourceAccount' | 'address' | 'addressV2' | 'addressWithDelegates'

export interface DelegateSummary {
  address: string
  // 1 for a delegate of the root signer, 2 or more for a delegate of a delegate.
  depth: number
}

// Amounts are base units as decimal strings; the page decides how to show them.
export type TokenCall =
  | { name: 'transfer'; from: string; to: string; amount: string }
  | { name: 'approve'; from: string; spender: string; amount: string; liveUntil: number }
  | { name: 'burn'; from: string; amount: string }

export type ContractCode = { wasmHash: string } | { stellarAsset: true }

export type CallNode =
  | {
      kind: 'call'
      contract: string
      function: string
      token?: TokenCall
      // A token function name whose arguments do not have the token shape.
      unreadable?: true
    }
  | { kind: 'create'; deployer?: string; code: ContractCode }

export interface SubCall {
  // 1-based positions from the root: [2] is the root's second sub-call, [2, 1] its first.
  path: number[]
  call: CallNode
}

export interface AuthSummary {
  type: CredentialType
  // The root signer; absent when the transaction's own signature covers the entry.
  address?: string
  delegates: DelegateSummary[]
  expiration?: number
  rootContract?: string
  rootFunction?: string
  root: CallNode
  // Depth first, at most MAX_LISTED_CALLS and MAX_CALL_DEPTH deep; the rest is counted in moreCalls.
  subCalls: SubCall[]
  moreCalls: number
}

export interface InvokeSummary {
  action: 'call' | 'createContract' | 'uploadWasm'
  contract?: string
  function?: string
  // The contract a create operation makes, in the same form as an authorized create call.
  create?: CallNode
  auth: AuthSummary[]
}

export interface OperationSummary {
  type: string
  // The operation's own source account; absent when it acts on the transaction source.
  source?: string
  invoke?: InvokeSummary
  classic?: ClassicSummary
  // Set when this page has no exact words for some part of the operation; nothing is signed then.
  unrenderable?: true
}

export interface TxSummary {
  // In stroops; for a fee bump, the outer fee.
  fee: string
  feeSource?: string
  // For a fee bump, the inner transaction's source.
  source: string
  memo?: RowValue
  operations: OperationSummary[]
}

/** Whether every operation can be shown; the page and the signer both require it. */
export function isShowable(summary: TxSummary): boolean {
  return summary.operations.every((op) => !op.unrenderable)
}

// Contract symbols are [A-Za-z0-9_] up to 32 characters; anything else could look like another name.
function functionName(args: xdr.InvokeContractArgs): string {
  const name = args.functionName().toString()
  if (!/^[A-Za-z0-9_]{1,32}$/.test(name)) throw new Error('Not a contract function name')
  return name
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

export const MAX_CALL_DEPTH = 4
export const MAX_LISTED_CALLS = 16

function isAddress(v: xdr.ScVal): boolean {
  return v.switch().value === xdr.ScValType.scvAddress().value
}

function isType(v: xdr.ScVal, type: xdr.ScValType): boolean {
  return v.switch().value === type.value
}

// A token call is recognised by its function name and exact argument shape, never by its contract.
function tokenCall(name: string, args: xdr.ScVal[]): TokenCall | 'unreadable' | undefined {
  const i128 = xdr.ScValType.scvI128()
  const amount = (v: xdr.ScVal) => scValToBigInt(v).toString()
  const address = (v: xdr.ScVal) => scAddressString(v.address())
  switch (name) {
    case 'transfer':
      return args.length === 3 && isAddress(args[0]) && isAddress(args[1]) && isType(args[2], i128)
        ? { name, from: address(args[0]), to: address(args[1]), amount: amount(args[2]) }
        : 'unreadable'
    case 'approve':
      return args.length === 4 &&
        isAddress(args[0]) &&
        isAddress(args[1]) &&
        isType(args[2], i128) &&
        isType(args[3], xdr.ScValType.scvU32())
        ? {
            name,
            from: address(args[0]),
            spender: address(args[1]),
            amount: amount(args[2]),
            liveUntil: args[3].u32(),
          }
        : 'unreadable'
    case 'burn':
      return args.length === 2 && isAddress(args[0]) && isType(args[1], i128)
        ? { name, from: address(args[0]), amount: amount(args[1]) }
        : 'unreadable'
    default:
      return undefined
  }
}

function contractCall(args: xdr.InvokeContractArgs): CallNode {
  const fn = functionName(args)
  const token = tokenCall(fn, args.args())
  return {
    kind: 'call',
    contract: scAddressString(args.contractAddress()),
    function: fn,
    ...(token === 'unreadable' ? { unreadable: true as const } : token ? { token } : {}),
  }
}

function createCall(args: xdr.CreateContractArgs | xdr.CreateContractArgsV2): CallNode {
  const preimage = args.contractIdPreimage()
  const executable = args.executable()
  let code: ContractCode
  switch (executable.switch().value) {
    case xdr.ContractExecutableType.contractExecutableWasm().value:
      code = { wasmHash: Buffer.from(executable.wasmHash()).toString('hex') }
      break
    case xdr.ContractExecutableType.contractExecutableStellarAsset().value:
      code = { stellarAsset: true }
      break
    default:
      // The page has no way to show other code (an external reference), so the request is
      // refused as unreadable rather than signed with the code unseen.
      throw new Error('Contract code the approval page cannot show')
  }
  return {
    kind: 'create',
    deployer:
      preimage.switch().value === xdr.ContractIdPreimageType.contractIdPreimageFromAddress().value
        ? scAddressString(preimage.fromAddress().address())
        : undefined,
    code,
  }
}

function authorizedCall(fn: xdr.SorobanAuthorizedFunction): CallNode {
  switch (fn.switch().value) {
    case xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeContractFn().value:
      return contractCall(fn.contractFn())
    case xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeCreateContractHostFn()
      .value:
      return createCall(fn.createContractHostFn())
    default:
      return createCall(fn.createContractV2HostFn())
  }
}

function countCalls(invocations: xdr.SorobanAuthorizedInvocation[]): number {
  return invocations.reduce((n, inv) => n + 1 + countCalls(inv.subInvocations()), 0)
}

// Every call the signature authorizes is either listed or counted in moreCalls.
function callTree(root: xdr.SorobanAuthorizedInvocation): {
  subCalls: SubCall[]
  moreCalls: number
} {
  const subCalls: SubCall[] = []
  let moreCalls = 0
  const walk = (invocations: xdr.SorobanAuthorizedInvocation[], path: number[]) => {
    invocations.forEach((inv, i) => {
      const at = [...path, i + 1]
      if (at.length > MAX_CALL_DEPTH || subCalls.length >= MAX_LISTED_CALLS) {
        moreCalls += 1 + countCalls(inv.subInvocations())
        return
      }
      subCalls.push({ path: at, call: authorizedCall(inv.function()) })
      walk(inv.subInvocations(), at)
    })
  }
  walk(root.subInvocations(), [])
  return { subCalls, moreCalls }
}

export function describeAuthEntry(entry: xdr.SorobanAuthorizationEntry): AuthSummary {
  const credentials = entry.credentials()
  const type = credentialType(credentials)
  const nodes = addressNodes(credentials)
  const root = rootCredentials(credentials)
  const rootCall = authorizedCall(entry.rootInvocation().function())
  return {
    type,
    address: root ? scAddressString(root.address()) : undefined,
    delegates: nodes
      .slice(1)
      .map(({ node, depth }) => ({ address: scAddressString(node.address()), depth })),
    expiration: root?.signatureExpirationLedger(),
    rootContract: rootCall.kind === 'call' ? rootCall.contract : undefined,
    rootFunction: rootCall.kind === 'call' ? rootCall.function : undefined,
    root: rootCall,
    ...callTree(entry.rootInvocation()),
  }
}

/** Decodes one base64 authorization entry exactly as sent, or throws. */
export function decodeAuthEntry(base64: string): xdr.SorobanAuthorizationEntry {
  return decodeExact(base64, (bytes) => xdr.SorobanAuthorizationEntry.fromXDR(bytes))
}

function describeOperation(op: xdr.Operation, txSource: string): OperationSummary {
  const body = op.body()
  const type = body.switch().name
  const own = op.sourceAccount()
  const source = own ? encodeMuxedAccountToAddress(own) : undefined
  if (body.switch().value !== xdr.OperationType.invokeHostFunction().value) {
    const classic = describeClassic(op, source ?? txSource)
    return classic ? { type, source, classic } : { type, source, unrenderable: true }
  }
  return { source, ...describeInvoke(body.invokeHostFunctionOp()) }
}

function describeInvoke(invoke: xdr.InvokeHostFunctionOp): OperationSummary {
  const type = 'invokeHostFunction'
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
          function: functionName(args),
          auth,
        },
      }
    }
    case xdr.HostFunctionType.hostFunctionTypeUploadContractWasm().value:
      return { type, invoke: { action: 'uploadWasm', auth } }
    case xdr.HostFunctionType.hostFunctionTypeCreateContract().value:
      return {
        type,
        invoke: { action: 'createContract', create: createCall(fn.createContract()), auth },
      }
    default:
      return {
        type,
        invoke: { action: 'createContract', create: createCall(fn.createContractV2()), auth },
      }
  }
}

function memoValue(memo: xdr.Memo): RowValue | undefined {
  switch (memo.switch().value) {
    case xdr.MemoType.memoText().value: {
      const bytes = Buffer.from(memo.text())
      const readable = bytes.every((b) => b >= 0x20 && b <= 0x7e)
      return { text: readable ? bytes.toString('latin1') : 'Could not be read' }
    }
    case xdr.MemoType.memoId().value:
      return { text: memo.id().toString() }
    case xdr.MemoType.memoHash().value:
      return { hex: Buffer.from(memo.hash()).toString('hex') }
    case xdr.MemoType.memoReturn().value:
      return { hex: Buffer.from(memo.retHash()).toString('hex') }
    default:
      return undefined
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
  const body = (source: string, memo: xdr.Memo, operations: xdr.Operation[]) => ({
    source,
    memo: memoValue(memo),
    operations: operations.map((op) => describeOperation(op, source)),
  })
  switch (envelope.switch().value) {
    case xdr.EnvelopeType.envelopeTypeTxV0().value: {
      const tx = envelope.v0().tx()
      const source = StrKey.encodeEd25519PublicKey(tx.sourceAccountEd25519())
      return { fee: String(tx.fee()), ...body(source, tx.memo(), tx.operations()) }
    }
    case xdr.EnvelopeType.envelopeTypeTx().value: {
      const tx = envelope.v1().tx()
      const source = encodeMuxedAccountToAddress(tx.sourceAccount())
      return { fee: String(tx.fee()), ...body(source, tx.memo(), tx.operations()) }
    }
    case xdr.EnvelopeType.envelopeTypeTxFeeBump().value: {
      const bump = envelope.feeBump().tx()
      const inner = bump.innerTx().v1().tx()
      return {
        fee: bump.fee().toString(),
        feeSource: encodeMuxedAccountToAddress(bump.feeSource()),
        ...body(
          encodeMuxedAccountToAddress(inner.sourceAccount()),
          inner.memo(),
          inner.operations()
        ),
      }
    }
    default:
      throw new Error('Not a transaction envelope')
  }
}

export type AuthEntryPlan =
  | { signable: true; summary: AuthSummary; slot: number; alreadySigned: boolean }
  | {
      signable: false
      summary: AuthSummary
      reason: 'covered' | 'notOwnAccount' | 'noSlot' | 'unsupportedSigner' | 'foreignSignature'
    }

// The signature a node already carries: none, the ed25519 signature bytes of this wallet in the
// form the SDK writes, or anything else.
function existingSignature(signature: xdr.ScVal, wallet: string): 'none' | Buffer | 'other' {
  if (signature.switch().value === xdr.ScValType.scvVoid().value) return 'none'
  if (signature.switch().value !== xdr.ScValType.scvVec().value) return 'other'
  const items = signature.vec() ?? []
  if (items.length === 0) return 'none'
  const [item] = items
  if (items.length !== 1 || item.switch().value !== xdr.ScValType.scvMap().value) return 'other'
  const fields = new Map<string, xdr.ScVal>()
  for (const e of item.map() ?? []) {
    if (e.key().switch().value !== xdr.ScValType.scvSymbol().value) return 'other'
    fields.set(e.key().sym().toString(), e.val())
  }
  const key = fields.get('public_key')
  const sig = fields.get('signature')
  if (
    fields.size !== 2 ||
    key?.switch().value !== xdr.ScValType.scvBytes().value ||
    sig?.switch().value !== xdr.ScValType.scvBytes().value ||
    !Buffer.from(key.bytes()).equals(Keypair.fromPublicKey(wallet).rawPublicKey())
  ) {
    return 'other'
  }
  return Buffer.from(sig.bytes())
}

/**
 * Where the wallet's signature goes in an authorization entry: always slot 0, the root signer,
 * which must be the wallet's own account. An entry with delegates is signable only when no other
 * node is the wallet's account too and the SDK can read every node's address,
 * as signing one delegate reads them all (a W address it cannot). A slot that already holds this
 * wallet's valid signature for this network is signable as is (alreadySigned); any other signature
 * there is refused. This is the check the signer runs first, so the page and the signer refuse the
 * same entries. Every approval path passes the passphrase; without it an existing signature of this
 * wallet is taken as is, unchecked. Throws when the entry does not decode.
 */
export function planAuthEntry(
  entryXdr: string,
  wallet: string,
  networkPassphrase?: string
): AuthEntryPlan {
  const entry = decodeAuthEntry(entryXdr)
  const summary = describeAuthEntry(entry)
  const credentials = entry.credentials()
  if (summary.type === 'sourceAccount') return { signable: false, summary, reason: 'covered' }
  const nodes = addressNodes(credentials)
  const own = new Address(wallet).toScAddress().toXDR()
  // A V1 signature does not bind its address, so one given for another address would also
  // authorize this wallet's own; every credential type is held to the wallet's own account.
  if (!nodes[0].node.address().toXDR().equals(own)) {
    return { signable: false, summary, reason: 'notOwnAccount' }
  }
  if (summary.type === 'addressWithDelegates') {
    if (nodes.slice(1).some(({ node }) => node.address().toXDR().equals(own))) {
      return { signable: false, summary, reason: 'noSlot' }
    }
    try {
      for (const { node } of nodes) Address.fromScAddress(node.address())
    } catch {
      return { signable: false, summary, reason: 'unsupportedSigner' }
    }
  }
  const slot = 0
  const existing = existingSignature(nodes[slot].node.signature(), wallet)
  if (existing === 'none') return { signable: true, summary, slot, alreadySigned: false }
  if (existing === 'other') return { signable: false, summary, reason: 'foreignSignature' }
  if (networkPassphrase !== undefined) {
    const preimage = buildAuthorizationEntryPreimage(
      entry,
      summary.expiration as number,
      networkPassphrase
    )
    if (!Keypair.fromPublicKey(wallet).verify(hash(preimage.toXDR()), existing)) {
      return { signable: false, summary, reason: 'foreignSignature' }
    }
  }
  return { signable: true, summary, slot, alreadySigned: true }
}
