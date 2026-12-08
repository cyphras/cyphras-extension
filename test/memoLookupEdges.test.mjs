// The worker's memo lookup under load: requests for several sites at once, and transactions that
// name more destinations than the time budget can check.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { stubChromeStorage } from './support/chrome.mjs'

resolveSources()
const { memoVerdict } = await import('../src/background/signers/memo.ts')
const { lookupMemoStatuses } = await import('../src/background/memoLookup.ts')

const FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/horizon-accounts.json', import.meta.url), 'utf8')
)
const record = FIXTURE.responses.find((r) => r.name === 'memoRequired')
const REQUIRED = record.url.slice(record.url.lastIndexOf('/') + 1)
const MAINNET = { horizonUrl: 'https://horizon.example', passphrase: Networks.PUBLIC }
const keyOf = (n) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, n)).publicKey()
const SECOND = keyOf(0x51)

const accountOf = (url) => url.slice(url.lastIndexOf('/') + 1)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The fixture record answered as the account asked for, so every account requires a memo.
function requiredRecord(account) {
  const body = JSON.parse(record.body)
  body.account_id = account
  body.id = account
  return new Response(JSON.stringify(body), { status: 200 })
}

let session
beforeEach(() => {
  session = stubChromeStorage().session
})

test('two requests looked up at the same time both keep their requirement for the session', async () => {
  const fast = async (url) => requiredRecord(accountOf(url))
  const slow = async (url) => {
    await sleep(20)
    return requiredRecord(accountOf(url))
  }
  const [a, b] = await Promise.all([
    lookupMemoStatuses(MAINNET, [REQUIRED], fast),
    lookupMemoStatuses(MAINNET, [SECOND], slow),
  ])
  assert.deepEqual(a, { [REQUIRED]: 'required' })
  assert.deepEqual(b, { [SECOND]: 'required' })
  const seen = session.peek('memoRequiredSeen')?.[Networks.PUBLIC] ?? []
  assert.deepEqual([...seen].sort(), [REQUIRED, SECOND].sort())
})

test('a destination the budget does not reach is unknown, never not required', async () => {
  const decoys = Array.from({ length: 12 }, (_, i) => keyOf(0x60 + i))
  const slow404 = async (url) => {
    await sleep(40)
    const account = accountOf(url)
    if (account === REQUIRED) return requiredRecord(account)
    return new Response('{"status":404}', { status: 404 })
  }
  const targets = [...decoys, REQUIRED]
  const statuses = await lookupMemoStatuses(MAINNET, targets, slow404, 100)
  const verdict = memoVerdict(targets, statuses)
  assert.equal(statuses[REQUIRED], 'unknown')
  assert.ok(verdict.unknown.includes(REQUIRED))
  assert.ok(!verdict.required.includes(REQUIRED))
  assert.ok(Object.values(statuses).every((s) => s !== 'required'))
})

test('a lookup that starts before a found requirement is stored asks Horizon itself', async () => {
  let storeWrites = 0
  const set = session.set.bind(session)
  session.set = async (items) => {
    storeWrites++
    await sleep(30)
    return set(items)
  }
  const first = lookupMemoStatuses(MAINNET, [REQUIRED], async (url) =>
    requiredRecord(accountOf(url))
  )
  await sleep(5)
  const flooded = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '0' } })
  const second = await lookupMemoStatuses(MAINNET, [REQUIRED], flooded)
  assert.deepEqual(await first, { [REQUIRED]: 'required' })
  assert.deepEqual(memoVerdict([REQUIRED], second), { required: [], unknown: [REQUIRED] })
  const third = await lookupMemoStatuses(MAINNET, [REQUIRED], flooded)
  assert.deepEqual(third, { [REQUIRED]: 'required' })
  assert.ok(storeWrites >= 1)
})
