import { defineConfig } from 'vite'
import { resolve } from 'path'
import { readFileSync } from 'fs'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { recordShipped } from './vite.notices'

const ROOT = resolve(__dirname, '../..')
const SRC_ROOT = resolve(__dirname, '..')
const DIST = resolve(ROOT, 'dist')
const STELLAR_SDK = resolve(ROOT, 'node_modules/@stellar/stellar-sdk')

// The private payments SDK encodes its ExtData with this stellar-sdk's XDR, so the build runs only on
// the exact version package.json pins, the one that SDK release was tested with.
const manifest = (dir: string) =>
  JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')) as {
    version: string
    dependencies?: Record<string, string>
  }
const pinned = manifest(ROOT).dependencies?.['@stellar/stellar-sdk']
const installed = manifest(STELLAR_SDK).version
if (installed !== pinned) {
  throw new Error(`@stellar/stellar-sdk ${installed} is installed, but package.json pins ${pinned}`)
}

export default defineConfig({
  plugins: [
    nodePolyfills({
      include: ['buffer'],
      globals: {
        Buffer: true,
      },
    }),
    recordShipped('background'),
  ],
  build: {
    outDir: DIST,
    emptyOutDir: false,
    lib: {
      entry: resolve(SRC_ROOT, 'background/index.ts'),
      name: 'background',
      fileName: () => 'background.js',
      formats: ['iife'],
    },
    rollupOptions: {
      output: {
        extend: true,
      },
    },
  },
  resolve: {
    alias: [
      { find: '@constants', replacement: resolve(SRC_ROOT, 'constants') },
      { find: '@ext-types', replacement: resolve(SRC_ROOT, 'types') },
    ],
  },
})
