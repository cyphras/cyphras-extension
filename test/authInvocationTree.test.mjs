// A signature on an authorization entry covers its whole invocation tree, not only the root call:
// the root contract can make every sub-call in the tree with the signer's authority. What the
// approval pages are given to show must therefore name every contract and function in the tree.
// Entries are constructed (test/support/auth.mjs).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { CONTRACT, OTHER, WALLET, authEntry, invocation, scAddress } from './support/auth.mjs'

resolveSources()
const { describeAuthEntry, planAuthEntry } = await import('../src/background/signers/describe.ts')

// A token contract other than the root one.
const TOKEN = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'

// A harmless-looking root call whose tree also moves the wallet's tokens.
function rootWithHiddenTransfer() {
  const transfer = invocation(TOKEN, 'transfer', [
    xdr.ScVal.scvAddress(scAddress(WALLET)),
    xdr.ScVal.scvAddress(scAddress(OTHER)),
    nativeToScVal(1_000_000_000n, { type: 'i128' }),
  ])
  const root = invocation(CONTRACT, 'hello')
  root.subInvocations([transfer])
  return authEntry({ type: 'address', invoke: root })
}

function shown(summary) {
  return JSON.stringify(summary)
}

test('the summary of an entry names the sub-calls its signature also authorizes', () => {
  const summary = describeAuthEntry(rootWithHiddenTransfer())
  assert.equal(summary.rootContract, CONTRACT)
  assert.equal(summary.rootFunction, 'hello')
  assert.ok(shown(summary).includes(TOKEN), 'the token contract of the sub-call is not shown')
  assert.ok(shown(summary).includes('transfer'), 'the sub-call function is not shown')
})

test('the plan for signAuthEntry carries the sub-calls to the page', () => {
  const plan = planAuthEntry(rootWithHiddenTransfer().toXDR('base64'), WALLET)
  assert.equal(plan.signable, true)
  assert.ok(shown(plan.summary).includes(TOKEN), 'Authorize is enabled with the sub-call unseen')
})
