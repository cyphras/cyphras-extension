// Every call an authorization covers is listed or counted, and token calls are read only on an exact
// name and argument shape. Real mainnet envelopes cover a root and a nested transfer; the rest is
// constructed (test/support/auth.mjs). The rows are checked by rendering the shared approval parts
// on the server through vite, as the extension's own build compiles them.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Asset, Networks, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { resolveSources } from './support/sources.mjs'
import {
  CONTRACT,
  MUXED,
  OTHER,
  WALLET,
  authEntry,
  invocation,
  scAddress,
} from './support/auth.mjs'

resolveSources()
const { describeAuthEntry, describeTransaction, MAX_LISTED_CALLS } =
  await import('../src/background/signers/describe.ts')

const P30 = JSON.parse(
  readFileSync(new URL('./fixtures/p30-envelopes.json', import.meta.url), 'utf8')
).envelopes
const TOKEN = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
const NATIVE = Asset.native().contractId(Networks.TESTNET)
const address = (a) => xdr.ScVal.scvAddress(scAddress(a))
const i128 = (n) => nativeToScVal(n, { type: 'i128' })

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
const parts = await server.ssrLoadModule('/src/pages/approval/_auth.tsx')

function rows(summary, nativeContract = NATIVE) {
  const html = renderToStaticMarkup(
    createElement(parts.SubCallRows, { auth: summary, self: WALLET, nativeContract })
  )
  // label and value text of each row, in order
  return html
    .replace(/<span class="text-xs text-muted-foreground shrink-0">/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split('\n')
    .map((r) => r.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function tree(subInvocations, root = invocation(CONTRACT, 'hello')) {
  root.subInvocations(subInvocations)
  return describeAuthEntry(authEntry({ type: 'address', invoke: root }))
}

const short = (a) => `${a.slice(0, 4)}...${a.slice(-4)}`

test('real mainnet: a nested transfer is listed with its token rows', () => {
  const fixture = P30.find((f) => f.txHash.startsWith('779dafba'))
  const [auth] = describeTransaction(fixture.envelopeXdr).operations[0].invoke.auth
  assert.equal(auth.subCalls.length, 1)
  assert.deepEqual(auth.subCalls[0].path, [1])
  assert.equal(auth.subCalls[0].call.token.name, 'transfer')
  assert.equal(auth.moreCalls, 0)
  const [first, fn, from, to, amount] = rows(auth, 'none')
  assert.equal(first, `Sub-call 1 ${short(auth.subCalls[0].call.contract)}`)
  assert.equal(fn, 'Function transfer')
  assert.equal(from, `From ${short(auth.subCalls[0].call.token.from)}`)
  assert.equal(to, `To ${short(auth.subCalls[0].call.token.to)}`)
  assert.equal(amount, `Amount ${auth.subCalls[0].call.token.amount} base units`)
})

test('real mainnet: a root transfer is read as a token call', () => {
  const fixture = P30.find((f) => f.txHash.startsWith('8b952c8b'))
  const [auth] = describeTransaction(fixture.envelopeXdr).operations[0].invoke.auth
  assert.equal(auth.root.kind, 'call')
  assert.equal(auth.root.token.name, 'transfer')
  assert.match(auth.root.token.amount, /^-?\d+$/)
})

test('constructed: a nested native transfer shows From, To and the XLM amount', () => {
  const summary = tree([
    invocation(NATIVE, 'transfer', [address(WALLET), address(OTHER), i128(125_000_000n)]),
  ])
  assert.deepEqual(rows(summary), [
    `Sub-call 1 ${short(NATIVE)}`,
    'Function transfer',
    `From ${short(WALLET)} (you)`,
    `To ${short(OTHER)}`,
    'Amount 12.5000000 XLM',
  ])
})

test('constructed: other tokens show base units, negatives keep their sign, W in full', () => {
  const W = MUXED[1].muxed
  const summary = tree([
    invocation(TOKEN, 'transfer', [address(WALLET), address(W), i128(-5n)]),
    invocation(TOKEN, 'approve', [
      address(WALLET),
      address(OTHER),
      i128(7n),
      nativeToScVal(99, { type: 'u32' }),
    ]),
    invocation(TOKEN, 'burn', [address(WALLET), i128(3n)]),
  ])
  const shown = rows(summary)
  assert.ok(shown.includes(`To ${W}`))
  assert.ok(shown.includes('Amount -5 base units'))
  assert.ok(shown.includes(`Spender ${short(OTHER)}`))
  assert.ok(shown.includes('Allowance until ledger 99'))
  assert.ok(shown.includes('Amount 3 base units'))
  assert.ok(shown.includes('Sub-call 3 ' + short(TOKEN)))
})

test('constructed: a token name with another argument shape reads as Could not be read', () => {
  const summary = tree([
    invocation(TOKEN, 'transfer', [address(WALLET), address(OTHER)]),
    invocation(TOKEN, 'transfer', [
      address(WALLET),
      address(OTHER),
      nativeToScVal(1, { type: 'u32' }),
    ]),
    invocation(TOKEN, 'transfer_from', [address(WALLET), address(OTHER), address(OTHER), i128(1n)]),
  ])
  assert.equal(summary.subCalls[0].call.unreadable, true)
  assert.equal(summary.subCalls[1].call.unreadable, true)
  assert.equal(summary.subCalls[2].call.unreadable, undefined)
  assert.equal(summary.subCalls[2].call.token, undefined)
  const shown = rows(summary)
  assert.equal(shown.filter((r) => r === 'Details Could not be read').length, 2)
  assert.ok(shown.includes('Function transfer_from'))
  assert.ok(!shown.some((r) => r.startsWith('From')))
})

test('constructed: a create contract sub-call shows deployer and code', () => {
  const hash = Buffer.alloc(32, 0xab)
  const create = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
      new xdr.CreateContractArgsV2({
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: scAddress(WALLET),
            salt: Buffer.alloc(32),
          })
        ),
        executable: xdr.ContractExecutable.contractExecutableWasm(hash),
        constructorArgs: [i128(1n)],
      })
    ),
    subInvocations: [],
  })
  const summary = tree([create])
  assert.deepEqual(summary.subCalls[0].call, {
    kind: 'create',
    deployer: WALLET,
    code: { wasmHash: hash.toString('hex') },
  })
  assert.deepEqual(rows(summary), [
    'Sub-call 1 Create contract',
    `Deployer ${short(WALLET)} (you)`,
    'Contract code abab...abab',
  ])
})

// A chain of nested calls `depth` deep under the root.
function chain(depth) {
  const top = invocation(TOKEN, 'level1')
  let at = top
  for (let d = 2; d <= depth; d++) {
    const next = invocation(TOKEN, `level${d}`)
    at.subInvocations([next])
    at = next
  }
  return top
}

test('constructed: calls below depth 4 are counted, singular', () => {
  const summary = tree([chain(5)])
  assert.deepEqual(
    summary.subCalls.map((c) => c.path.join('.')),
    ['1', '1.1', '1.1.1', '1.1.1.1']
  )
  assert.equal(summary.moreCalls, 1)
  const shown = rows(summary)
  assert.equal(shown.at(-1), 'More calls 1 more call is not listed. See the XDR below.')
  assert.ok(shown.includes(`Sub-call 1.1.1.1 ${short(TOKEN)}`))
})

test('constructed: calls after the 16th are counted with their descendants, plural', () => {
  const flat = Array.from({ length: 17 }, (_, i) => invocation(TOKEN, `call${i + 1}`))
  flat[16].subInvocations([invocation(TOKEN, 'child')])
  const summary = tree(flat)
  assert.equal(summary.subCalls.length, MAX_LISTED_CALLS)
  assert.equal(summary.moreCalls, 2)
  assert.equal(rows(summary).at(-1), 'More calls 2 more calls are not listed. See the XDR below.')
})

test('every invocation is listed or counted', () => {
  const nested = Array.from({ length: 6 }, () => chain(6))
  const summary = tree(nested)
  assert.equal(summary.subCalls.length + summary.moreCalls, 36)
  const none = tree([])
  assert.deepEqual(rows(none), [])
})

test('each sub-call is a labelled group', () => {
  const html = renderToStaticMarkup(
    createElement(parts.SubCallRows, {
      auth: tree([chain(2)]),
      self: WALLET,
      nativeContract: NATIVE,
    })
  )
  assert.ok(html.includes('role="group" aria-label="Sub-call 1"'))
  assert.ok(html.includes('role="group" aria-label="Sub-call 1.1"'))
})
