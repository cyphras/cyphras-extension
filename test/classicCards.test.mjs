// The classic operation cards and warnings as the approval page renders them, through vite as the
// extension build compiles them. Transactions are constructed (test/support/auth.mjs keys).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Account, Asset, Networks, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { resolveSources } from './support/sources.mjs'
import { OTHER, THIRD, WALLET } from './support/auth.mjs'

resolveSources()
const { describeTransaction } = await import('../src/background/signers/describe.ts')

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

function tx(ops) {
  const builder = new TransactionBuilder(new Account(WALLET, '41'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: 0 },
  })
  for (const op of ops) builder.addOperation(op)
  return builder.build().toEnvelope().toXDR('base64')
}

const text = (html) =>
  html
    .replace(/<p class="text-xs font-semibold text-foreground">/g, '\n')
    .replace(/<span class="text-xs text-muted-foreground shrink-0">/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .split('\n')
    .map((r) => r.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

function render(summary) {
  return renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      createElement(parts.OperationWarnings, { operations: summary.operations, self: WALLET }),
      ...summary.operations.map((op, i) =>
        op.classic
          ? createElement(parts.ClassicCard, {
              key: i,
              n: i + 1,
              classic: op.classic,
              source: op.source ?? summary.source,
              self: WALLET,
            })
          : createElement(parts.CannotShowCard, { key: i, n: i + 1 })
      )
    )
  )
}

test('setOptions with a new signer and master weight 0, then a merge: three warnings', () => {
  const summary = describeTransaction(
    tx([
      Operation.setOptions({ signer: { ed25519PublicKey: OTHER, weight: 255 }, masterWeight: 0 }),
      Operation.accountMerge({ destination: OTHER }),
    ])
  )
  const html = render(summary)
  const shown = text(html)
  assert.deepEqual(shown.slice(0, 3), [
    'This adds a signer Another key will be able to sign for the account, with the weight shown. Only approve if you control that key. See operation 1.',
    "Your key stops signing Master weight is set to 0, so this wallet's key can no longer sign for the account. See operation 1.",
    'This closes the account All XLM in the account goes to the address shown and the account is removed. See operation 2.',
  ])
  assert.ok(shown.includes('Operation 1 Change account settings'))
  assert.ok(shown.includes(`Signer ${OTHER}`), 'a key that is not the wallet is shown in full')
  assert.ok(shown.includes('Operation 2 Close account and send all XLM'))
  assert.ok(shown.includes(`Send all XLM to ${OTHER}`))
  assert.ok(html.includes('role="group" aria-label="Operation 2"'))
  assert.equal(html.split('role="alert"').length - 1, 3)
})

test('weights on several operations name them all; another account loses its key', () => {
  const summary = describeTransaction(
    tx([
      Operation.setOptions({ lowThreshold: 1 }),
      Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }),
      Operation.setOptions({ highThreshold: 2 }),
      Operation.setOptions({ masterWeight: 0, source: OTHER }),
      Operation.setOptions({ medThreshold: 3 }),
    ])
  )
  const shown = text(render(summary))
  assert.ok(
    shown.some((r) => r.startsWith('A key stops signing') && r.endsWith('See operation 4.'))
  )
  assert.ok(
    shown.some(
      (r) => r.startsWith('This changes who can sign') && r.endsWith('See operations 1, 3 and 5.')
    )
  )
  assert.ok(shown.includes(`Source account ${OTHER}`))
  assert.ok(shown.includes('Note This operation acts on another account'))
})

test('an operation that cannot be shown: a notice and a reduced card, the rest renders', () => {
  const envelope = xdr.TransactionEnvelope.fromXDR(
    tx([
      Operation.payment({ destination: OTHER, asset: new Asset('USDC', THIRD), amount: '2' }),
      Operation.allowTrust({ trustor: OTHER, assetCode: 'USDC', authorize: 1 }),
    ]),
    'base64'
  )
  envelope.v1().tx().operations()[1].body().allowTrustOp().authorize(7)
  const shown = text(render(describeTransaction(envelope.toXDR('base64'))))
  assert.equal(
    shown[0],
    'This request cannot be shown Cyphras cannot show operation 2 of this transaction, so it cannot be signed. Reject it and try again from the site.'
  )
  assert.ok(shown.includes('Operation 2 Cannot be shown'))
  assert.ok(shown.includes('Amount 2.0000000 USDC'))
  assert.ok(shown.includes(`USDC issuer ${THIRD}`))
})

test('the page disables Sign for an unshowable transaction and counts many operations', () => {
  const page = readFileSync(
    new URL('../src/app/src/pages/approval/SignTransaction.tsx', import.meta.url),
    'utf8'
  )
  assert.match(page, /!isShowable\(summary\)/)
  assert.match(page, /`\$\{summary\.operations\.length\}, listed below`/)
  assert.match(page, /<OperationWarnings operations=\{summary\.operations\}/)
  assert.match(page, /label=\{`Operation \$\{n\}`\}/)
})

test('a 100-operation transaction renders 100 cards', () => {
  const ops = Array.from({ length: 100 }, (_, i) =>
    Operation.payment({ destination: OTHER, asset: Asset.native(), amount: String(i + 1) })
  )
  const html = render(describeTransaction(tx(ops)))
  assert.equal(html.split('role="group"').length - 1, 100)
  assert.ok(html.includes('aria-label="Operation 100"'))
})
