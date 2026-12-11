// Runs the Send page's own handlers (Send.tsx, loaded as the bundler compiles it) against a mocked
// Horizon: the destination and memo are typed into the form elements the page returns and
// Continue is pressed, then the test reads which requests went out and what the page shows. Hooks
// run in a small single-component runner; contexts, router and prices are stubs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { createServer } from 'vite'
import { WALLET } from './support/auth.mjs'

const FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/horizon-accounts.json', import.meta.url), 'utf8')
)
const byName = Object.fromEntries(FIXTURE.responses.map((r) => [r.name, r]))
const accountOf = (r) => r.url.slice(r.url.lastIndexOf('/') + 1)
const REQUIRED = accountOf(byName.memoRequired)
const PLAIN = accountOf(byName.noDataEntry)
const MISSING = accountOf(byName.notFound)
const HORIZON = 'https://horizon.example'
const USDC_ISSUER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x21)).publicKey()

const MEMO_REQUIRED_ERROR = 'This account needs a memo. Add the memo the recipient gave you.'
const UNCHECKED_NOTE =
  'Could not check whether this account needs a memo. If you are sending to an exchange, add the memo it gave you.'

const SHIMS = {
  react: `const h = () => globalThis.__sendHarness
export function useState(init) { return h().useState(init) }
export function useRef(init) { return h().useRef(init) }
export function useEffect() {}`,
  'react-router-dom': `export const useLocation = () => ({ state: null })
export const useNavigate = () => () => {}`,
  '@/context/WalletContext': `export const useWallet = () => globalThis.__sendHarness.wallet`,
  '@/context/NetworkContext': `export const useNetwork = () => ({ activeNetwork: globalThis.__sendHarness.network })`,
  '@/context/PreferencesContext': `export const usePreferences = () => ({ getExplorerTxUrl: () => '', formatValue: (n) => String(n) })`,
  '@/hooks/useBalances': `export const useBalances = () => ({ balances: globalThis.__sendHarness.balances, refresh() {} })`,
  '@/hooks/useStellarChain': `export const useStellarChain = () => ({ name: 'Stellar', icon: '' })`,
  '@/lib/api': `export const fetchPrices = async () => {
  await globalThis.__sendHarness.pricesGate?.()
  return { prices: {} }
}
export const priceKey = (a) => a.code`,
}

const app = fileURLToPath(new URL('../src/app/', import.meta.url))
const server = await createServer({
  configFile: false,
  root: app,
  logLevel: 'silent',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false },
  define: { __APP_VERSION__: '"0.7.0"' },
  plugins: [
    {
      name: 'send-shims',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/pages/Send.tsx')) return
        let out = code
        for (const name of Object.keys(SHIMS)) {
          out = out.replace(`from '${name}'`, `from '/@shim/${name}'`)
        }
        return out
      },
      resolveId(source) {
        if (source.startsWith('/@shim/')) return `\0shim:${source.slice('/@shim/'.length)}`
      },
      load(id) {
        if (id.startsWith('\0shim:')) return SHIMS[id.slice('\0shim:'.length)]
      },
    },
  ],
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

const realFetch = globalThis.fetch
after(() => {
  globalThis.fetch = realFetch
})

function balance(code, issuer, isNative) {
  return {
    chain: 'stellar:pubnet',
    code,
    issuer,
    balance: '1000',
    decimals: 7,
    usdPrice: null,
    usdValue: null,
    change24h: null,
    isNative,
  }
}

// One mounted Send page: state lives in `hooks`, every read of the page renders it again.
class SendPage {
  constructor(Send) {
    this.Send = Send
    this.hooks = []
    this.messages = []
    this.wallet = { status: { publicKey: WALLET }, accounts: [] }
    this.network = { id: 'mainnet', horizonUrl: HORIZON, passphrase: Networks.PUBLIC }
    this.balances = [balance('XLM', '', true), balance('USDC', USDC_ISSUER, false)]
  }

  useState(init) {
    const i = this.cursor++
    if (!(i in this.hooks)) this.hooks[i] = typeof init === 'function' ? init() : init
    return [
      this.hooks[i],
      (next) => {
        this.hooks[i] = typeof next === 'function' ? next(this.hooks[i]) : next
      },
    ]
  }

  useRef(init) {
    const i = this.cursor++
    if (!(i in this.hooks)) this.hooks[i] = { current: init }
    return this.hooks[i]
  }

  render() {
    this.cursor = 0
    globalThis.__sendHarness = this
    return this.Send()
  }

  find(pred) {
    const found = []
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object' || !node.props) return
      if (pred(node)) found.push(node)
      for (const value of Object.values(node.props)) walk(value)
    }
    walk(this.render())
    return found
  }

  one(pred, what) {
    const found = this.find(pred)
    assert.equal(found.length, 1, what)
    return found[0]
  }

  text() {
    const parts = []
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (typeof node === 'string' || typeof node === 'number') return parts.push(String(node))
      if (!node || typeof node !== 'object' || !node.props) return
      for (const value of Object.values(node.props)) walk(value)
    }
    walk(this.render())
    return parts.join(' ').replace(/\s+/g, ' ')
  }

  pickStellarRecipient(address) {
    const step = this.one((n) => typeof n.props.onContinue === 'function', 'recipient step')
    step.props.onContinue(address, 'stellar')
  }

  // The recipient row's Change goes back to the recipient step, where another address is picked.
  changeRecipient(address) {
    const row = this.one(
      (n) => n.props.networkName === 'Stellar' && typeof n.props.onChange === 'function',
      'recipient row'
    )
    row.props.onChange()
    this.pickStellarRecipient(address)
  }

  memoInput() {
    return this.one(
      (n) =>
        n.type === 'input' &&
        ['Optional', 'Required for this account'].includes(n.props.placeholder),
      'memo input'
    )
  }

  typeMemo(value) {
    this.memoInput().props.onChange({ target: { value } })
  }

  selectAsset(key) {
    // Hook slot of selectedAssetKey: the useState whose initial value is 'XLM:'.
    const i = this.hooks.indexOf('XLM:')
    assert.ok(i >= 0)
    this.hooks[i] = key
  }

  continueButton() {
    return this.one((n) => n.props.onClick?.name === 'handleContinue', 'Continue')
  }

  async pressContinue() {
    await this.continueButton().props.onClick()
    // let the BUILD_PAYMENT_XDR callback land
    await new Promise((resolve) => setImmediate(resolve))
  }

  built() {
    return this.messages.filter((m) => m.type === 'BUILD_PAYMENT_XDR')
  }
}

let calls
let urls
let answers

function horizonAnswer(account) {
  const record = FIXTURE.responses.find((r) => accountOf(r) === account) ?? byName.notFound
  return new Response(record.body, {
    status: record.status,
    headers: { 'Content-Type': record.contentType },
  })
}

beforeEach(() => {
  calls = []
  urls = []
  answers = {}
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (!u.includes('/accounts/')) throw new Error(`unexpected fetch ${u}`)
    urls.push(u)
    const account = u.slice(u.lastIndexOf('/') + 1)
    calls.push(account)
    const answer = answers[account]
    if (typeof answer === 'function') return answer(calls.filter((c) => c === account).length)
    return horizonAnswer(account)
  }
})

async function openSend() {
  const { default: Send } = await server.ssrLoadModule('/src/pages/Send.tsx')
  const page = new SendPage(Send)
  globalThis.chrome = {
    runtime: {
      sendMessage(message, callback) {
        page.messages.push(message)
        if (message.type === 'BUILD_PAYMENT_XDR') callback({ xdr: 'AAAA' })
      },
    },
    storage: { local: { get() {}, set() {} } },
  }
  return page
}

async function formFor(destination, { memo = '', amount = '1' } = {}) {
  const page = await openSend()
  page.pickStellarRecipient(destination)
  page.render()
  const amountInput = page.one(
    (n) => n.props.value === '' && typeof n.props.onChange === 'function' && n.type?.name,
    'amount'
  )
  amountInput.props.onChange(amount)
  if (memo) page.typeMemo(memo)
  return page
}

const errorText = (page) =>
  page
    .find(
      (n) =>
        n.props.id === 'send-form-error' || n.props.className?.includes?.('text-destructive mb-3')
    )
    .map((n) => n.props.children)
    .join('')

test('memo required and empty: Continue builds nothing, shows the block and marks the field', async () => {
  const page = await formFor(REQUIRED)
  await page.pressContinue()
  assert.deepEqual(page.built(), [])
  assert.equal(errorText(page), MEMO_REQUIRED_ERROR)
  assert.equal(page.memoInput().props.placeholder, 'Required for this account')
  assert.deepEqual(calls, [REQUIRED])
})

test('memo required, then a memo typed: the error clears and Continue builds with the memo', async () => {
  const page = await formFor(REQUIRED)
  await page.pressContinue()
  page.typeMemo('12345')
  assert.equal(errorText(page), '')
  await page.pressContinue()
  assert.equal(page.built().length, 1)
  assert.equal(page.built()[0].payment.memo, '12345')
})

test('memo required: changing the recipient clears the marker and checks the new one', async () => {
  const page = await formFor(REQUIRED)
  await page.pressContinue()
  page.changeRecipient(PLAIN)
  assert.equal(page.memoInput().props.placeholder, 'Optional')
  assert.equal(errorText(page), '')
  await page.pressContinue()
  assert.deepEqual(calls, [REQUIRED, PLAIN])
  assert.equal(page.built().length, 1)
  assert.equal(page.built()[0].payment.destination, PLAIN)
})

test('no data entry or no account: Continue builds and the review has no memo note', async () => {
  for (const destination of [PLAIN, MISSING]) {
    calls = []
    const page = await formFor(destination)
    await page.pressContinue()
    assert.equal(page.built().length, 1, destination)
    assert.ok(!page.text().includes(UNCHECKED_NOTE), destination)
    assert.deepEqual(calls, [destination])
  }
})

test('Horizon down (503 twice): Continue builds and the review shows the memo note', async () => {
  answers[REQUIRED] = () => new Response('{}', { status: 503, headers: { 'Retry-After': '0' } })
  const page = await formFor(REQUIRED)
  await page.pressContinue()
  assert.equal(page.built().length, 1)
  assert.ok(page.text().includes(UNCHECKED_NOTE))
  const confirm = page.find((n) => n.props.onClick?.name === 'handleConfirm')
  assert.ok(confirm.every((n) => !n.props.disabled))
})

test('a 429 answered on retry with the record still blocks', async () => {
  answers[REQUIRED] = (n) =>
    n === 1
      ? new Response('{}', { status: 429, headers: { 'Retry-After': '0' } })
      : horizonAnswer(REQUIRED)
  const page = await formFor(REQUIRED)
  await page.pressContinue()
  assert.deepEqual(page.built(), [])
  assert.equal(errorText(page), MEMO_REQUIRED_ERROR)
  assert.deepEqual(calls, [REQUIRED, REQUIRED])
})

test('a timed-out lookup does not block and is shown as not checked', async () => {
  answers[REQUIRED] = () => Promise.reject(new DOMException('timed out', 'TimeoutError'))
  const page = await formFor(REQUIRED)
  await page.pressContinue()
  assert.equal(page.built().length, 1)
  assert.ok(page.text().includes(UNCHECKED_NOTE))
})

test('a record for another account, or an odd value, is never read as required', async () => {
  const body = JSON.parse(byName.memoRequired.body)
  answers[PLAIN] = () => new Response(JSON.stringify(body), { status: 200 })
  const page = await formFor(PLAIN)
  await page.pressContinue()
  assert.equal(page.built().length, 1)
  assert.ok(page.text().includes(UNCHECKED_NOTE))

  calls = []
  body.data = { 'config.memo_required': 'MTE=' }
  answers[REQUIRED] = () => new Response(JSON.stringify(body), { status: 200 })
  const other = await formFor(REQUIRED)
  await other.pressContinue()
  assert.equal(other.built().length, 1)
  assert.ok(!other.text().includes(UNCHECKED_NOTE))
})

test('a memo already typed: no lookup for XLM', async () => {
  const page = await formFor(REQUIRED, { memo: 'deposit 7' })
  await page.pressContinue()
  assert.deepEqual(calls, [])
  assert.equal(page.built().length, 1)
})

test('a token payment without a memo reads the account once for trustline and memo', async () => {
  const body = JSON.parse(byName.memoRequired.body)
  body.balances.push({
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    balance: '0',
  })
  answers[REQUIRED] = () => new Response(JSON.stringify(body), { status: 200 })
  const page = await formFor(REQUIRED)
  page.selectAsset(`USDC:${USDC_ISSUER}`)
  await page.pressContinue()
  assert.deepEqual(calls, [REQUIRED])
  assert.deepEqual(page.built(), [])
  assert.equal(errorText(page), MEMO_REQUIRED_ERROR)
})

test('the recipient changed while its account was read: nothing is built for the old one', async () => {
  let release
  answers[REQUIRED] = () =>
    new Promise((resolve) => {
      release = () => resolve(horizonAnswer(REQUIRED))
    })
  const page = await formFor(REQUIRED, { memo: '' })
  const pressed = page.continueButton().props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  page.changeRecipient(PLAIN)
  release()
  await pressed
  assert.deepEqual(page.built(), [])
  assert.equal(errorText(page), '')
  assert.equal(page.memoInput().props.placeholder, 'Optional')
})

test('the lookup goes to the Horizon of the active network', async () => {
  const page = await openSend()
  page.network = {
    id: 'testnet',
    horizonUrl: 'https://horizon-testnet.example',
    passphrase: Networks.TESTNET,
  }
  page.balances = [{ ...balance('XLM', '', true), chain: 'stellar:testnet' }]
  page.pickStellarRecipient(REQUIRED)
  page
    .one(
      (n) => n.props.value === '' && typeof n.props.onChange === 'function' && n.type?.name,
      'amount'
    )
    .props.onChange('1')
  await page.pressContinue()
  assert.deepEqual(page.built(), [])
  assert.equal(errorText(page), MEMO_REQUIRED_ERROR)
  assert.deepEqual(urls, [`https://horizon-testnet.example/accounts/${REQUIRED}`])
})

test('a memo typed while the recipient is checked is shown in the review only if it is signed', async () => {
  let release
  answers[REQUIRED] = (n) =>
    n === 1
      ? new Promise((resolve) => {
          release = () =>
            resolve(new Response('{}', { status: 503, headers: { 'Retry-After': '0' } }))
        })
      : new Response('{}', { status: 503 })
  const page = await formFor(REQUIRED)
  const pressed = page.continueButton().props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  page.typeMemo('104857')
  release()
  await pressed
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(page.built().length, 1)
  const signedMemo = page.built()[0].payment.memo
  const review = page.text()
  if (review.includes('104857')) assert.equal(signedMemo, '104857')
})

// Holds the price fetch that runs after the recipient check, until the returned release is called.
function holdPrices(page) {
  let release
  const held = new Promise((resolve) => {
    release = resolve
  })
  page.pricesGate = () => held
  return () => {
    page.pricesGate = undefined
    release()
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a memo typed during the check and cleared before the build still blocks for a required account', async () => {
  const page = await formFor(REQUIRED)
  const release = holdPrices(page)
  page.typeMemo('555')
  page.typeMemo('')
  const pressed = page.continueButton().props.onClick()
  await tick()
  release()
  await pressed
  assert.deepEqual(page.built(), [])
  assert.equal(errorText(page), MEMO_REQUIRED_ERROR)
})

test('a required account: memo typed during the price fetch, then cleared, builds nothing', async () => {
  const page = await formFor(REQUIRED)
  const release = holdPrices(page)
  const pressed = page.continueButton().props.onClick()
  await tick()
  await tick()
  page.typeMemo('777')
  page.typeMemo('')
  release()
  await pressed
  await tick()
  assert.deepEqual(page.built(), [])
})

test('memo type switched while the payment is prepared: the review and the payment agree', async () => {
  const page = await formFor(PLAIN, { memo: '123' })
  const release = holdPrices(page)
  const pressed = page.continueButton().props.onClick()
  await tick()
  page.one((n) => n.type === 'button' && n.props.children === 'ID', 'ID toggle').props.onClick()
  release()
  await pressed
  await tick()
  const [build] = page.built()
  assert.equal(build.payment.memo, '123')
  assert.equal(build.payment.memoType, 'id')
  const typeRows = page.find((n) => n.props.label === 'Memo type').map((n) => n.props.children)
  assert.ok(
    typeRows.every((t) => t === 'id'),
    typeRows.join()
  )
})

test('back from the review, a new memo and Continue: the second build and review carry it', async () => {
  const page = await formFor(PLAIN, { memo: 'first' })
  await page.pressContinue()
  page.typeMemo('second')
  assert.ok(page.text().includes('first'))
  await page.pressContinue()
  assert.deepEqual(
    page.built().map((b) => b.payment.memo),
    ['first', 'second']
  )
  const memoRows = page.find((n) => n.props.label === 'Memo').map((n) => n.props.children)
  assert.ok(memoRows.length > 0)
  assert.ok(!page.text().includes('first'))
})

test('the recipient changed during the price fetch: the review names the account paid', async () => {
  const page = await formFor(PLAIN, { memo: 'x' })
  const release = holdPrices(page)
  const pressed = page.continueButton().props.onClick()
  await tick()
  page.changeRecipient(MISSING)
  release()
  await pressed
  await tick()
  const [build] = page.built()
  const to = page.find((n) => n.props.label === 'To')
  const shown = []
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!node || typeof node !== 'object' || !node.props) return
    if (typeof node.props.address === 'string') shown.push(node.props.address)
    for (const v of Object.values(node.props)) walk(v)
  }
  walk(to)
  assert.ok(shown.length > 0)
  assert.ok(
    shown.every((a) => a === build.payment.destination),
    shown.join()
  )
})

test('the asset switched during the price fetch: the review mark is for the asset paid', async () => {
  const FAKE_ISSUER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x22)).publicKey()
  const page = await openSend()
  page.balances.push({ ...balance('USDC', FAKE_ISSUER, false), icon: 'fake.png' })
  page.balances[1].icon = 'usdc.png'
  page.pickStellarRecipient(PLAIN)
  page
    .one(
      (n) => n.props.value === '' && typeof n.props.onChange === 'function' && n.type?.name,
      'amount'
    )
    .props.onChange('1')
  page.typeMemo('m')
  page.selectAsset(`USDC:${FAKE_ISSUER}`)
  const body = JSON.parse(byName.noDataEntry.body)
  body.balances.push({
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: FAKE_ISSUER,
    balance: '0',
  })
  answers[PLAIN] = () => new Response(JSON.stringify(body), { status: 200 })
  const release = holdPrices(page)
  const pressed = page.continueButton().props.onClick()
  await tick()
  await tick()
  const i = page.hooks.indexOf(`USDC:${FAKE_ISSUER}`)
  page.hooks[i] = `USDC:${USDC_ISSUER}`
  release()
  await pressed
  await tick()
  const [build] = page.built()
  assert.equal(build.payment.assetIssuer, FAKE_ISSUER)
  const marks = page.find((n) => n.type?.name === 'VerifiedMark' && n.props.code === 'USDC')
  const reviewMarks = marks.filter((n) => n.props.issuer !== undefined)
  assert.ok(reviewMarks.length > 0)
  assert.ok(
    reviewMarks.every((n) => n.props.issuer === build.payment.assetIssuer),
    reviewMarks.map((n) => n.props.issuer).join()
  )
  const reviewIcon = page.one((n) => Array.isArray(n.props.chainIcons), 'review icon')
  assert.equal(reviewIcon.props.icon, 'fake.png')
})
