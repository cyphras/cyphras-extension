// The approval pages enable Sign or Authorize from describeTransaction and planAuthEntry, and the
// signer runs those same functions first. This checks the verdicts agree on every fixture: the real
// mainnet envelopes and the constructed envelopes and entries (test/support/auth.mjs).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  Account,
  Address,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { MUXED, OTHER, SECRET, THIRD, WALLET, authEntry, invokeEnvelope } from './support/auth.mjs'

resolveSources()
const { signAuthEntryXdr, signTransactionXdr } =
  await import('../src/background/signers/stellar.ts')
const { describeTransaction, planAuthEntry } = await import('../src/background/signers/describe.ts')

const P30 = JSON.parse(
  readFileSync(new URL('./fixtures/p30-envelopes.json', import.meta.url), 'utf8')
).envelopes
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

async function succeeds(fn) {
  try {
    await fn()
    return true
  } catch {
    return false
  }
}

const W = MUXED[0].muxed
const TYPES = ['address', 'addressV2', 'addressWithDelegates', 'sourceAccount']
const ROOTS = [WALLET, OTHER, W]
const DELEGATE_SETS = [
  [],
  [{ address: WALLET }],
  [{ address: OTHER }],
  [{ address: WALLET }, { address: W }],
  [{ address: THIRD, nested: [{ address: WALLET }] }],
  [{ address: OTHER, nested: [{ address: WALLET }] }, { address: WALLET }],
  [{ address: WALLET }, { address: THIRD, nested: [{ address: W }] }],
]

// constructed: every credential type with every root and delegate set above
const ENTRIES = TYPES.flatMap((type) =>
  ROOTS.flatMap((root) =>
    (type === 'addressWithDelegates' ? DELEGATE_SETS : [[]]).map((delegates) =>
      authEntry({ type, root, delegates })
    )
  )
)

test('auth entries: Authorize is enabled exactly when the signer signs', async () => {
  let signable = 0
  for (const entry of ENTRIES) {
    const entryXdr = entry.toXDR('base64')
    const plan = planAuthEntry(entryXdr, WALLET)
    const signed = await succeeds(() => signAuthEntryXdr(entryXdr, Networks.TESTNET, SECRET))
    assert.equal(plan.signable, signed, JSON.stringify(plan.summary))
    if (signed) signable++
  }
  assert.ok(signable > 0 && signable < ENTRIES.length)
})

test('transactions: Sign is enabled exactly when the signer signs', async () => {
  const envelopes = [
    ...P30.map((f) => [f.envelopeXdr, Networks.PUBLIC]),
    ...ENTRIES.map((entry) => [invokeEnvelope({ auth: [entry] }), Networks.TESTNET]),
    ...MUXED.map((v) => [invokeEnvelope({ contract: v.muxed }), Networks.TESTNET]),
  ]
  for (const [txXdr, passphrase] of envelopes) {
    const ready = await succeeds(() => describeTransaction(txXdr))
    const signed = await succeeds(() => signTransactionXdr(txXdr, passphrase, SECRET))
    assert.equal(ready, signed)
    assert.ok(ready)
  }
  const truncated = P30[0].envelopeXdr.slice(0, -8)
  assert.equal(await succeeds(() => describeTransaction(truncated)), false)
  assert.equal(await succeeds(() => signTransactionXdr(truncated, Networks.PUBLIC, SECRET)), false)
  const unknownArm = Buffer.from(invokeEnvelope({ auth: [ENTRIES[0]] }), 'base64')
  unknownArm.writeUInt32BE(9, unknownArm.indexOf(ENTRIES[0].toXDR()))
  assert.throws(() => xdr.TransactionEnvelope.fromXDR(unknownArm))
})

test('the signer runs the page checks before it signs', () => {
  const signer = source('../src/background/signers/stellar.ts')
  const tx = signer.slice(signer.indexOf('export function signTransactionXdr'))
  assert.ok(tx.indexOf('describeTransaction(') < tx.indexOf('.sign('))
  const entry = signer.slice(signer.indexOf('export async function signAuthEntryXdr'))
  assert.ok(entry.indexOf('planAuthEntry(') < entry.indexOf('authorizeEntry('))
  assert.match(entry, /if \(!plan\.signable\) throw/)
  for (const [page, check] of [
    ['SignTransaction.tsx', 'describeTransaction('],
    ['SignAuthEntry.tsx', 'planAuthEntry('],
  ]) {
    assert.ok(source(`../src/app/src/pages/approval/${page}`).includes(check), page)
  }
})

// constructed: contract creation from an external code reference, which the page cannot show
function externalRefCreate() {
  return new xdr.CreateContractArgsV2({
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
      new xdr.ContractIdPreimageFromAddress({
        address: new Address(WALLET).toScAddress(),
        salt: Buffer.alloc(32, 1),
      })
    ),
    executable: xdr.ContractExecutable.contractExecutableExternalRef(
      new xdr.ContractExecutableExternalRef({
        executableOwner: new Address(OTHER).toScAddress(),
        tag: 'v1',
      })
    ),
    constructorArgs: [],
  })
}

test('creation from an external code reference is refused by page and signer alike', async () => {
  const invoke = new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
        externalRefCreate()
      ),
    subInvocations: [],
  })
  const entryXdr = authEntry({ type: 'addressV2', invoke }).toXDR('base64')
  assert.throws(() => planAuthEntry(entryXdr, WALLET, Networks.TESTNET))
  assert.equal(await succeeds(() => signAuthEntryXdr(entryXdr, Networks.TESTNET, SECRET)), false)

  const nested = authEntry({ type: 'address' })
  nested.rootInvocation().subInvocations([invoke])
  const txXdr = invokeEnvelope({ auth: [nested] })
  assert.throws(() => describeTransaction(txXdr))
  assert.equal(await succeeds(() => signTransactionXdr(txXdr, Networks.TESTNET, SECRET)), false)

  const createOp = new TransactionBuilder(new Account(WALLET, '41'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: 0 },
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeCreateContractV2(externalRefCreate()),
        auth: [],
      })
    )
    .build()
    .toEnvelope()
    .toXDR('base64')
  assert.throws(() => describeTransaction(createOp))
  assert.equal(await succeeds(() => signTransactionXdr(createOp, Networks.TESTNET, SECRET)), false)
})
