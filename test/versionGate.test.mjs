// After an update that replaced the files but not the running background, pages load the new code
// while the old worker answers. Pages compare the worker's version with their own build's and show
// a reload screen instead of the app; a page that throws while rendering shows a crash screen.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { WALLET } from './support/auth.mjs'

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const VERSION = JSON.parse(source('../package.json')).version

const app = fileURLToPath(new URL('../src/app/', import.meta.url))
const server = await createServer({
  configFile: false,
  root: app,
  logLevel: 'silent',
  appType: 'custom',
  define: { __APP_VERSION__: JSON.stringify(VERSION) },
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
const { isVersionMismatch, gateStateOf } = await server.ssrLoadModule('/src/lib/version.ts')
const { ReloadScreen } = await server.ssrLoadModule('/src/components/ReloadScreen.tsx')
const { AppErrorBoundary } = await server.ssrLoadModule('/src/components/AppErrorBoundary.tsx')
const { VersionGate } = await server.ssrLoadModule('/src/components/VersionGate.tsx')

// What a 0.6.0 worker answers to GET_WALLET_STATUS: everything but a version.
const OLD_STATUS = {
  hasWallet: true,
  isLegacy: false,
  isUnlocked: true,
  publicKey: WALLET,
  failedAttempts: 0,
  lockedUntil: 0,
}

test('versions compare exactly, and a missing version is a mismatch', () => {
  assert.equal(isVersionMismatch('0.7.0', { version: '0.7.0' }), false)
  assert.equal(isVersionMismatch('0.7.0', { version: '0.6.0' }), true)
  assert.equal(isVersionMismatch('0.7.0', { version: undefined }), true)
  assert.equal(isVersionMismatch('0.7.0', {}), true)
  assert.equal(isVersionMismatch('0.7.0', OLD_STATUS), true)
  assert.equal(isVersionMismatch('0.7.0', { version: 7 }), true)
  assert.equal(isVersionMismatch('0.7.0', { version: '0.7.0 ' }), true)
  assert.equal(isVersionMismatch('0.7.0', null), false)
  assert.equal(isVersionMismatch('0.7.0', undefined), false)
})

test('a worker that has not answered keeps the page waiting, never on the reload screen', () => {
  assert.equal(gateStateOf('0.7.0', undefined, true), 'waiting')
  assert.equal(gateStateOf('0.7.0', { version: '0.6.0' }, true), 'waiting')
  assert.equal(gateStateOf('0.7.0', undefined, false), 'waiting')
  assert.equal(gateStateOf('0.7.0', null, false), 'waiting')
  assert.equal(gateStateOf('0.7.0', 'pong', false), 'waiting')
  assert.equal(gateStateOf('0.7.0', OLD_STATUS, false), 'mismatch')
  assert.equal(gateStateOf('0.7.0', {}, false), 'mismatch')
  assert.equal(gateStateOf('0.7.0', { ...OLD_STATUS, version: '0.6.0' }, false), 'mismatch')
  assert.equal(gateStateOf('0.7.0', { ...OLD_STATUS, version: '0.7.0' }, false), 'match')
})

test('the build version the page compares is the manifest version the worker reports', () => {
  assert.equal(JSON.parse(source('../manifest.json')).version, VERSION)
  assert.match(
    source('../src/app/vite.config.ts'),
    /__APP_VERSION__: JSON\.stringify\(pkg\.version\)/
  )
  const index = source('../src/background/index.ts')
  const status = index.slice(index.indexOf('case SERVICE_TYPES.GET_WALLET_STATUS: {'))
  assert.match(
    status.slice(0, status.indexOf('break')),
    /version: chrome\.runtime\.getManifest\(\)\.version,/
  )
  const gate = source('../src/app/src/components/VersionGate.tsx')
  assert.match(gate, /gateStateOf\(__APP_VERSION__, response, failed\)/)
  assert.ok(!gate.includes('getManifest'))
})

const text = (html) =>
  html
    .replace(/<[^>]+>/g, '\n')
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean)
const buttons = (html) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])

test('the reload screen: one title, one sentence, one button, no version numbers', () => {
  const html = renderToStaticMarkup(createElement(ReloadScreen))
  assert.deepEqual(text(html), [
    'Update not finished',
    'Reload the extension to finish the update, then unlock your wallet again.',
    'Reload extension',
  ])
  assert.deepEqual(buttons(html), ['Reload extension'])
  assert.equal(html.match(/<h1/g).length, 1)
  assert.ok(!/\d+\.\d+/.test(text(html).join(' ')))
  assert.ok(!html.includes('autofocus'))
})

test('the crash screen: Try again, then Reload extension', () => {
  const html = renderToStaticMarkup(createElement(ReloadScreen, { crash: true }))
  assert.deepEqual(text(html), [
    'Something went wrong',
    'Cyphras could not show this page, so try again or reload the extension.',
    'Try again',
    'Reload extension',
  ])
  assert.deepEqual(buttons(html), ['Try again', 'Reload extension'])
  assert.ok(html.includes('bg-destructive/10'))
  const screen = source('../src/app/src/components/ReloadScreen.tsx')
  assert.match(screen, /chrome\.runtime\.reload\(\)/)
  assert.match(screen, /window\.location\.reload\(\)/)
  assert.match(screen, /reloading \? 'Reloading\.\.\.' : 'Reload extension'/)
})

test('a render error below the boundary shows the crash screen, not an empty page', () => {
  assert.deepEqual(AppErrorBoundary.getDerivedStateFromError(new TypeError('bad shape')), {
    failed: true,
  })
  const child = createElement('p', null, 'wallet')
  const boundary = new AppErrorBoundary({ children: child })
  assert.equal(renderToStaticMarkup(boundary.render()), '<p>wallet</p>')
  boundary.state = { failed: true }
  const html = renderToStaticMarkup(boundary.render())
  assert.equal(html, renderToStaticMarkup(createElement(ReloadScreen, { crash: true })))
  assert.ok(!html.includes('bad shape'))
})

test('nothing below the gate renders before the worker answers', () => {
  let rendered = false
  const Child = () => {
    rendered = true
    return createElement('p', null, 'app')
  }
  assert.equal(renderToStaticMarkup(createElement(VersionGate, null, createElement(Child))), '')
  assert.equal(rendered, false)
  const gate = source('../src/app/src/components/VersionGate.tsx')
  assert.equal(gate.match(/sendMessage\(/g).length, 1)
  assert.match(gate, /sendMessage\(\{ type: SERVICE_TYPES\.GET_WALLET_STATUS \}/)
  assert.match(gate, /if \(state === 'mismatch'\) return <ReloadScreen \/>/)
})

test('popup, approval window and onboarding are wrapped; the offscreen document is not', () => {
  for (const entry of ['main.tsx', 'approval-main.tsx', 'onboarding-main.tsx']) {
    const flat = source(`../src/app/src/${entry}`).replace(/\s+/g, ' ')
    assert.match(
      flat,
      /<StrictMode> <AppErrorBoundary> <VersionGate> <HashRouter>[\s\S]*<\/HashRouter> <\/VersionGate> <\/AppErrorBoundary> <\/StrictMode>/,
      entry
    )
  }
  const offscreen = source('../src/app/src/offscreen-main.ts')
  assert.ok(!offscreen.includes('VersionGate') && !offscreen.includes('AppErrorBoundary'))
})
