// The memo the Send review shows is the memo of the transaction Confirm signs, whenever the memo
// field is edited: before Continue, while the recipient is checked, while the payment is built, and
// after the review opened. Send.tsx runs as the bundler compiles it, with its hooks in a small
// single-component runner; the background builds and signs real transactions from the payment it
// is sent, as the worker does.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  Account,
  Asset,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk'
import { createServer } from 'vite'
import { SECRET, WALLET } from './support/auth.mjs'

const FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/horizon-accounts.json', import.meta.url), 'utf8')
)
const accountOf = (r) => r.url.slice(r.url.lastIndexOf('/') + 1)
const byName = Object.fromEntries(FIXTURE.responses.map((r) => [r.name, r]))
const REQUIRED = accountOf(byName.memoRequired)
const PLAIN = accountOf(byName.noDataEntry)

const SHIMS = {
  react: `const h = () => globalThis.__reviewHarness
export function useState(init) { return h().useState(init) }
export function useRef(init) { return h().useRef(init) }
export function useEffect() {}`,
  'react-router-dom': `export const useLocation = () => ({ state: null })
export const useNavigate = () => () => {}`,
  '@/context/WalletContext': `export const useWallet = () => globalThis.__reviewHarness.wallet`,
  '@/context/NetworkContext': `export const useNetwork = () => ({ activeNetwork: globalThis.__reviewHarness.network })`,
  '@/context/PreferencesContext': `export const usePreferences = () => ({ getExplorerTxUrl: () => '', formatValue: (n) => String(n) })`,
  '@/hooks/useBalances': `export const useBalances = () => ({ balances: globalThis.__reviewHarness.balances, refresh() {} })`,
  '@/hooks/useStellarChain': `export const useStellarChain = () => ({ name: 'Stellar', icon: '' })`,
  '@/lib/api': `export const fetchPrices = async () => { await globalThis.__reviewHarness.prices(); return { prices: {} } }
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
      name: 'review-shims',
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
const { default: Send } = await server.ssrLoadModule('/src/pages/Send.tsx')

const realFetch = globalThis.fetch
after(() => {
  globalThis.fetch = realFetch
})

// The worker's build: the payment as sent, with its memo, on the wallet's account.
function transactionOf(payment) {
  let builder = new TransactionBuilder(new Account(WALLET, '41'), {
    fee: payment.fee,
    networkPassphrase: Networks.PUBLIC,
  })
    .addOperation(
      Operation.payment({
        destination: payment.destination,
        asset: Asset.native(),
        amount: payment.amount,
      })
    )
    .setTimeout(payment.timeout)
  if (payment.memo && payment.memoType === 'text')
    builder = builder.addMemo(Memo.text(payment.memo))
  if (payment.memo && payment.memoType === 'id') builder = builder.addMemo(Memo.id(payment.memo))
  return builder.build()
}

const memoOf = (xdr) => {
  const memo = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC).memo
  return memo.type === 'none' ? undefined : String(memo.value)
}

class Page {
  constructor() {
    this.hooks = []
    this.signed = []
    this.wallet = { status: { publicKey: WALLET }, accounts: [] }
    this.network = {
      id: 'mainnet',
      horizonUrl: 'https://horizon.example',
      passphrase: Networks.PUBLIC,
    }
    this.balances = [
      {
        chain: 'stellar:pubnet',
        code: 'XLM',
        issuer: '',
        balance: '1000',
        decimals: 7,
        usdPrice: null,
        usdValue: null,
        change24h: null,
        isNative: true,
      },
    ]
    this.prices = async () => {}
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
    globalThis.__reviewHarness = this
    return Send()
  }

  find(pred, root = this.render()) {
    const found = []
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object' || !node.props) return
      if (pred(node)) found.push(node)
      for (const value of Object.values(node.props)) walk(value)
    }
    walk(root)
    return found
  }

  one(pred, what, root) {
    const found = this.find(pred, root)
    assert.equal(found.length, 1, what)
    return found[0]
  }

  // The Memo row of the open review sheet, or undefined when the review shows none.
  reviewMemo() {
    const sheet = this.one((n) => n.props.title === 'Confirm send', 'review sheet')
    assert.equal(sheet.props.open, true, 'the review is open')
    const rows = this.find((n) => n.props.label === 'Memo', sheet)
    if (rows.length === 0) return undefined
    assert.equal(rows.length, 1)
    return rows[0].props.children.props.children
  }

  typeMemo(value) {
    this.one(
      (n) =>
        n.type === 'input' &&
        ['Optional', 'Required for this account'].includes(n.props.placeholder),
      'memo input'
    ).props.onChange({ target: { value } })
  }

  async open(destination) {
    globalThis.chrome = {
      runtime: {
        sendMessage: (message, callback) => {
          if (message.type === 'BUILD_PAYMENT_XDR') {
            callback({ xdr: transactionOf(message.payment).toEnvelope().toXDR('base64') })
          }
          if (message.type === 'SIGN_AND_SUBMIT_PAYMENT') {
            const tx = transactionOf(message.payment)
            tx.sign(Keypair.fromSecret(SECRET))
            this.signed.push(tx.toEnvelope().toXDR('base64'))
            callback({ txHash: tx.hash().toString('hex') })
          }
        },
      },
      storage: { local: { get() {}, set() {} } },
    }
    this.one((n) => typeof n.props.onContinue === 'function', 'recipient step').props.onContinue(
      destination,
      'stellar'
    )
    this.one(
      (n) => n.props.value === '' && typeof n.props.onChange === 'function' && n.type?.name,
      'amount'
    ).props.onChange('1')
  }

  pressContinue() {
    return this.one((n) => n.props.onClick?.name === 'handleContinue', 'Continue').props.onClick()
  }

  async confirm() {
    await this.one((n) => n.props.onClick?.name === 'handleConfirm', 'Confirm').props.onClick()
  }
}

// A request that waits until the test lets it answer.
function gate() {
  let open
  const wait = new Promise((resolve) => {
    open = resolve
  })
  return { wait, open }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

let lookup
beforeEach(() => {
  lookup = null
  globalThis.fetch = async (url) => {
    const account = String(url).slice(String(url).lastIndexOf('/') + 1)
    if (lookup) await lookup.wait
    const record = FIXTURE.responses.find((r) => accountOf(r) === account) ?? byName.notFound
    return new Response(record.body, { status: record.status })
  }
})

async function reviewAndSign(page) {
  const shown = page.reviewMemo()
  await page.confirm()
  assert.equal(page.signed.length, 1)
  assert.equal(memoOf(page.signed[0]), shown)
  return shown
}

test('a memo typed before Continue is shown and signed', async () => {
  const page = new Page()
  await page.open(REQUIRED)
  page.typeMemo('111')
  await page.pressContinue()
  await tick()
  assert.equal(await reviewAndSign(page), '111')
})

test('a memo typed while the recipient is checked is built, shown and signed', async () => {
  const page = new Page()
  await page.open(REQUIRED)
  lookup = gate()
  const pressed = page.pressContinue()
  await tick()
  page.typeMemo('222')
  lookup.open()
  await pressed
  await tick()
  assert.equal(await reviewAndSign(page), '222')
})

test('a memo changed while the payment is built is shown and signed as built', async () => {
  const page = new Page()
  await page.open(PLAIN)
  const prices = gate()
  page.prices = () => prices.wait
  const pressed = page.pressContinue()
  await tick()
  await tick()
  page.typeMemo('333')
  prices.open()
  await pressed
  await tick()
  assert.equal(await reviewAndSign(page), '333')
})

test('a memo typed after the review opened changes neither the review nor the signature', async () => {
  const page = new Page()
  await page.open(PLAIN)
  await page.pressContinue()
  await tick()
  assert.equal(page.reviewMemo(), undefined)
  page.typeMemo('444')
  assert.equal(await reviewAndSign(page), undefined)
})

test('a typed memo cleared before the build sends the user back instead of skipping the check', async () => {
  const page = new Page()
  await page.open(REQUIRED)
  page.typeMemo('555')
  const prices = gate()
  page.prices = () => prices.wait
  const pressed = page.pressContinue()
  await tick()
  page.typeMemo('')
  prices.open()
  await pressed
  await tick()
  const sheet = page.one((n) => n.props.title === 'Confirm send', 'review sheet')
  assert.equal(sheet.props.open, false)
  assert.deepEqual(page.signed, [])
})
