// What's new for this release, as the sheet renders it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const app = fileURLToPath(new URL('../src/app/', import.meta.url))
const server = await createServer({
  configFile: false,
  root: app,
  logLevel: 'silent',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false },
  resolve: { alias: { '@': `${app}src` } },
})
after(() => server.close())
const { WhatsNewSheet } = await server.ssrLoadModule('/src/components/WhatsNewSheet.tsx')

const ITEMS = [
  [
    'Clearer approvals',
    'The approval screen now shows every operation and authorization before you sign.',
  ],
  ['Protocol 30 support', 'Sign transactions and authorizations in the newer Stellar formats.'],
  ['Full contract addresses', 'Addresses that start with W are shown in full when you sign.'],
  [
    'Memo check',
    'Cyphras stops a payment when the receiving account asks for a memo and none is added.',
  ],
  [
    'Smoother updates',
    'If an update is only half applied, Cyphras asks you to reload instead of showing an empty window.',
  ],
]

test('What is new in 0.7.0 lists five items in order', () => {
  const html = renderToStaticMarkup(
    createElement(WhatsNewSheet, {
      open: true,
      version: '0.7.0',
      onClose: () => {},
      onShowAddress: () => {},
    })
  )
  const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) =>
    [...m[1].matchAll(/<span class="block[^"]*">([^<]*)<\/span>/g)].map((s) => s[1])
  )
  assert.deepEqual(items, ITEMS)
  assert.ok(html.includes('What&#x27;s new in 0.7.0'))
  assert.ok(/^[\x20-\x7e\n]*$/.test(ITEMS.flat().join('\n')))
  const home = readFileSync(new URL('../src/app/src/pages/Home.tsx', import.meta.url), 'utf8')
  assert.match(home, /const WHATS_NEW_VERSION = '0\.7\.0'/)
})
