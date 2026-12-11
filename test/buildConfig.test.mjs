// Every bundle resolves packages through their browser field, as vite does by default for a client
// build: base32.js, which the Stellar SDK imports, has a Node entry that needs a Buffer global.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const CONFIGS = [
  'vite.config.ts',
  'vite.background.config.ts',
  'vite.content.config.ts',
  'vite.bridge.config.ts',
]

test('no build overrides how packages resolve', () => {
  for (const name of CONFIGS) {
    const config = readFileSync(new URL(`../src/app/${name}`, import.meta.url), 'utf8')
    for (const key of ['mainFields', 'conditions', 'ssr']) {
      assert.ok(!new RegExp(`\\b${key}\\b`).test(config), `${name} sets ${key}`)
    }
  }
})

test('the build checks the shipped SDK before it writes the notices', () => {
  const config = readFileSync(new URL('../src/app/vite.config.ts', import.meta.url), 'utf8')
  assert.ok(config.indexOf('checkShippedSdk(') > 0)
  assert.ok(config.indexOf('checkShippedSdk(') < config.indexOf('writeNotices('))
})
