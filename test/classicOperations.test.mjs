// Every classic operation is described with its type in plain words and every field that moves
// value or control, and an operation that cannot be described exactly is refused by the page and
// the signer alike. Real mainnet envelopes cover payments, path payments, account creation, offers,
// fee bumps and a 100-operation transaction; the other types are constructed here, labelled.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  Account,
  Asset,
  Claimant,
  LiquidityPoolAsset,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  getLiquidityPoolId,
  xdr,
} from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'
import { OTHER, SECRET, THIRD, WALLET } from './support/auth.mjs'

resolveSources()
const { describeTransaction, isShowable } = await import('../src/background/signers/describe.ts')
const { signTransactionXdr } = await import('../src/background/signers/stellar.ts')

const P30 = JSON.parse(
  readFileSync(new URL('./fixtures/p30-envelopes.json', import.meta.url), 'utf8')
).envelopes
const real = (prefix) => P30.find((f) => f.txHash.startsWith(prefix)).envelopeXdr
const USDC = new Asset('USDC', THIRD)

// constructed: a testnet transaction from the wallet with the given operations
function tx(ops, memo) {
  const builder = new TransactionBuilder(new Account(WALLET, '41'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: 0 },
  })
  for (const op of ops) builder.addOperation(op)
  if (memo) builder.addMemo(memo)
  return builder.build().toEnvelope().toXDR('base64')
}

const card = (xdrB64, i = 0) => describeTransaction(xdrB64).operations[i].classic
const rows = (c) => c.rows.map((r) => [r.label, Object.values(r.value)[0]])

async function signs(xdrB64, passphrase = Networks.TESTNET) {
  try {
    signTransactionXdr(xdrB64, passphrase, SECRET)
    return true
  } catch {
    return false
  }
}

test('real mainnet: payments, path payments, account creation and offers', () => {
  const create = card(real('b6df8d26'))
  assert.equal(create.title, 'Create account')
  assert.deepEqual(
    create.rows.map((r) => r.label),
    ['New account', 'Starting balance']
  )
  assert.match(create.rows[1].value.text, /^\d+\.\d{7} XLM$/)

  const [payment, path] = describeTransaction(real('fa958a5e')).operations
  assert.equal(payment.classic.title, 'Payment')
  assert.equal(payment.classic.rows[0].label, 'To')
  assert.match(payment.classic.rows[1].value.text, /^\d+\.\d{7} \S+$/)
  assert.equal(path.classic.title, 'Payment with conversion')
  assert.deepEqual(
    path.classic.rows.map((r) => r.label).filter((l) => !l.endsWith(' issuer')),
    [
      'To',
      'Send at most',
      'Receive exactly',
      ...(path.classic.rows.some((r) => r.label === 'Via') ? ['Via'] : []),
    ]
  )

  const strictSend = card(real('3be4aeb2'))
  assert.equal(strictSend.title, 'Payment with conversion')
  assert.ok(strictSend.rows.some((r) => r.label === 'Send exactly'))
  assert.ok(strictSend.rows.some((r) => r.label === 'Receive at least'))

  const offers = describeTransaction(real('a35ffd9d')).operations
  assert.equal(offers.length, 2)
  for (const op of offers) {
    assert.match(op.classic.title, /sell offer|Sell offer/)
    assert.ok(op.classic.rows.some((r) => r.label === 'Selling'))
  }
})

test('real mainnet: a 100-operation transaction describes every operation', () => {
  const summary = describeTransaction(real('2d0acf93'))
  assert.equal(summary.operations.length, 100)
  assert.ok(summary.operations.every((op) => op.classic?.title === 'Payment'))
  assert.ok(isShowable(summary))
})

test('real mainnet: every fixture envelope is showable and signs', async () => {
  for (const f of P30) {
    const summary = describeTransaction(f.envelopeXdr)
    assert.ok(isShowable(summary), f.txHash)
    assert.ok(summary.source, f.txHash)
    assert.equal(await signs(f.envelopeXdr, Networks.PUBLIC), true, f.txHash)
  }
})

const pool = new LiquidityPoolAsset(Asset.native(), USDC, 30)
const poolId = getLiquidityPoolId('constant_product', pool.getLiquidityPoolParameters()).toString(
  'hex'
)

// constructed: one operation of each remaining type, with the rows it must show
const CONSTRUCTED = [
  [
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: '10',
      destination: OTHER,
      destAsset: USDC,
      destMin: '9',
      path: [USDC],
    }),
    'Payment with conversion',
    [
      ['To', OTHER],
      ['Send exactly', '10.0000000 XLM'],
      ['Receive at least', '9.0000000 USDC'],
      ['USDC issuer', THIRD],
      ['Via', 'USDC'],
    ],
  ],
  [
    Operation.manageBuyOffer({ selling: USDC, buying: Asset.native(), buyAmount: '5', price: '2' }),
    'Buy offer',
    [
      ['Buying', '5.0000000 XLM'],
      ['Selling', 'USDC'],
      ['USDC issuer', THIRD],
      ['Price', '2 USDC per 1 XLM'],
    ],
  ],
  [
    Operation.manageSellOffer({
      selling: USDC,
      buying: Asset.native(),
      amount: '0',
      price: '1',
      offerId: '7',
    }),
    'Cancel sell offer',
    [
      ['Selling', 'USDC'],
      ['USDC issuer', THIRD],
      ['Buying', 'XLM'],
      ['Offer id', '7'],
    ],
  ],
  [
    Operation.createPassiveSellOffer({
      selling: Asset.native(),
      buying: USDC,
      amount: '3',
      price: '0.5',
    }),
    'Passive sell offer',
    [
      ['Selling', '3.0000000 XLM'],
      ['Buying', 'USDC'],
      ['USDC issuer', THIRD],
      ['Price', '0.5 USDC per 1 XLM'],
    ],
  ],
  [
    Operation.setOptions({
      setFlags: 3,
      clearFlags: 8,
      homeDomain: 'example.com',
      inflationDest: OTHER,
    }),
    'Change account settings',
    [
      ['Inflation destination', OTHER],
      ['Set flags', 'Holders need approval, Approval can be revoked'],
      ['Clear flags', 'Clawback enabled'],
      ['Home domain', 'example.com'],
    ],
  ],
  [
    Operation.changeTrust({ asset: USDC, limit: '1000' }),
    'Add or change trustline',
    [
      ['Asset', 'USDC'],
      ['USDC issuer', THIRD],
      ['Limit', '1000.0000000 USDC'],
    ],
  ],
  [
    Operation.changeTrust({ asset: USDC }),
    'Add or change trustline',
    [
      ['Asset', 'USDC'],
      ['USDC issuer', THIRD],
      ['Limit', 'No limit'],
    ],
  ],
  [
    Operation.changeTrust({ asset: USDC, limit: '0' }),
    'Remove trustline',
    [
      ['Asset', 'USDC'],
      ['USDC issuer', THIRD],
    ],
  ],
  [
    Operation.changeTrust({ asset: pool }),
    'Add or change trustline',
    [
      ['Pool', 'XLM / USDC pool shares'],
      ['USDC issuer', THIRD],
      ['Pool fee', '30 basis points'],
      ['Limit', 'No limit'],
    ],
  ],
  [
    Operation.allowTrust({ trustor: OTHER, assetCode: 'USDC', authorize: 2 }),
    'Change trustline authorization',
    [
      ['Trustor', OTHER],
      ['Asset', 'USDC'],
      ['Authorization', 'Authorized to keep existing offers only'],
    ],
  ],
  [
    Operation.setTrustLineFlags({
      trustor: OTHER,
      asset: USDC,
      flags: { authorized: true, clawbackEnabled: false },
    }),
    'Change trustline authorization',
    [
      ['Trustor', OTHER],
      ['Asset', 'USDC'],
      ['USDC issuer', THIRD],
      ['Set flags', 'Authorized'],
      ['Clear flags', 'Clawback enabled'],
    ],
  ],
  [
    Operation.manageData({ name: 'config', value: 'abc' }),
    'Set data entry',
    [
      ['Name', 'config'],
      ['Value size', '3 bytes'],
    ],
  ],
  [
    Operation.manageData({ name: 'config', value: null }),
    'Remove data entry',
    [['Name', 'config']],
  ],
  [Operation.bumpSequence({ bumpTo: '1000' }), 'Change sequence number', [['Bump to', '1000']]],
  [
    Operation.createClaimableBalance({
      asset: USDC,
      amount: '4',
      claimants: [
        new Claimant(OTHER),
        new Claimant(THIRD, Claimant.predicateBeforeRelativeTime('60')),
      ],
    }),
    'Create claimable balance',
    [
      ['Amount', '4.0000000 USDC'],
      ['USDC issuer', THIRD],
      ['Claimant 1', OTHER],
      ['Claimant 2', THIRD],
      ['Can be claimed', 'With conditions, see the XDR below'],
    ],
  ],
  [
    Operation.claimClaimableBalance({ balanceId: `00000000${'ab'.repeat(32)}` }),
    'Claim claimable balance',
    [['Balance id', `00000000${'ab'.repeat(32)}`]],
  ],
  [
    Operation.beginSponsoringFutureReserves({ sponsoredId: OTHER }),
    'Start paying reserves for another account',
    [['Sponsored account', OTHER]],
  ],
  [Operation.endSponsoringFutureReserves({}), 'Stop paying reserves for another account', []],
  [
    Operation.revokeAccountSponsorship({ account: OTHER }),
    'Revoke sponsorship',
    [
      ['Sponsorship of', 'Account'],
      ['Account', OTHER],
    ],
  ],
  [
    Operation.revokeTrustlineSponsorship({ account: OTHER, asset: USDC }),
    'Revoke sponsorship',
    [
      ['Sponsorship of', 'Trustline'],
      ['Account', OTHER],
      ['Asset', 'USDC'],
      ['USDC issuer', THIRD],
    ],
  ],
  [
    Operation.revokeOfferSponsorship({ seller: OTHER, offerId: '12' }),
    'Revoke sponsorship',
    [
      ['Sponsorship of', 'Offer'],
      ['Account', OTHER],
      ['Offer id', '12'],
    ],
  ],
  [
    Operation.revokeDataSponsorship({ account: OTHER, name: 'config' }),
    'Revoke sponsorship',
    [
      ['Sponsorship of', 'Data entry'],
      ['Account', OTHER],
      ['Name', 'config'],
    ],
  ],
  [
    Operation.revokeClaimableBalanceSponsorship({ balanceId: `00000000${'cd'.repeat(32)}` }),
    'Revoke sponsorship',
    [
      ['Sponsorship of', 'Claimable balance'],
      ['Balance id', `00000000${'cd'.repeat(32)}`],
    ],
  ],
  [
    Operation.revokeLiquidityPoolSponsorship({ liquidityPoolId: poolId }),
    'Revoke sponsorship',
    [
      ['Sponsorship of', 'Liquidity pool'],
      ['Pool id', poolId],
    ],
  ],
  [
    Operation.revokeSignerSponsorship({ account: OTHER, signer: { ed25519PublicKey: THIRD } }),
    'Revoke sponsorship',
    [
      ['Sponsorship of', 'Signer'],
      ['Account', OTHER],
      ['Signer', THIRD],
    ],
  ],
  [
    Operation.clawback({ asset: USDC, amount: '1', from: OTHER }),
    'Clawback',
    [
      ['From', OTHER],
      ['Amount', '1.0000000 USDC'],
      ['USDC issuer', THIRD],
    ],
  ],
  [
    Operation.clawbackClaimableBalance({ balanceId: `00000000${'ef'.repeat(32)}` }),
    'Clawback claimable balance',
    [['Balance id', `00000000${'ef'.repeat(32)}`]],
  ],
  [
    Operation.liquidityPoolDeposit({
      liquidityPoolId: poolId,
      maxAmountA: '10',
      maxAmountB: '20',
      minPrice: '0.5',
      maxPrice: '2',
    }),
    'Add to liquidity pool',
    [
      ['Pool id', poolId],
      ['Most of first asset', '10.0000000'],
      ['Most of second asset', '20.0000000'],
      ['Minimum price', '0.5'],
      ['Maximum price', '2'],
    ],
  ],
  [
    Operation.liquidityPoolWithdraw({
      liquidityPoolId: poolId,
      amount: '5',
      minAmountA: '1',
      minAmountB: '2',
    }),
    'Withdraw from liquidity pool',
    [
      ['Pool id', poolId],
      ['Pool shares', '5.0000000 pool shares'],
      ['Least of first asset', '1.0000000'],
      ['Least of second asset', '2.0000000'],
    ],
  ],
  [Operation.inflation({}), 'Inflation (no longer used)', []],
]

test('constructed: each operation type shows its words and rows', async () => {
  for (const [op, title, expected] of CONSTRUCTED) {
    const envelope = tx([op])
    const c = card(envelope)
    assert.ok(c, title)
    assert.equal(c.title, title)
    assert.deepEqual(rows(c), expected, title)
    assert.equal(await signs(envelope), true, title)
  }
})

test('constructed: Soroban footprint operations have their words', () => {
  const data = new xdr.SorobanTransactionData({
    ext: new xdr.SorobanTransactionDataExt(0),
    resources: new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({ readOnly: [], readWrite: [] }),
      instructions: 0,
      diskReadBytes: 0,
      writeBytes: 0,
    }),
    resourceFee: new xdr.Int64(0),
  })
  for (const [op, title, expected] of [
    [
      Operation.extendFootprintTtl({ extendTo: 500 }),
      'Extend contract data lifetime',
      [['Extend by ledgers', '500']],
    ],
    [Operation.restoreFootprint({}), 'Restore contract data', []],
  ]) {
    const envelope = new TransactionBuilder(new Account(WALLET, '41'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
      timebounds: { minTime: 0, maxTime: 0 },
    })
      .addOperation(op)
      .setSorobanData(data)
      .build()
      .toEnvelope()
      .toXDR('base64')
    const c = card(envelope)
    assert.equal(c.title, title)
    assert.deepEqual(rows(c), expected)
  }
})

test('constructed: a signer, a disabled master key and a merge raise their warnings', async () => {
  const envelope = tx([
    Operation.setOptions({
      signer: { ed25519PublicKey: OTHER, weight: 255 },
      masterWeight: 0,
      lowThreshold: 1,
    }),
    Operation.accountMerge({ destination: OTHER }),
  ])
  const [set, merge] = describeTransaction(envelope).operations
  assert.equal(set.classic.title, 'Change account settings')
  assert.deepEqual(rows(set.classic), [
    ['Master weight', '0'],
    ['Low threshold', '1'],
    ['Signer', OTHER],
    ['Signer weight', '255'],
  ])
  assert.deepEqual(set.classic.controls, [
    { kind: 'signerAdded', key: OTHER },
    { kind: 'masterOff', account: WALLET },
    { kind: 'weightsChanged' },
  ])
  assert.equal(merge.classic.title, 'Close account and send all XLM')
  assert.deepEqual(rows(merge.classic), [['Send all XLM to', OTHER]])
  assert.deepEqual(merge.classic.controls, [{ kind: 'merge' }])
  assert.equal(await signs(envelope), true)
})

test('constructed: removing a signer and an operation on another account are shown', () => {
  const envelope = tx([
    Operation.setOptions({ signer: { ed25519PublicKey: OTHER, weight: 0 } }),
    Operation.payment({ destination: WALLET, asset: Asset.native(), amount: '1', source: OTHER }),
  ])
  const [remove, pay] = describeTransaction(envelope).operations
  assert.deepEqual(rows(remove.classic).at(-1), ['Signer weight', '0 (removes this signer)'])
  assert.deepEqual(remove.classic.controls, [{ kind: 'weightsChanged' }])
  assert.equal(remove.source, undefined)
  assert.equal(pay.source, OTHER)
})

test('constructed: memos and the transaction source are described', () => {
  assert.deepEqual(describeTransaction(tx([Operation.inflation({})], Memo.text('hi there'))).memo, {
    text: 'hi there',
  })
  assert.deepEqual(describeTransaction(tx([Operation.inflation({})], Memo.id('42'))).memo, {
    text: '42',
  })
  const hash = 'ab'.repeat(32)
  assert.deepEqual(describeTransaction(tx([Operation.inflation({})], Memo.hash(hash))).memo, {
    hex: hash,
  })
  const unreadable = describeTransaction(
    tx([Operation.inflation({})], Memo.text(Buffer.from([0x41, 0x0a])))
  ).memo
  assert.deepEqual(unreadable, { text: 'Could not be read' })
  const none = describeTransaction(tx([Operation.inflation({})]))
  assert.equal(none.memo, undefined)
  assert.equal(none.source, WALLET)
})

// constructed: fields this page has no words for
function unrenderable() {
  const allow = xdr.TransactionEnvelope.fromXDR(
    tx([Operation.allowTrust({ trustor: OTHER, assetCode: 'USDC', authorize: 1 })]),
    'base64'
  )
  allow.v1().tx().operations()[0].body().allowTrustOp().authorize(3)
  const flags = xdr.TransactionEnvelope.fromXDR(
    tx([
      Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }),
      Operation.setOptions({ setFlags: 1 }),
    ]),
    'base64'
  )
  flags.v1().tx().operations()[1].body().setOptionsOp().setFlags(16)
  return { allow: allow.toXDR('base64'), flags: flags.toXDR('base64') }
}

test('constructed: an operation that cannot be shown is refused by page and signer alike', async () => {
  const { allow, flags } = unrenderable()
  for (const [envelope, index] of [
    [allow, 0],
    [flags, 1],
  ]) {
    const summary = describeTransaction(envelope)
    assert.equal(summary.operations[index].unrenderable, true)
    assert.equal(summary.operations[index].classic, undefined)
    assert.equal(isShowable(summary), false)
    assert.equal(await signs(envelope), false)
  }
  assert.ok(describeTransaction(flags).operations[0].classic, 'the other operation still renders')
})

test('the background refuses an unshowable transaction before any window', () => {
  const index = readFileSync(new URL('../src/background/index.ts', import.meta.url), 'utf8')
  assert.match(index, /return isShowable\(describeTransaction\(txXdr\)\)/)
})

test('contract function names outside the symbol alphabet make the request undecodable', () => {
  const contract = 'CDV4V6W4MGMEVYYXENX2QXZCID7NT2UGAH2EWEBO3JUHO47Q27J7NTLL'
  for (const name of [
    `claim${String.fromCharCode(0x202e)}ref`,
    `pay${String.fromCharCode(0x200b)}`,
    'a'.repeat(33),
    'with space',
  ]) {
    const envelope = tx([Operation.invokeContractFunction({ contract, function: 'x', args: [] })])
    const parsed = xdr.TransactionEnvelope.fromXDR(envelope, 'base64')
    parsed
      .v1()
      .tx()
      .operations()[0]
      .body()
      .invokeHostFunctionOp()
      .hostFunction()
      .invokeContract()
      .functionName(name)
    assert.throws(() => describeTransaction(parsed.toXDR('base64')), JSON.stringify(name))
  }
  const ok = tx([
    Operation.invokeContractFunction({ contract, function: 'transfer_from', args: [] }),
  ])
  assert.equal(describeTransaction(ok).operations[0].invoke.function, 'transfer_from')
})

// constructed: an asset issued by another account under the code XLM, in any case
test('an issued asset coded XLM never reads as native XLM', () => {
  const fake = new Asset('XLM', OTHER)
  const lower = new Asset('xlm', THIRD)
  const warning = (issuer) => [
    'Warning',
    `This is not native XLM. It is a token issued by ${issuer}.`,
  ]

  const pay = card(tx([Operation.payment({ destination: THIRD, asset: fake, amount: '5' })]))
  assert.deepEqual(rows(pay), [
    ['To', THIRD],
    ['Amount', `5.0000000 XLM issued by ${OTHER}`],
    warning(OTHER),
  ])

  const swap = card(
    tx([
      Operation.pathPaymentStrictSend({
        sendAsset: USDC,
        sendAmount: '1000',
        destination: WALLET,
        destAsset: lower,
        destMin: '9000',
        path: [fake],
      }),
    ])
  )
  assert.deepEqual(rows(swap), [
    ['To', WALLET],
    ['Send exactly', '1000.0000000 USDC'],
    ['USDC issuer', THIRD],
    // the SDK reads the code xlm as XLM, both when building and when decoding
    ['Receive at least', `9000.0000000 XLM issued by ${THIRD}`],
    warning(THIRD),
    ['Via', `XLM issued by ${OTHER}`],
  ])

  const offer = card(
    tx([Operation.manageSellOffer({ selling: USDC, buying: fake, amount: '1', price: '2' })])
  )
  assert.ok(rows(offer).some(([l, v]) => l === 'Buying' && v === `XLM issued by ${OTHER}`))
  assert.ok(
    rows(offer).some(([l, v]) => l === 'Price' && v === `2 XLM issued by ${OTHER} per 1 USDC`)
  )
  assert.ok(rows(offer).some(([l, v]) => l === 'Warning' && v === warning(OTHER)[1]))

  const native = card(
    tx([Operation.payment({ destination: THIRD, asset: Asset.native(), amount: '5' })])
  )
  assert.deepEqual(rows(native), [
    ['To', THIRD],
    ['Amount', '5.0000000 XLM'],
  ])
})
