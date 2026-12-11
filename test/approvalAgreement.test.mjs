// The approval page and the background signer must agree: whatever the page lets the user approve
// is signed, and whatever the signer would refuse is refused before the user is asked. The page
// decides with describeTransaction and planAuthEntry, the signer with signTransactionXdr and
// signAuthEntryXdr. Entries and envelopes are constructed (test/support/auth.mjs).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { MUXED, OTHER, SECRET, THIRD, WALLET, authEntry } from './support/auth.mjs'

resolveSources()
const { signAuthEntryXdr, signTransactionXdr } =
  await import('../src/background/signers/stellar.ts')
const { describeTransaction, planAuthEntry } = await import('../src/background/signers/describe.ts')

const W = MUXED[0].muxed

async function signs(fn) {
  try {
    await fn()
    return true
  } catch {
    return false
  }
}

const ENTRIES = {
  'wallet root, G delegate': { type: 'addressWithDelegates', delegates: [{ address: OTHER }] },
  'wallet delegate, G root': {
    type: 'addressWithDelegates',
    root: OTHER,
    delegates: [{ address: WALLET }],
  },
  'wallet delegate next to a W delegate': {
    type: 'addressWithDelegates',
    root: OTHER,
    delegates: [{ address: WALLET }, { address: W }],
  },
  'wallet root, W delegate': { type: 'addressWithDelegates', delegates: [{ address: W }] },
  'wallet delegate under a W root': {
    type: 'addressWithDelegates',
    root: W,
    delegates: [{ address: WALLET }],
  },
  'wallet delegate, W nested under another delegate': {
    type: 'addressWithDelegates',
    root: OTHER,
    delegates: [{ address: WALLET }, { address: THIRD, nested: [{ address: W }] }],
  },
}

for (const [name, spec] of Object.entries(ENTRIES)) {
  test(`auth entry: page and signer agree (${name})`, async () => {
    const entryXdr = authEntry(spec).toXDR('base64')
    const plan = planAuthEntry(entryXdr, WALLET)
    const signed = await signs(() => signAuthEntryXdr(entryXdr, Networks.TESTNET, SECRET))
    assert.equal(
      plan.signable,
      signed,
      plan.signable
        ? 'Authorize is enabled, but the signer refuses after approval'
        : 'refused before approval, but the signer would sign'
    )
  })
}

function payment(asset) {
  return new TransactionBuilder(new Account(WALLET, '41'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: 0 },
  })
    .addOperation(Operation.payment({ destination: OTHER, asset, amount: '1' }))
    .build()
    .toEnvelope()
}

const ENVELOPES = {
  'native payment': () => payment(Asset.native()),
  'credit payment': () => payment(new Asset('USDC', THIRD)),
  'credit payment with a code the network rejects': () => {
    const envelope = payment(new Asset('USDC', THIRD))
    envelope
      .v1()
      .tx()
      .operations()[0]
      .body()
      .paymentOp()
      .asset(
        xdr.Asset.assetTypeCreditAlphanum4(
          new xdr.AlphaNum4({
            assetCode: Buffer.from([0x41, 0x21, 0x01, 0x00]),
            issuer: Keypair.fromPublicKey(THIRD).xdrAccountId(),
          })
        )
      )
    return envelope
  },
}

for (const [name, build] of Object.entries(ENVELOPES)) {
  test(`transaction: page and signer agree (${name})`, async () => {
    const txXdr = build().toXDR('base64')
    const ready = await signs(() => describeTransaction(txXdr))
    const signed = await signs(() => signTransactionXdr(txXdr, Networks.TESTNET, SECRET))
    assert.equal(
      ready,
      signed,
      ready
        ? 'Sign is enabled, but the signer refuses after approval'
        : 'shown as unreadable, but the signer would sign'
    )
  })
}

// A site that sends back an entry the wallet already signed, with the same expiration, gets the
// same deterministic signature again.
for (const type of ['address', 'addressV2', 'addressWithDelegates']) {
  test(`auth entry: page and signer agree on an entry this wallet already signed (${type})`, async () => {
    const spec = { type, delegates: type === 'addressWithDelegates' ? [{ address: OTHER }] : [] }
    const entryXdr = await signAuthEntryXdr(
      authEntry(spec).toXDR('base64'),
      Networks.TESTNET,
      SECRET
    )
    const plan = planAuthEntry(entryXdr, WALLET)
    const signed = await signs(() => signAuthEntryXdr(entryXdr, Networks.TESTNET, SECRET))
    assert.equal(
      plan.signable,
      signed,
      plan.signable
        ? 'Authorize is enabled, but the signer refuses after approval'
        : 'refused before approval, but the signer would sign'
    )
  })
}
