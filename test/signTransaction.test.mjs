// The wallet signs a dApp transaction only after decoding all of it, so the approval page can show
// every contract call, authorization and address in it. Real mainnet envelopes cover the forms that
// exist on the network today; constructed ones (test/support/auth.mjs) cover delegates and W
// addresses, which have no mainnet sample yet.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  Keypair,
  Networks,
  TransactionBuilder,
  inspectAuthEntry,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import {
  CONTRACT,
  MUXED,
  OTHER,
  SECRET,
  THIRD,
  WALLET,
  authEntry,
  invocation,
  invokeEnvelope,
  scAddress,
} from './support/auth.mjs'

resolveSources()
const { signTransactionXdr } = await import('../src/background/signers/stellar.ts')
const { describeTransaction, scAddressString } =
  await import('../src/background/signers/describe.ts')
const { encodeMuxedContract } = await import('../src/background/signers/strkey.ts')

const P30 = JSON.parse(
  readFileSync(new URL('./fixtures/p30-envelopes.json', import.meta.url), 'utf8')
).envelopes
const index = readFileSync(new URL('../src/background/index.ts', import.meta.url), 'utf8')

function innerTx(envelope) {
  return envelope.switch() === xdr.EnvelopeType.envelopeTypeTxFeeBump()
    ? envelope.feeBump().tx().innerTx().v1().tx()
    : envelope.v1().tx()
}

test('muxed contract strkeys match the golden vectors', () => {
  for (const v of MUXED) {
    const raw = xdr.ScAddress.fromXDR(v.scAddressXdr, 'base64').muxedContract()
    assert.equal(
      encodeMuxedContract(Uint8Array.from(raw.contractId()), BigInt(v.id)),
      v.muxed,
      `${v.contract} ${v.id}`
    )
    assert.equal(scAddressString(scAddress(v.muxed)), v.muxed)
  }
})

test('real mainnet envelopes decode, sign and keep their operations', () => {
  for (const fixture of P30) {
    const summary = describeTransaction(fixture.envelopeXdr)
    const before = TransactionBuilder.fromXDR(fixture.envelopeXdr, Networks.PUBLIC)
    assert.equal(before.hash().toString('hex'), fixture.txHash, 'fixture is the mainnet bytes')
    const envelope = xdr.TransactionEnvelope.fromXDR(fixture.envelopeXdr, 'base64')
    const ops = innerTx(envelope).operations()
    assert.equal(summary.operations.length, ops.length, fixture.txHash)
    assert.equal(summary.fee, String(before.fee))
    assert.equal(summary.feeSource !== undefined, fixture.feeBump)

    const signed = signTransactionXdr(fixture.envelopeXdr, Networks.PUBLIC, SECRET)
    const after = TransactionBuilder.fromXDR(signed, Networks.PUBLIC)
    assert.deepEqual(after.hash(), before.hash())
    assert.equal(after.signatures.length, before.signatures.length + 1)
    assert.ok(
      Keypair.fromPublicKey(WALLET).verify(after.hash(), after.signatures.at(-1).signature())
    )
    const signedEnvelope = xdr.TransactionEnvelope.fromXDR(signed, 'base64')
    assert.deepEqual(innerTx(signedEnvelope).toXDR(), innerTx(envelope).toXDR())
  }
})

test('a mainnet ADDRESS_V2 call shows its contract, function and signer', () => {
  const type2 = P30.filter((f) => f.kind === 'type2')
  assert.equal(type2.length, 2)
  for (const fixture of type2) {
    const op = innerTx(xdr.TransactionEnvelope.fromXDR(fixture.envelopeXdr, 'base64'))
      .operations()[0]
      .body()
      .invokeHostFunctionOp()
    const { invoke } = describeTransaction(fixture.envelopeXdr).operations[0]
    const args = op.hostFunction().invokeContract()
    assert.equal(invoke.action, 'call')
    assert.equal(invoke.contract, scAddressString(args.contractAddress()))
    assert.match(invoke.contract, /^C[A-Z2-7]{55}$/)
    assert.equal(invoke.function, args.functionName().toString())
    assert.equal(invoke.auth.length, op.auth().length)
    invoke.auth.forEach((auth, i) => {
      const inspected = inspectAuthEntry(op.auth()[i])
      assert.equal(auth.type, inspected.credentialType)
      assert.equal(auth.address, inspected.address)
      assert.equal(auth.expiration, inspected.signatureExpirationLedger)
    })
    assert.equal(invoke.auth[0].type, 'addressV2')
  }
})

test('constructed: delegates are listed depth first with every address in full', () => {
  const W = MUXED[2].muxed
  const xdrB64 = invokeEnvelope({
    auth: [
      authEntry({
        type: 'addressWithDelegates',
        root: OTHER,
        delegates: [{ address: WALLET, nested: [{ address: W }] }, { address: THIRD }],
      }),
      authEntry({ type: 'addressV2', root: W }),
      authEntry({ type: 'sourceAccount' }),
    ],
  })
  const [first, second, third] = describeTransaction(xdrB64).operations[0].invoke.auth
  assert.equal(first.type, 'addressWithDelegates')
  assert.equal(first.address, OTHER)
  assert.deepEqual(first.delegates, [
    { address: WALLET, depth: 1 },
    { address: W, depth: 2 },
    { address: THIRD, depth: 1 },
  ])
  assert.equal(second.type, 'addressV2')
  assert.equal(second.address, W)
  assert.equal(second.address.length, 69)
  assert.equal(third.type, 'sourceAccount')
  assert.equal(third.address, undefined)
  assert.deepEqual(third.delegates, [])

  const signed = signTransactionXdr(xdrB64, Networks.TESTNET, SECRET)
  const tx = TransactionBuilder.fromXDR(signed, Networks.TESTNET)
  assert.ok(Keypair.fromPublicKey(WALLET).verify(tx.hash(), tx.signatures[0].signature()))
})

test('constructed: a call on a W contract with a W argument shows the W in full', () => {
  for (const { muxed } of MUXED) {
    const arg = xdr.ScVal.scvAddress(scAddress(muxed))
    const sub = invocation(muxed, 'pay', [arg, nativeToScVal(5n, { type: 'i128' })])
    const xdrB64 = invokeEnvelope({
      contract: muxed,
      fn: 'pay',
      args: [arg],
      auth: [authEntry({ type: 'address', root: OTHER, invoke: sub })],
    })
    const { invoke } = describeTransaction(xdrB64).operations[0]
    assert.equal(invoke.contract, muxed)
    assert.equal(invoke.auth[0].rootContract, muxed)
    assert.equal(invoke.auth[0].rootFunction, 'pay')
    signTransactionXdr(xdrB64, Networks.TESTNET, SECRET)
  }
})

// Bytes of a valid constructed envelope with one auth entry whose credentials sit at `at`.
function withEntryAt() {
  const entry = authEntry({ type: 'addressV2', root: OTHER })
  const bytes = Buffer.from(invokeEnvelope({ auth: [entry] }), 'base64')
  return { bytes, at: bytes.indexOf(entry.toXDR()) }
}

test('undecodable requests are refused before signing', () => {
  const { bytes, at } = withEntryAt()
  assert.ok(at > 0)
  const unknownArm = Buffer.from(bytes)
  unknownArm.writeUInt32BE(9, at)
  const valid = bytes.toString('base64')
  const cases = {
    empty: '',
    truncated: valid.slice(0, -8),
    'not base64': 'not base64 at all!',
    'base64 with whitespace': `${valid.slice(0, 20)}\n${valid.slice(20)}`,
    'trailing bytes': Buffer.concat([bytes, Buffer.alloc(4)]).toString('base64'),
    'unknown credentials arm': unknownArm.toString('base64'),
    'an auth entry, not a transaction': authEntry({ type: 'address' }).toXDR('base64'),
  }
  describeTransaction(valid)
  for (const [name, input] of Object.entries(cases)) {
    assert.throws(() => describeTransaction(input), name)
    assert.throws(() => signTransactionXdr(input, Networks.TESTNET, SECRET), name)
  }
})

function externalHandler(type) {
  const start = index.indexOf(`      case EXTERNAL_SERVICE_TYPES.${type}: {`)
  assert.ok(start > 0, type)
  const end = index.indexOf('\n      case EXTERNAL_SERVICE_TYPES.', start + 1)
  return index.slice(start, end)
}

test('transaction requests are decoded before any approval window opens', () => {
  for (const type of ['SIGN_TRANSACTION', 'SIGN_AND_SUBMIT']) {
    const body = externalHandler(type)
    const stored = body.indexOf('storeApprovalPayload(')
    assert.ok(body.indexOf('isDescribable(') > 0, type)
    assert.ok(body.indexOf('isDescribable(') < stored, type)
    assert.ok(body.indexOf('rejectForeignNetwork(') < stored, type)
    assert.ok(body.indexOf('signTransactionXdr(') > stored, type)
    assert.ok(!body.includes('Keypair.fromSecret('), type)
    assert.ok(!body.includes('TransactionBuilder.fromXDR('), type)
  }
})

test('the approval page signs only what it decoded', () => {
  const page = readFileSync(
    new URL('../src/app/src/pages/approval/SignTransaction.tsx', import.meta.url),
    'utf8'
  )
  assert.match(page, /describeTransaction\(/)
  assert.match(
    page,
    /disabled:\s*!summary \|\|\s*!isShowable\(summary\) \|\|\s*!contextKnown \|\|\s*!livePublicKey \|\|\s*changes\.length > 0 \|\|\s*loading/
  )
  assert.ok(!page.includes('TransactionBuilder.fromXDR('))
})

test('G and C addresses read back as their strkeys', () => {
  assert.equal(scAddressString(scAddress(CONTRACT)), CONTRACT)
  assert.equal(scAddressString(scAddress(WALLET)), WALLET)
})
