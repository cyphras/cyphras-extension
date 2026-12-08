// An authorization entry is signed by its credential type, with the entry's own expiration, over
// the preimage that type needs, and only on the wallet's own node. The entries are constructed
// (test/support/auth.mjs): no mainnet sample with delegates exists yet. Preimages are built here
// from the XDR types and hashed with node's own sha256, not with the signer's helpers.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Keypair, Networks, StrKey, xdr } from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { MUXED, OTHER, SECRET, THIRD, WALLET, authEntry } from './support/auth.mjs'

resolveSources()
const { signAuthEntryXdr } = await import('../src/background/signers/stellar.ts')
const { planAuthEntry } = await import('../src/background/signers/describe.ts')

const sha256 = (bytes) => createHash('sha256').update(bytes).digest()
const networkId = sha256(Buffer.from(Networks.TESTNET))

function v1Payload(entry, expiration) {
  const root = entry.credentials().address()
  return sha256(
    xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId,
        nonce: root.nonce(),
        signatureExpirationLedger: expiration,
        invocation: entry.rootInvocation(),
      })
    ).toXDR()
  )
}

function withAddressPayload(entry, root, expiration) {
  return sha256(
    xdr.HashIdPreimage.envelopeTypeSorobanAuthorizationWithAddress(
      new xdr.HashIdPreimageSorobanAuthorizationWithAddress({
        networkId,
        nonce: root.nonce(),
        address: root.address(),
        signatureExpirationLedger: expiration,
        invocation: entry.rootInvocation(),
      })
    ).toXDR()
  )
}

// The one ed25519 signature a signed node carries: [{ public_key, signature }].
function signatureOf(node) {
  const [map] = node.signature().vec()
  const fields = Object.fromEntries(
    map.map().map((e) => [e.key().sym().toString(), e.val().bytes()])
  )
  assert.equal(StrKey.encodeEd25519PublicKey(fields.public_key), WALLET)
  return fields.signature
}

const verify = (payload, signature) => Keypair.fromPublicKey(WALLET).verify(payload, signature)

async function sign(entry) {
  const out = await signAuthEntryXdr(entry.toXDR('base64'), Networks.TESTNET, SECRET)
  return xdr.SorobanAuthorizationEntry.fromXDR(out, 'base64')
}

test('ADDRESS signs the V1 preimage with the entry own expiration', async () => {
  const entry = authEntry({ type: 'address', expiration: 555 })
  const signed = await sign(entry)
  const root = signed.credentials().address()
  assert.equal(root.signatureExpirationLedger(), 555)
  const signature = signatureOf(root)
  assert.ok(verify(v1Payload(entry, 555), signature))
  assert.ok(!verify(withAddressPayload(entry, entry.credentials().address(), 555), signature))
})

test('ADDRESS_V2 signs the address-bound preimage, never the V1 one', async () => {
  const entry = authEntry({ type: 'addressV2', expiration: 777 })
  const signed = await sign(entry)
  const root = signed.credentials().addressV2()
  assert.equal(root.signatureExpirationLedger(), 777)
  const signature = signatureOf(root)
  assert.ok(verify(withAddressPayload(entry, entry.credentials().addressV2(), 777), signature))
  assert.ok(
    !verify(
      v1Payload(
        xdr.SorobanAuthorizationEntry.fromXDR(
          authEntry({ type: 'address', expiration: 777 }).toXDR()
        ),
        777
      ),
      signature
    )
  )
})

test('ADDRESS_V2 for another root is signed on the root, as for smart accounts', async () => {
  const entry = authEntry({ type: 'addressV2', root: OTHER })
  const root = (await sign(entry)).credentials().addressV2()
  assert.ok(
    verify(withAddressPayload(entry, entry.credentials().addressV2(), 123456), signatureOf(root))
  )
})

// Signs a delegates entry and checks that only node `slot` changed and that it verifies.
async function signsOnly(entry, slot) {
  const signed = await sign(entry)
  const nodesOf = (e) => {
    const w = e.credentials().addressWithDelegates()
    const nodes = [w.addressCredentials()]
    const walk = (ds) => ds.forEach((d) => (nodes.push(d), walk(d.nestedDelegates())))
    walk(w.delegates())
    return nodes
  }
  const before = nodesOf(entry)
  const after = nodesOf(signed)
  after.forEach((node, i) => {
    if (i === slot) return
    // a delegate node holds its nested delegates, so compare each node's own fields
    assert.deepEqual(node.address().toXDR(), before[i].address().toXDR(), `node ${i} address`)
    assert.deepEqual(node.signature().toXDR(), before[i].signature().toXDR(), `node ${i} unsigned`)
  })
  const root = entry.credentials().addressWithDelegates().addressCredentials()
  assert.equal(after[0].signatureExpirationLedger(), root.signatureExpirationLedger())
  assert.ok(
    verify(
      withAddressPayload(entry, root, root.signatureExpirationLedger()),
      signatureOf(after[slot])
    )
  )
  return planAuthEntry(entry.toXDR('base64'), WALLET)
}

test('delegates: the wallet as root is signed on the root only', async () => {
  const plan = await signsOnly(
    authEntry({ type: 'addressWithDelegates', delegates: [{ address: OTHER }] }),
    0
  )
  assert.equal(plan.slot, 0)
})

test('delegates: the wallet as one delegate is signed on that delegate only', async () => {
  const plan = await signsOnly(
    authEntry({
      type: 'addressWithDelegates',
      root: OTHER,
      delegates: [{ address: THIRD }, { address: WALLET }],
    }),
    2
  )
  assert.equal(plan.slot, 2)
})

test('delegates: a nested wallet delegate is signed on that node only', async () => {
  await signsOnly(
    authEntry({
      type: 'addressWithDelegates',
      root: OTHER,
      delegates: [{ address: THIRD, nested: [{ address: WALLET }] }],
    }),
    2
  )
})

test('delegates: zero or two wallet nodes are refused', async () => {
  const none = authEntry({
    type: 'addressWithDelegates',
    root: OTHER,
    delegates: [{ address: THIRD }],
  })
  const two = authEntry({
    type: 'addressWithDelegates',
    delegates: [{ address: OTHER, nested: [{ address: WALLET }] }],
  })
  for (const entry of [none, two]) {
    const plan = planAuthEntry(entry.toXDR('base64'), WALLET)
    assert.equal(plan.signable, false)
    assert.equal(plan.reason, 'noSlot')
    await assert.rejects(sign(entry))
  }
})

test('delegates: a W delegate next to the wallet node is refused before approval', async () => {
  const entry = authEntry({
    type: 'addressWithDelegates',
    root: OTHER,
    delegates: [{ address: WALLET }, { address: MUXED[0].muxed }],
  })
  const plan = planAuthEntry(entry.toXDR('base64'), WALLET)
  assert.equal(plan.signable, false)
  assert.equal(plan.reason, 'unsupportedSigner')
  assert.equal(plan.summary.delegates[1].address, MUXED[0].muxed)
  await assert.rejects(sign(entry))
})

test('an entry the transaction signature covers is refused', async () => {
  const entry = authEntry({ type: 'sourceAccount' })
  const plan = planAuthEntry(entry.toXDR('base64'), WALLET)
  assert.equal(plan.signable, false)
  assert.equal(plan.reason, 'covered')
  await assert.rejects(sign(entry))
})

test('an undecodable entry is refused', async () => {
  const valid = authEntry({ type: 'addressV2' }).toXDR()
  const unknownArm = Buffer.from(valid)
  unknownArm.writeUInt32BE(9, 0)
  for (const input of [
    '',
    valid.toString('base64').slice(0, -4),
    Buffer.concat([valid, Buffer.alloc(4)]).toString('base64'),
    unknownArm.toString('base64'),
  ]) {
    assert.throws(() => planAuthEntry(input, WALLET))
    await assert.rejects(signAuthEntryXdr(input, Networks.TESTNET, SECRET))
  }
})

test('auth entry requests are planned before any approval window opens', () => {
  const index = readFileSync(new URL('../src/background/index.ts', import.meta.url), 'utf8')
  const start = index.indexOf('      case EXTERNAL_SERVICE_TYPES.SIGN_AUTH_ENTRY: {')
  const body = index.slice(start, index.indexOf('\n      case EXTERNAL_SERVICE_TYPES.', start + 1))
  const stored = body.indexOf('storeApprovalPayload(')
  assert.ok(body.indexOf('planAuthEntry(') > 0)
  assert.ok(body.indexOf('planAuthEntry(') < stored)
  assert.ok(body.indexOf('signAuthEntryXdr(') > stored)
  assert.ok(!body.includes('.address().signatureExpirationLedger()'))
})
