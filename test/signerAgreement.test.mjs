// The approval pages enable Sign or Authorize from describeTransaction and planAuthEntry, and the
// signer runs those same functions first. This checks the verdicts agree on every fixture: the real
// mainnet envelopes and the constructed envelopes and entries (test/support/auth.mjs).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  Account,
  Address,
  Keypair,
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

// Constructed: entries whose wallet slot already holds a signature.
async function signedFor(spec, passphrase) {
  const out = await signAuthEntryXdr(authEntry(spec).toXDR('base64'), passphrase, SECRET)
  return xdr.SorobanAuthorizationEntry.fromXDR(out, 'base64')
}

function slotOf(entry) {
  const c = entry.credentials()
  if (c.switch().name === 'sorobanCredentialsAddress') return c.address()
  if (c.switch().name === 'sorobanCredentialsAddressV2') return c.addressV2()
  return c.addressWithDelegates().addressCredentials()
}

const SIGNED_SPECS = [
  { type: 'address' },
  { type: 'addressV2' },
  { type: 'addressWithDelegates', delegates: [{ address: OTHER }] },
]

test('an entry this wallet already signed is returned unchanged', async () => {
  for (const spec of SIGNED_SPECS) {
    const entryXdr = (await signedFor(spec, Networks.TESTNET)).toXDR('base64')
    const plan = planAuthEntry(entryXdr, WALLET, Networks.TESTNET)
    assert.equal(plan.signable, true, spec.type)
    assert.equal(plan.alreadySigned, true, spec.type)
    assert.equal(await signAuthEntryXdr(entryXdr, Networks.TESTNET, SECRET), entryXdr)
  }
})

test('a signature that does not verify here is refused by page and signer alike', async () => {
  for (const spec of SIGNED_SPECS) {
    const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13))
    const cases = {
      'another network': (await signedFor(spec, Networks.TESTNET)).toXDR('base64'),
      tampered: await (async () => {
        const entry = await signedFor(spec, Networks.TESTNET)
        const field = slotOf(entry).signature().vec()[0].map()
        const sig = Buffer.from(
          field
            .find((e) => e.key().sym().toString() === 'signature')
            .val()
            .bytes()
        )
        sig[0] ^= 1
        field.find((e) => e.key().sym().toString() === 'signature').val(xdr.ScVal.scvBytes(sig))
        return entry.toXDR('base64')
      })(),
      'another key': await (async () => {
        const entry = authEntry(spec)
        const signed = await signAuthEntryXdr(
          authEntry({ ...spec, root: other.publicKey() }).toXDR('base64'),
          Networks.TESTNET,
          other.secret()
        )
        slotOf(entry).signature(
          slotOf(xdr.SorobanAuthorizationEntry.fromXDR(signed, 'base64')).signature()
        )
        return entry.toXDR('base64')
      })(),
    }
    for (const [name, entryXdr] of Object.entries(cases)) {
      const passphrase = name === 'another network' ? Networks.PUBLIC : Networks.TESTNET
      const plan = planAuthEntry(entryXdr, WALLET, passphrase)
      assert.equal(plan.signable, false, `${spec.type} ${name}`)
      assert.equal(plan.reason, 'foreignSignature', `${spec.type} ${name}`)
      assert.equal(
        await succeeds(() => signAuthEntryXdr(entryXdr, passphrase, SECRET)),
        false,
        `${spec.type} ${name}`
      )
    }
  }
})

test('an empty signature vector counts as unsigned', async () => {
  const entry = authEntry({ type: 'addressV2' })
  slotOf(entry).signature(xdr.ScVal.scvVec([]))
  const entryXdr = entry.toXDR('base64')
  assert.equal(planAuthEntry(entryXdr, WALLET, Networks.TESTNET).alreadySigned, false)
  assert.notEqual(await signAuthEntryXdr(entryXdr, Networks.TESTNET, SECRET), entryXdr)
})

test('every approval path plans with the active passphrase', () => {
  const calls = [
    '../src/background/index.ts',
    '../src/background/signers/stellar.ts',
    '../src/app/src/pages/approval/SignAuthEntry.tsx',
  ].flatMap((path) => {
    const text = source(path)
    return [...text.matchAll(/planAuthEntry\(/g)]
      .map((m) => text.slice(m.index, text.indexOf('\n', text.indexOf(')', m.index + 40))))
      .filter((call) => !/^planAuthEntry\(\s*entryXdr: string/.test(call))
  })
  assert.equal(calls.length, 3)
  for (const call of calls) assert.match(call, /[pP]assphrase\)?$/, call)
})
