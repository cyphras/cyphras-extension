// The wallet signs an authorization entry only when the entry's address credential is the wallet's
// own account, whatever the credential type. A V1 signature does not bind the address it was given
// for, so one made for another address would authorize the wallet's own; V2 and delegate entries
// are held to the same rule so one check covers them all. Entries are constructed
// (test/support/auth.mjs).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Networks } from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { MUXED, OTHER, SECRET, THIRD, WALLET, authEntry } from './support/auth.mjs'

resolveSources()
const { signAuthEntryXdr } = await import('../src/background/signers/stellar.ts')
const { planAuthEntry } = await import('../src/background/signers/describe.ts')

async function signs(entryXdr) {
  try {
    await signAuthEntryXdr(entryXdr, Networks.TESTNET, SECRET)
    return true
  } catch {
    return false
  }
}

const FOREIGN = {
  'V1 rooted at another account': { type: 'address', root: OTHER },
  'V2 rooted at another account': { type: 'addressV2', root: OTHER },
  'V2 rooted at a W contract': { type: 'addressV2', root: MUXED[0].muxed },
  'delegates with the wallet as a delegate': {
    type: 'addressWithDelegates',
    root: OTHER,
    delegates: [{ address: WALLET }],
  },
  'delegates with the wallet nested': {
    type: 'addressWithDelegates',
    root: OTHER,
    delegates: [{ address: THIRD, nested: [{ address: WALLET }] }],
  },
}

for (const [name, spec] of Object.entries(FOREIGN)) {
  test(`refused before the window: ${name}`, async () => {
    const entryXdr = authEntry(spec).toXDR('base64')
    const plan = planAuthEntry(entryXdr, WALLET, Networks.TESTNET)
    assert.equal(plan.signable, false)
    assert.equal(plan.reason, 'notOwnAccount')
    assert.equal(await signs(entryXdr), false)
  })
}

const OWN = {
  'V1 rooted at the wallet': { type: 'address' },
  'V2 rooted at the wallet': { type: 'addressV2' },
  'delegates rooted at the wallet': {
    type: 'addressWithDelegates',
    delegates: [{ address: OTHER }],
  },
}

for (const [name, spec] of Object.entries(OWN)) {
  test(`still signed: ${name}`, async () => {
    const entryXdr = authEntry(spec).toXDR('base64')
    const plan = planAuthEntry(entryXdr, WALLET, Networks.TESTNET)
    assert.equal(plan.signable, true)
    assert.equal(plan.slot, 0)
    assert.equal(await signs(entryXdr), true)
  })
}

test('the background and the page name the refusal', () => {
  const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  assert.match(source('../src/background/index.ts'), /notOwnAccount: ['"]/)
  assert.match(source('../src/app/src/pages/approval/SignAuthEntry.tsx'), /notOwnAccount: /)
})
