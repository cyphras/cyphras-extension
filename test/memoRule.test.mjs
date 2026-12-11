// An account that sets config.memo_required to "1" (SEP-29) refuses payments without a memo. The
// Horizon records are real mainnet responses (test/fixtures/horizon-accounts.json, with the sha256
// of each body as fetched); the transactions are constructed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'
import {
  Account,
  Asset,
  Keypair,
  Memo,
  MuxedAccount,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { stubChromeStorage } from './support/chrome.mjs'
import { OTHER, WALLET } from './support/auth.mjs'

resolveSources()
const { accountUrl, loadAccount, memoDestinations, memoStatusOf, memoVerdict, parseMemoStatuses } =
  await import('../src/background/signers/memo.ts')
const { lookupMemoStatuses } = await import('../src/background/memoLookup.ts')

const FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/horizon-accounts.json', import.meta.url), 'utf8')
)
const byName = Object.fromEntries(FIXTURE.responses.map((r) => [r.name, r]))
const accountOf = (r) => r.url.slice(r.url.lastIndexOf('/') + 1)
const REQUIRED = accountOf(byName.memoRequired)
const PLAIN = accountOf(byName.noDataEntry)
const MISSING = accountOf(byName.notFound)
const MAINNET = { horizonUrl: 'https://horizon.example', passphrase: Networks.PUBLIC }

// A Horizon that answers each account from the fixture, or with `override` when given.
function horizon(override = {}) {
  const calls = []
  const fetchFn = async (url) => {
    const account = url.slice(url.lastIndexOf('/') + 1)
    calls.push(account)
    const answer = override[account]
    if (answer instanceof Error) throw answer
    if (answer) return answer()
    const record = FIXTURE.responses.find((r) => accountOf(r) === account) ?? byName.notFound
    return new Response(record.body, {
      status: record.status,
      headers: { 'Content-Type': record.contentType },
    })
  }
  return { fetchFn, calls }
}

const withData = (data) => {
  const body = JSON.parse(byName.memoRequired.body)
  if (data === undefined) delete body.data
  else body.data = data
  return { status: 200, body }
}

function tx(ops, { memo, source = WALLET } = {}) {
  const builder = new TransactionBuilder(new Account(source, '41'), {
    fee: '100',
    networkPassphrase: Networks.PUBLIC,
    timebounds: { minTime: 0, maxTime: 0 },
  })
  for (const op of ops) builder.addOperation(op)
  if (memo) builder.addMemo(memo)
  return builder.build()
}
const xdrOf = (t) => t.toEnvelope().toXDR('base64')
const pay = (destination) => Operation.payment({ destination, asset: Asset.native(), amount: '1' })

beforeEach(() => {
  stubChromeStorage()
})

test('the fixture bodies are the bytes Horizon returned', () => {
  for (const r of FIXTURE.responses) {
    assert.equal(createHash('sha256').update(r.body).digest('hex'), r.bodySha256, r.name)
    assert.match(r.url, /^https:\/\/horizon\.stellar\.org\/accounts\/G[A-Z2-7]{55}$/)
  }
  assert.equal(JSON.parse(byName.memoRequired.body).data['config.memo_required'], 'MQ==')
  assert.deepEqual(JSON.parse(byName.noDataEntry.body).data, {})
  assert.equal(JSON.parse(byName.notFound.body).status, 404)
})

test('real Horizon records: required, no entry, no account', async () => {
  const { fetchFn } = horizon()
  for (const [account, expected] of [
    [REQUIRED, 'required'],
    [PLAIN, 'not-required'],
    [MISSING, 'not-required'],
  ]) {
    const res = await loadAccount(MAINNET.horizonUrl, account, fetchFn)
    assert.equal(memoStatusOf(res, account), expected, account)
  }
})

test('only the exact value MQ== requires a memo', () => {
  assert.equal(memoStatusOf(withData({ 'config.memo_required': 'MQ==' }), REQUIRED), 'required')
  for (const value of ['MA==', 'MTE=', '', 'MQ', '1', 'mq==']) {
    assert.equal(
      memoStatusOf(withData({ 'config.memo_required': value }), REQUIRED),
      'not-required',
      value
    )
  }
  assert.equal(memoStatusOf(withData({}), REQUIRED), 'not-required')
  assert.equal(memoStatusOf(withData(undefined), REQUIRED), 'not-required')
})

test('any answer other than 200 or 404 is unknown, as is a record for another account', () => {
  for (const status of [0, 400, 403, 429, 500, 502, 503]) {
    assert.equal(memoStatusOf({ status, body: withData({}).body }, REQUIRED), 'unknown', status)
  }
  assert.equal(memoStatusOf({ status: 200 }, REQUIRED), 'unknown')
  assert.equal(memoStatusOf({ status: 200, body: 'text' }, REQUIRED), 'unknown')
  assert.equal(memoStatusOf({ status: 200, body: [] }, REQUIRED), 'unknown')
  assert.equal(memoStatusOf(withData({ 'config.memo_required': 'MQ==' }), PLAIN), 'unknown')
})

test('lookups: an unparsable body, a timeout or a network error give unknown', async () => {
  const cases = {
    'bad JSON': () => new Response('<html>busy</html>', { status: 200 }),
    abort: () => Promise.reject(new DOMException('The operation was aborted', 'AbortError')),
  }
  for (const [name, answer] of Object.entries(cases)) {
    const { fetchFn } = horizon({ [REQUIRED]: answer })
    const res = await loadAccount(MAINNET.horizonUrl, REQUIRED, fetchFn)
    assert.equal(memoStatusOf(res, REQUIRED), 'unknown', name)
  }
  const { fetchFn } = horizon({ [REQUIRED]: new TypeError('Failed to fetch') })
  assert.equal(
    memoStatusOf(await loadAccount(MAINNET.horizonUrl, REQUIRED, fetchFn), REQUIRED),
    'unknown'
  )
})

test('a 5xx, 429 or network error is asked once more; a 404 or 200 is not', async () => {
  let first = true
  const flaky = horizon({
    [REQUIRED]: () => {
      if (!first) return new Response(byName.memoRequired.body, { status: 200 })
      first = false
      return new Response('{}', { status: 503, headers: { 'Retry-After': '0' } })
    },
  })
  const res = await loadAccount(MAINNET.horizonUrl, REQUIRED, flaky.fetchFn)
  assert.equal(memoStatusOf(res, REQUIRED), 'required')
  assert.equal(flaky.calls.length, 2)

  const limited = horizon({
    [REQUIRED]: () => new Response('{}', { status: 429, headers: { 'Retry-After': '0' } }),
  })
  const after = await loadAccount(MAINNET.horizonUrl, REQUIRED, limited.fetchFn)
  assert.equal(memoStatusOf(after, REQUIRED), 'unknown')
  assert.equal(limited.calls.length, 2)

  const down = horizon({ [REQUIRED]: new TypeError('Failed to fetch') })
  await loadAccount(MAINNET.horizonUrl, REQUIRED, down.fetchFn)
  assert.equal(down.calls.length, 2)

  const plain = horizon()
  await loadAccount(MAINNET.horizonUrl, MISSING, plain.fetchFn)
  await loadAccount(MAINNET.horizonUrl, PLAIN, plain.fetchFn)
  assert.deepEqual(plain.calls, [MISSING, PLAIN])
})

test('three operations to three accounts, one of them requires a memo', async () => {
  const t = tx([pay(PLAIN), pay(REQUIRED), pay(MISSING)])
  const targets = memoDestinations(xdrOf(t), WALLET)
  assert.deepEqual(targets, [PLAIN, REQUIRED, MISSING])
  const { fetchFn } = horizon()
  const statuses = await lookupMemoStatuses(MAINNET, targets, fetchFn)
  assert.deepEqual(memoVerdict(targets, statuses), { required: [REQUIRED], unknown: [] })
})

test('path payments and merges are covered; other operations are not', () => {
  const usd = new Asset('USD', OTHER)
  const covered = tx([
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: '1',
      destination: REQUIRED,
      destAsset: usd,
      destMin: '1',
      path: [],
    }),
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: '1',
      destination: PLAIN,
      destAsset: usd,
      destAmount: '1',
      path: [],
    }),
    Operation.accountMerge({ destination: MISSING }),
  ])
  assert.deepEqual(memoDestinations(xdrOf(covered), WALLET), [REQUIRED, PLAIN, MISSING])
  const other = tx([
    Operation.createAccount({ destination: REQUIRED, startingBalance: '1' }),
    Operation.changeTrust({ asset: usd }),
  ])
  assert.deepEqual(memoDestinations(xdrOf(other), WALLET), [])
})

test('an M destination carries a memo id: not flagged and not looked up', async () => {
  const muxed = new MuxedAccount(new Account(REQUIRED, '0'), '42').accountId()
  assert.match(muxed, /^M/)
  const t = tx([pay(muxed), pay(PLAIN)])
  const targets = memoDestinations(xdrOf(t), WALLET)
  assert.deepEqual(targets, [PLAIN])
  const { fetchFn, calls } = horizon()
  const statuses = await lookupMemoStatuses(MAINNET, targets, fetchFn)
  assert.deepEqual(calls, [PLAIN])
  assert.deepEqual(memoVerdict(targets, statuses), { required: [], unknown: [] })
})

test('a memo of any type satisfies the rule', () => {
  const hex = 'ab'.repeat(32)
  for (const memo of [Memo.text('x'), Memo.id('7'), Memo.hash(hex), Memo.return(hex)]) {
    assert.deepEqual(memoDestinations(xdrOf(tx([pay(REQUIRED)], { memo })), WALLET), [], memo.type)
  }
  assert.deepEqual(memoDestinations(xdrOf(tx([pay(REQUIRED)])), WALLET), [REQUIRED])
})

test('a fee bump is read through its inner transaction', () => {
  const feeSource = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 21))
  for (const [inner, expected] of [
    [tx([pay(REQUIRED)]), [REQUIRED]],
    [tx([pay(REQUIRED)], { memo: Memo.text('x') }), []],
  ]) {
    const bump = TransactionBuilder.buildFeeBumpTransaction(
      feeSource,
      '200',
      inner,
      Networks.PUBLIC
    )
    assert.deepEqual(memoDestinations(xdrOf(bump), WALLET), expected)
  }
})

test('the wallet itself is skipped and a destination is looked up once', async () => {
  const t = tx([
    pay(WALLET),
    pay(REQUIRED),
    pay(REQUIRED),
    Operation.accountMerge({ destination: REQUIRED }),
  ])
  const targets = memoDestinations(xdrOf(t), WALLET)
  assert.deepEqual(targets, [REQUIRED])
  const { fetchFn, calls } = horizon()
  await lookupMemoStatuses(MAINNET, targets, fetchFn)
  assert.deepEqual(calls, [REQUIRED])
})

test('a seen requirement is answered without a request for the rest of the session', async () => {
  const first = horizon()
  assert.deepEqual(await lookupMemoStatuses(MAINNET, [REQUIRED], first.fetchFn), {
    [REQUIRED]: 'required',
  })
  const flooded = horizon({
    [REQUIRED]: () => new Response('{}', { status: 429, headers: { 'Retry-After': '0' } }),
  })
  assert.deepEqual(await lookupMemoStatuses(MAINNET, [REQUIRED], flooded.fetchFn), {
    [REQUIRED]: 'required',
  })
  assert.deepEqual(flooded.calls, [])
  const testnet = { ...MAINNET, passphrase: Networks.TESTNET }
  const other = await lookupMemoStatuses(testnet, [REQUIRED], flooded.fetchFn)
  assert.deepEqual(other, { [REQUIRED]: 'unknown' })
})

test('not required and unknown are never kept', async () => {
  const down = horizon({ [PLAIN]: new TypeError('Failed to fetch') })
  assert.deepEqual(await lookupMemoStatuses(MAINNET, [PLAIN], down.fetchFn), {
    [PLAIN]: 'unknown',
  })
  const up = horizon()
  assert.deepEqual(await lookupMemoStatuses(MAINNET, [PLAIN, MISSING], up.fetchFn), {
    [PLAIN]: 'not-required',
    [MISSING]: 'not-required',
  })
  assert.deepEqual(await lookupMemoStatuses(MAINNET, [PLAIN, MISSING], up.fetchFn), {
    [PLAIN]: 'not-required',
    [MISSING]: 'not-required',
  })
  assert.equal(up.calls.length, 4)
})

test('lookups run four at a time and stop at the budget', async () => {
  const many = Array.from({ length: 10 }, (_, i) =>
    Keypair.fromRawEd25519Seed(Buffer.alloc(32, 40 + i)).publicKey()
  )
  let open = 0
  let peak = 0
  const slow = async (url) => {
    open++
    peak = Math.max(peak, open)
    await new Promise((resolve) => setTimeout(resolve, 5))
    open--
    return new Response(byName.notFound.body, { status: 404 })
  }
  const statuses = await lookupMemoStatuses(MAINNET, many, slow)
  assert.equal(peak, 4)
  assert.ok(Object.values(statuses).every((s) => s === 'not-required'))

  const hang = (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  const started = Date.now()
  const late = await lookupMemoStatuses(MAINNET, [PLAIN, MISSING], hang, 50)
  assert.ok(Date.now() - started < 1000)
  assert.deepEqual(late, { [PLAIN]: 'unknown', [MISSING]: 'unknown' })
})

test('a stored lookup result that is malformed counts as no result', () => {
  const good = JSON.stringify({ [REQUIRED]: 'required', [PLAIN]: 'not-required' })
  assert.deepEqual(parseMemoStatuses(good), { [REQUIRED]: 'required', [PLAIN]: 'not-required' })
  for (const forged of [
    undefined,
    '',
    'not json',
    '[]',
    'null',
    JSON.stringify({ [PLAIN]: 'not-required', [REQUIRED]: 'maybe' }),
    JSON.stringify({ [PLAIN]: 'not-required', [REQUIRED.toLowerCase()]: 'required' }),
    JSON.stringify({ [PLAIN]: true }),
    '{"__proto__":{"x":"not-required"}}',
  ]) {
    const parsed = parseMemoStatuses(forged)
    assert.deepEqual(parsed, {}, String(forged))
    assert.deepEqual(memoVerdict([PLAIN], parsed), { required: [], unknown: [PLAIN] })
  }
})

test('only Horizon not_found for the account counts as no account; any other 404 is unknown', async () => {
  const horizon404 = JSON.parse(byName.notFound.body)
  assert.equal(memoStatusOf({ status: 404, body: horizon404 }, MISSING), 'not-required')
  const other404 = [
    undefined,
    '<html><body>Not Found</body></html>',
    { error: 'not found' },
    { ...horizon404, type: 'https://stellar.org/horizon-errors/bad_request' },
    { ...horizon404, status: 400 },
    [horizon404],
  ]
  for (const body of other404) {
    assert.equal(memoStatusOf({ status: 404, body }, MISSING), 'unknown', JSON.stringify(body))
  }
  // A base URL that is not Horizon: the proxy answers every path with an HTML or JSON 404.
  for (const [type, body] of [
    ['text/html', '<!doctype html><title>404</title>'],
    ['application/json', '{"message":"Route not found"}'],
  ]) {
    const fetchFn = async () =>
      new Response(body, { status: 404, headers: { 'Content-Type': type } })
    const res = await loadAccount('https://rpc.example/soroban', MISSING, fetchFn)
    assert.equal(memoStatusOf(res, MISSING), 'unknown', type)
    const statuses = await lookupMemoStatuses(
      { horizonUrl: 'https://rpc.example/soroban', passphrase: Networks.PUBLIC },
      [MISSING],
      fetchFn
    )
    assert.deepEqual(memoVerdict([MISSING], statuses), { required: [], unknown: [MISSING] })
  }
})

test('the account URL is the base path plus /accounts/<G>, whatever slashes the base has', async () => {
  for (const [base, url] of [
    ['https://horizon.example', `https://horizon.example/accounts/${PLAIN}`],
    ['https://horizon.example/', `https://horizon.example/accounts/${PLAIN}`],
    ['https://p.example/horizon//', `https://p.example/horizon/accounts/${PLAIN}`],
    ['https://p.example/horizon?key=k', `https://p.example/horizon/accounts/${PLAIN}?key=k`],
  ]) {
    assert.equal(accountUrl(base, PLAIN), url, base)
    const asked = []
    await loadAccount(base, PLAIN, async (u) => {
      asked.push(u)
      return new Response(byName.noDataEntry.body, { status: 200 })
    })
    assert.deepEqual(asked, [url], base)
  }
  assert.equal(accountUrl('not a url', PLAIN), null)
  const res = await loadAccount('not a url', PLAIN, async () => {
    throw new Error('no request expected')
  })
  assert.equal(memoStatusOf(res, PLAIN), 'unknown')
})
