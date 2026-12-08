// Muxed contract addresses (W...) are shown and linked wherever the wallet reads one, but no input
// the wallet pays from accepts one: the private payments SDK refuses W recipients, and so do the
// send, exit and unshield forms. Vectors are the golden ones in fixtures/muxed-contracts.json.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { MUXED } from './support/auth.mjs'
import { resolveSources } from './support/sources.mjs'

resolveSources()
const { detectRecipientFamily, identiconKeyFor, shortAddress } =
  await import('../src/app/src/lib/address.ts')

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

// The regex literal a source file assigns to `name`.
function regexIn(path, name) {
  const match = new RegExp(`${name}\\s*=\\s*/(.+)/([a-z]*)\\n`).exec(source(path))
  assert.ok(match, `${name} in ${path}`)
  return new RegExp(match[1], match[2])
}

const W = MUXED.map((v) => v.muxed)

test('every W vector is a 69-character W strkey', () => {
  assert.ok(W.length >= 5)
  for (const w of W) assert.match(w, /^W[A-Z2-7]{68}$/)
})

test('send, exit and unshield inputs refuse W', () => {
  const unshield = regexIn(
    '../src/app/src/components/ShieldedSend.tsx',
    'const STELLAR_DESTINATION'
  )
  const send = new RegExp(
    /return (\/.+\/)\.test\(key\)/.exec(source('../src/app/src/pages/Send.tsx'))[1].slice(1, -1)
  )
  const background = [
    regexIn('../src/background/index.ts', 'const STELLAR_ADDRESS_RE'),
    regexIn('../src/background/index.ts', 'const CONTRACT_RE'),
  ]
  for (const w of W) {
    assert.equal(unshield.test(w), false, w)
    assert.equal(send.test(w), false, w)
    assert.equal(detectRecipientFamily(w), null, w)
    for (const re of background) assert.equal(re.test(w), false, w)
  }
  // the same checks still take what they took before
  const contract = MUXED[0].contract
  assert.ok(unshield.test(contract))
  assert.ok(background[1].test(contract))
})

test('a W counterparty reads back in history rows', () => {
  for (const w of W) {
    assert.equal(shortAddress(w), `${w.slice(0, 6)}...${w.slice(-4)}`)
    assert.match(identiconKeyFor(w), /^G[A-Z2-7]{55}$/)
  }
})

test('Soroscan links a W address as a contract', () => {
  const prefs = source('../src/app/src/context/PreferencesContext.tsx')
  const kind = /const kind = (\/[^/]+\/)\.test\(address\) \? 'contract' : 'account'/.exec(prefs)
  assert.ok(kind)
  const re = new RegExp(kind[1].slice(1, -1))
  for (const w of W) assert.ok(re.test(w), w)
  assert.ok(re.test(MUXED[0].contract))
  assert.ok(!re.test('GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57'))
})

test('approval pages show W in full, without the identicon', () => {
  const auth = source('../src/app/src/pages/approval/_auth.tsx')
  assert.match(auth, /full=\{address\.startsWith\('W'\)\}/)
  const shell = source('../src/app/src/pages/approval/_shell.tsx')
  const fullBranch = shell.slice(shell.indexOf('if (full) {'), shell.indexOf('const short'))
  assert.ok(fullBranch.includes('{publicKey}'))
  assert.ok(!fullBranch.includes('StellarAvatar'))
})
