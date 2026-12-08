// A signing request is bound to the network and account it was made on. The approval page shows
// and plans with that network and account, the signer signs with that passphrase, and when the
// wallet's network or account changed before the click (a site can ask for a network switch while
// a request is open), page and background both refuse it. The background's entry module only loads
// in the browser, so its handlers are read from the source, as in handlers.test.mjs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Networks } from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { OTHER, WALLET } from './support/auth.mjs'

resolveSources()
const { requestChanges, requestContextOf, requestFields } =
  await import('../src/background/signers/request.ts')

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const index = source('../src/background/index.ts')

const REQUEST = { networkPassphrase: Networks.PUBLIC, publicKey: WALLET }

test('a change of network or account is named; the same wallet is not', () => {
  const live = (networkPassphrase, publicKey) =>
    requestChanges(REQUEST, { networkPassphrase, publicKey })
  assert.deepEqual(live(Networks.PUBLIC, WALLET), [])
  assert.deepEqual(live(Networks.TESTNET, WALLET), ['network'])
  assert.deepEqual(live(Networks.PUBLIC, OTHER), ['account'])
  assert.deepEqual(live(Networks.PUBLIC, null), ['account'])
  assert.deepEqual(live(Networks.TESTNET, OTHER), ['network', 'account'])
})

test('the approval payload carries the request network and account, and a payload without them is unreadable', () => {
  const fields = requestFields(
    { id: 'mainnet', name: 'Mainnet', passphrase: Networks.PUBLIC },
    WALLET
  )
  assert.deepEqual(requestContextOf({ xdr: 'x', origin: 'https://a.test', ...fields }), {
    networkPassphrase: Networks.PUBLIC,
    networkId: 'mainnet',
    networkName: 'Mainnet',
    publicKey: WALLET,
  })
  assert.equal(requestContextOf({ xdr: 'x', origin: 'https://a.test' }), null)
  assert.equal(requestContextOf(undefined), null)
})

function externalHandler(type) {
  const start = index.indexOf(`      case EXTERNAL_SERVICE_TYPES.${type}: {`)
  assert.ok(start > 0, type)
  return index.slice(start, index.indexOf('\n      case EXTERNAL_SERVICE_TYPES.', start + 1))
}

const SIGNING = {
  SIGN_TRANSACTION: 'signTransactionXdr(',
  SIGN_AND_SUBMIT: 'signTransactionXdr(',
  SIGN_AUTH_ENTRY: 'signAuthEntryXdr(',
  INVOKE_CONTRACT: '.sign(',
}

test('every signing path stores its network and account and checks them again after approval', () => {
  for (const [type, signCall] of Object.entries(SIGNING)) {
    const body = externalHandler(type)
    const stored = body.indexOf('storeApprovalPayload(')
    const approved = body.indexOf('waitForApproval(')
    const recheck = body.indexOf('changedSince(', approved)
    const signed = body.indexOf(signCall, approved)
    assert.ok(stored > 0 && approved > stored, type)
    assert.ok(body.slice(stored, approved).includes('...requestFields('), `${type} payload`)
    assert.ok(recheck > approved && recheck < signed, `${type} re-check before signing`)
    assert.ok(!body.slice(approved).includes('getActiveNetwork()') || recheck > 0, type)
  }
})

test('both approval pages show, plan and enable from the request, not the live wallet', () => {
  for (const page of ['SignTransaction.tsx', 'SignAuthEntry.tsx']) {
    const text = source(`../src/app/src/pages/approval/${page}`)
    assert.match(text, /requestContextOf\(/, page)
    assert.match(text, /requestChanges\(/, page)
    assert.match(text, /<RequestChangedBoxes/, page)
    assert.match(text, /<AddressChip publicKey=\{request\.publicKey\} \/>/, page)
    assert.match(text, /useStellarChain\(\s*request/, page)
    assert.match(text, /disabled:[\s\S]{0,120}changes\.length > 0/, page)
  }
  const auth = source('../src/app/src/pages/approval/SignAuthEntry.tsx')
  assert.match(auth, /planAuthEntry\(entryXdr, request\.publicKey, request\.networkPassphrase\)/)
})
