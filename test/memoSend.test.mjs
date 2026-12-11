// Send reads the recipient's account once at Continue, for its trustline and its memo requirement,
// and decides the memo with the rule the approval page uses (src/background/signers/memo.ts).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const send = readFileSync(new URL('../src/app/src/pages/Send.tsx', import.meta.url), 'utf8')
const flat = send.replace(/\s+/g, ' ')

function fn(name) {
  const start = send.indexOf(`function ${name}(`)
  assert.ok(start > 0, name)
  return send.slice(start, send.indexOf('\n  }\n', start))
}

test('one account read serves the trustline and the memo rule', () => {
  assert.match(
    send,
    /import \{ loadAccount, memoStatusOf, type AccountResponse \} from '@bg\/signers\/memo'/
  )
  assert.equal(send.match(/loadAccount\(/g).length, 1)
  assert.ok(!send.includes('/accounts/'))
  for (const gone of ['config.memo_required', 'atob(', 'checkMemoRequired', 'checkTrustline']) {
    assert.ok(!send.includes(gone), gone)
  }
  const cont = fn('handleContinue')
  const read = cont.indexOf('loadAccount(activeNetwork.horizonUrl, destination)')
  assert.ok(read > 0)
  assert.ok(cont.indexOf('!selectedAssetObj.isNative || !memo') < read)
  assert.ok(read < cont.indexOf('hasTrustline(account'))
  assert.ok(
    cont.indexOf('hasTrustline(account') < cont.indexOf('memoStatusOf(account, destination)')
  )
  assert.ok(cont.indexOf('memoStatusOf(account, destination)') < cont.indexOf('buildPreview('))
})

test('a required memo stops Continue before anything is built', () => {
  const cont = fn('handleContinue')
  const required = cont.slice(cont.indexOf("if (memoStatus === 'required')"))
  const branch = required.slice(0, required.indexOf('return') + 6)
  assert.match(branch, /setMemoRequired\(true\)/)
  assert.match(branch, /setError\(MEMO_REQUIRED_ERROR\)/)
  assert.match(branch, /memoInputRef\.current\?\.focus\(\)/)
  assert.ok(!branch.includes('buildPreview(') && !branch.includes('BUILD_PAYMENT_XDR'))
  assert.match(
    send,
    /const MEMO_REQUIRED_ERROR = 'This account needs a memo\. Add the memo the recipient gave you\.'/
  )
  assert.match(send, /placeholder=\{memoRequired \? 'Required for this account' : 'Optional'\}/)
  assert.match(
    flat,
    /checking \? 'Checking recipient\.\.\.' : loading \? 'Preparing\.\.\.' : 'Continue'/
  )
})

test('a lookup that fails is bound to the built preview and shown in the review', () => {
  const cont = fn('handleContinue')
  assert.match(cont, /const memoUnchecked = !built\.memo && memoStatus === 'unknown'/)
  assert.match(cont, /buildPreview\(payment, xlmPrice, amountUsd, memoUnchecked,/)
  assert.match(fn('buildPreview'), /memoUnchecked,\n\s+\}\)/)
  assert.match(fn('rebuildPreview'), /txPreview\.memoUnchecked,/)
  assert.ok(
    flat.includes(
      '{lastPreviewRef.current?.memoUnchecked && ( <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-snug text-foreground"> Could not check whether this account needs a memo. If you are sending to an exchange, add the memo it gave you. </p>'
    )
  )
  const confirm = fn('handleConfirm')
  assert.ok(!confirm.includes('loadAccount(') && !confirm.includes('memoStatusOf('))
})

test('changing the recipient clears the requirement and a stale lookup is dropped', () => {
  assert.equal(send.match(/setDestination\(/g).length, 1)
  const change = fn('changeDestination')
  assert.match(change, /destinationRef\.current = value/)
  assert.match(change, /setDestination\(value\)/)
  assert.match(change, /setMemoRequired\(false\)/)
  assert.match(change, /current === MEMO_REQUIRED_ERROR \? '' : current/)
  const cont = fn('handleContinue')
  const stale = cont.indexOf('if (destinationRef.current !== destination)')
  assert.ok(stale > cont.indexOf('loadAccount(') && stale < cont.indexOf('hasTrustline(account'))
})

test('the memo field is labelled and tied to the error while a memo is required', () => {
  assert.match(send, /aria-label="Memo"/)
  assert.match(send, /aria-required=\{memoRequired \|\| undefined\}/)
  assert.match(send, /aria-invalid=\{\(memoRequired && !memo\) \|\| undefined\}/)
  assert.match(
    send,
    /aria-describedby=\{error === MEMO_REQUIRED_ERROR \? 'send-form-error' : undefined\}/
  )
  assert.match(send, /<p id="send-form-error" role="alert"/)
  assert.match(send, /<span className="ml-1 text-destructive" aria-hidden="true">/)
})
