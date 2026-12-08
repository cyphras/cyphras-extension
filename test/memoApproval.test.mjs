// On the approval page a site's payment to an account that requires a memo, sent without one,
// cannot be signed. The worker looks the destinations up once and stores the result with the
// request; the page and the signer then run the same memoVerdict over the same transaction and the
// same result. Horizon is mocked with the real mainnet records of test/fixtures/horizon-accounts.json.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  Account,
  Asset,
  Memo,
  MuxedAccount,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { resolveSources } from './support/sources.mjs'
import { stubChromeStorage } from './support/chrome.mjs'
import { WALLET } from './support/auth.mjs'

resolveSources()
const { memoDestinations, memoVerdict, parseMemoStatuses } =
  await import('../src/background/signers/memo.ts')
const { lookupMemoStatuses } = await import('../src/background/memoLookup.ts')
const { describeTransaction } = await import('../src/background/signers/describe.ts')

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const index = source('../src/background/index.ts')
const page = source('../src/app/src/pages/approval/SignTransaction.tsx')

const FIXTURE = JSON.parse(source('./fixtures/horizon-accounts.json'))
const accountOf = (r) => r.url.slice(r.url.lastIndexOf('/') + 1)
const [REQUIRED, PLAIN, MISSING] = ['memoRequired', 'noDataEntry', 'notFound'].map((name) =>
  accountOf(FIXTURE.responses.find((r) => r.name === name))
)
const MAINNET = { horizonUrl: 'https://horizon.example', passphrase: Networks.PUBLIC }

// Answers each account with its fixture record; accounts in `down` answer 503.
function horizon(down = []) {
  return async (url) => {
    const account = url.slice(url.lastIndexOf('/') + 1)
    if (down.includes(account)) {
      return new Response('{}', { status: 503, headers: { 'Retry-After': '0' } })
    }
    const record =
      FIXTURE.responses.find((r) => accountOf(r) === account) ??
      FIXTURE.responses.find((r) => r.name === 'notFound')
    return new Response(record.body, { status: record.status })
  }
}

function envelope(ops, memo) {
  const builder = new TransactionBuilder(new Account(WALLET, '41'), {
    fee: '100',
    networkPassphrase: Networks.PUBLIC,
    timebounds: { minTime: 0, maxTime: 0 },
  })
  for (const op of ops) builder.addOperation(op)
  if (memo) builder.addMemo(memo)
  return builder.build().toEnvelope().toXDR('base64')
}
const pay = (destination) => Operation.payment({ destination, asset: Asset.native(), amount: '1' })
const muxedRequired = new MuxedAccount(new Account(REQUIRED, '0'), '9').accountId()

// [transaction, accounts whose Horizon is down, expected verdict]
const CASES = {
  'payment to an account that requires a memo': [
    envelope([pay(REQUIRED)]),
    [],
    { required: [REQUIRED], unknown: [] },
  ],
  'the same payment with a memo': [
    envelope([pay(REQUIRED)], Memo.id('7')),
    [],
    { required: [], unknown: [] },
  ],
  'merge into it': [
    envelope([Operation.accountMerge({ destination: REQUIRED })]),
    [],
    { required: [REQUIRED], unknown: [] },
  ],
  'payment to its M address': [envelope([pay(muxedRequired)]), [], { required: [], unknown: [] }],
  'payments to accounts without the entry': [
    envelope([pay(PLAIN), pay(MISSING)]),
    [],
    { required: [], unknown: [] },
  ],
  'Horizon down for one destination': [
    envelope([pay(PLAIN), pay(MISSING)]),
    [PLAIN],
    { required: [], unknown: [PLAIN] },
  ],
  'one required, one unknown': [
    envelope([pay(REQUIRED), pay(PLAIN)]),
    [PLAIN],
    { required: [REQUIRED], unknown: [PLAIN] },
  ],
  'payment to the wallet itself': [envelope([pay(WALLET)]), [], { required: [], unknown: [] }],
}

beforeEach(() => {
  stubChromeStorage()
})

for (const [name, [xdr, down, expected]] of Object.entries(CASES)) {
  test(`page and signer agree (${name})`, async () => {
    // worker, before the window opens
    const targets = memoDestinations(xdr, WALLET)
    const statuses =
      targets.length > 0 ? await lookupMemoStatuses(MAINNET, targets, horizon(down)) : {}
    const payload = targets.length > 0 ? { memoStatuses: JSON.stringify(statuses) } : {}
    // page, from the stored payload
    const shown = memoVerdict(
      memoDestinations(xdr, WALLET),
      parseMemoStatuses(payload.memoStatuses)
    )
    // signer, from its own lookup after approval
    const signer = memoVerdict(targets, statuses)
    assert.deepEqual(shown, signer)
    assert.deepEqual(signer, expected)
    describeTransaction(xdr)
  })
}

test('no covered operation, no lookup and no payload field', async () => {
  const xdr = envelope([Operation.changeTrust({ asset: new Asset('USD', PLAIN) })])
  assert.deepEqual(memoDestinations(xdr, WALLET), [])
  assert.deepEqual(memoVerdict([], parseMemoStatuses(undefined)), { required: [], unknown: [] })
})

test('a forged stored result never reads as not required', () => {
  const xdr = envelope([pay(REQUIRED)])
  for (const forged of [
    '{"x":"not-required"}',
    JSON.stringify({ [REQUIRED]: 'fine' }),
    JSON.stringify([REQUIRED]),
  ]) {
    const shown = memoVerdict(memoDestinations(xdr, WALLET), parseMemoStatuses(forged))
    assert.deepEqual(shown, { required: [], unknown: [REQUIRED] }, forged)
  }
})

function externalHandler(type) {
  const start = index.indexOf(`      case EXTERNAL_SERVICE_TYPES.${type}: {`)
  assert.ok(start > 0, type)
  const end = index.indexOf('\n      case EXTERNAL_SERVICE_TYPES.', start + 1)
  return index.slice(start, end)
}

test('both signing handlers look up before the window opens and refuse before signing', () => {
  for (const [type, targets, result] of [
    ['SIGN_TRANSACTION', 'txMemoTargets', 'txMemo'],
    ['SIGN_AND_SUBMIT', 'sasMemoTargets', 'sasMemo'],
  ]) {
    const body = externalHandler(type)
    const at = (s, from = 0) => body.indexOf(s, from)
    const stored = at('storeApprovalPayload(')
    const approved = at('waitForApproval(')
    const changed = at('changedSince(', approved)
    const verdict = at(`memoVerdict(${targets}, ${result}).required.length > 0`)
    const signed = at('signTransactionXdr(')
    assert.ok(at('rejectForeignNetwork(') < at('memoDestinations('), type)
    assert.ok(at('memoDestinations(') < at('lookupMemoStatuses(activeNetwork,'), type)
    assert.ok(at('lookupMemoStatuses(') < stored, type)
    assert.ok(
      body.slice(stored, approved).includes(`memoStatuses: JSON.stringify(${result})`),
      type
    )
    assert.ok(changed < verdict && verdict < signed, type)
    assert.match(body.slice(verdict, signed), /sendResponse\(\{ error: MEMO_REQUIRED \}\)\s+return/)
  }
  assert.match(index, /const MEMO_REQUIRED = \{\s+code: 'INVALID_PARAMS',/)
})

test('the page disables Sign on the stored lookup for the request account', () => {
  assert.match(
    page,
    /memoVerdict\(\s*memoDestinations\(xdrValue, context\.publicKey\),\s*parseMemoStatuses\(payload\.memoStatuses\)\s*\)/
  )
  assert.match(page, /loading \|\|\s*\(memo\?\.required\.length \?\? 0\) > 0,/)
  assert.match(page, /<OperationWarnings[^>]*memo=\{memo \?\? undefined\}/)
  assert.match(page, /\{memo && <MemoRows memo=\{memo\} \/>\}/)
})

const app = fileURLToPath(new URL('../src/app/', import.meta.url))
const server = await createServer({
  configFile: false,
  root: app,
  logLevel: 'silent',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false },
  resolve: {
    alias: {
      '@': `${app}src`,
      '@bg': fileURLToPath(new URL('../src/background', import.meta.url)),
      '@constants': fileURLToPath(new URL('../src/constants', import.meta.url)),
      '@ext-types': fileURLToPath(new URL('../src/types', import.meta.url)),
    },
  },
})
after(() => server.close())
const parts = await server.ssrLoadModule('/src/pages/approval/_classic.tsx')

const text = (html) =>
  html
    .replace(/<p class="text-xs font-semibold text-foreground">/g, '\n')
    .replace(/<span class="text-xs text-muted-foreground shrink-0">/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split('\n')
    .map((r) => r.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

function render(xdr, memo) {
  const { operations } = describeTransaction(xdr)
  return renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      createElement(parts.OperationWarnings, { operations, self: WALLET, memo }),
      memo && createElement(parts.MemoRows, { memo })
    )
  )
}

test('memo required: one notice and a row naming the account in full', () => {
  const xdr = envelope([pay(REQUIRED)])
  const shown = text(render(xdr, { required: [REQUIRED], unknown: [] }))
  assert.deepEqual(shown, [
    'This account needs a memo The receiving account asks for a memo and this transaction has none, so it cannot be signed. Reject it and ask the site to add the memo.',
    `Memo required by ${REQUIRED}`,
  ])
})

test('several required and one unknown: both notices, rows in that order', () => {
  const xdr = envelope([pay(REQUIRED), pay(MISSING), pay(PLAIN)])
  const shown = text(render(xdr, { required: [REQUIRED, MISSING], unknown: [PLAIN] }))
  assert.deepEqual(shown, [
    'This account needs a memo Some receiving accounts ask for a memo and this transaction has none, so it cannot be signed. Reject it and ask the site to add the memo.',
    'Memo not checked Cyphras could not check whether the receiving account needs a memo. If you are sending to an exchange and no memo is shown above, reject this and ask the site to add one.',
    `Memo required by ${REQUIRED}`,
    `Memo required by ${MISSING}`,
    `Memo not checked for ${PLAIN}`,
  ])
})

test('memo notices sit after the cannot-be-shown notice and before control notices', () => {
  const xdr = envelope([pay(REQUIRED), Operation.accountMerge({ destination: PLAIN })])
  const summary = describeTransaction(xdr)
  summary.operations[0].unrenderable = true
  const html = renderToStaticMarkup(
    createElement(parts.OperationWarnings, {
      operations: summary.operations,
      self: WALLET,
      memo: { required: [REQUIRED], unknown: [PLAIN] },
    })
  )
  const titles = [
    ...html.matchAll(/<p class="text-xs font-semibold text-foreground">([^<]+)/g),
  ].map((m) => m[1])
  assert.deepEqual(titles, [
    'This request cannot be shown',
    'This account needs a memo',
    'Memo not checked',
    'This closes the account',
  ])
})

test('no memo result renders exactly as without the memo check', () => {
  for (const xdr of [
    envelope([pay(REQUIRED)], Memo.text('x')),
    envelope([Operation.accountMerge({ destination: PLAIN })]),
    envelope([pay(muxedRequired)]),
  ]) {
    const { operations } = describeTransaction(xdr)
    const before = renderToStaticMarkup(
      createElement(parts.OperationWarnings, { operations, self: WALLET })
    )
    const empty = { required: [], unknown: [] }
    assert.equal(render(xdr, empty), before)
  }
})

test('the memo copy names no protocol detail', () => {
  const classic = source('../src/app/src/pages/approval/_classic.tsx')
  for (const word of ['config.memo_required', 'MQ==', 'SEP-29', 'muxed', 'INVALID_PARAMS']) {
    assert.ok(!classic.includes(word), word)
    assert.ok(!page.includes(word), word)
  }
})
