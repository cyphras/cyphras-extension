// What the wallet signs must not change when the Stellar SDK underneath it does. The values below
// were produced by the signer on @stellar/stellar-sdk 15.1.0 with a fixed test key; ed25519 is
// deterministic, so any later SDK must give the same bytes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { resolveSources } from './support/sources.mjs'

resolveSources()
const { signMessageSep53, signTransactionXdr } =
  await import('../src/background/signers/stellar.ts')

// Raw ed25519 seed of 32 bytes 0x07; a test key that never held funds.
const SECRET = 'SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X'

const SEP53 = [
  [
    'Hello, World!',
    'HnmC0SAug4QDkf8s7/FCdDUTsYfbOuMq0Rxi8RopUCqZU7Eax23uj+FjWPjfsECf/qLfFfBumZ38zT2c2nE7CQ==',
  ],
  [
    'Stellar Signed Message:\n',
    'EtnrhezZAwrFnpxxcefwHr+o9BG/cI142e9i0al2S8vJ8wanZlbOZGxbl2R6a2Z7GE5uAnLgBLdK06WEbE8NDw==',
  ],
  [
    'Sign in to example.com\nNonce: 42',
    'EgtriQm0Rs7ze87L0U/EFS65rIpa+yXKzTRpu64NkaxGMtbOW60HqwaSCq9CHA3iH3mjwb9HbmzZzFm00SwJCw==',
  ],
  [
    `unicode: ${String.fromCodePoint(0xe9, 0x4e2d, 0x1f600)}`,
    'koNmoxW4KU55eDrWNMgHW+KrZJEVPe146YblyZC8K1gFUu7/7vpQl11rT2Tz1ohA1V93EutvfeBwjQmniivoBQ==',
  ],
  [
    'x'.repeat(512),
    'PENyEGDxqh6rs91gjDCFJcRaaFSdGuFjKbFYeTKPaFfmvHaOuT5u0Q6xohV6vU0XmWRE+OONz+747E+Oza+VAw==',
  ],
]

// A testnet payment of 12.5 XLM from the test key, sequence 1234567891, no time lower bound.
const PAYMENT =
  'AAAAAgAAAADqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLAAAAGQAAAAASZYC0wAAAAEAAAAAAAAAAAAAAABxP7MAAAAAAAAAAAEAAAAAAAAAAQAAAAD9FyQ4WqDHW2T7eM1gL6HZkf3r92sTxY7XAurINen2GAAAAAAAAAAAB3NZQAAAAAAAAAAA'
const SIGNED_PAYMENT =
  'AAAAAgAAAADqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLAAAAGQAAAAASZYC0wAAAAEAAAAAAAAAAAAAAABxP7MAAAAAAAAAAAEAAAAAAAAAAQAAAAD9FyQ4WqDHW2T7eM1gL6HZkf3r92sTxY7XAurINen2GAAAAAAAAAAAB3NZQAAAAAAAAAABFEbSLAAAAEDIrlgK89+WUN8nkvBCj9XJpavw3QKUucCpcV/XgYlPHpjkLxRhS356hKaQreXc9ArKjfttSyxvXW9YzEP3INwD'

// A contract call from the test key before simulation, and a simulation answer whose one auth entry
// is covered by the transaction's own signature.
const INVOKE_BASE =
  'AAAAAgAAAADqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLAAAAGQAAAAASZYC0wAAAAEAAAAAAAAAAAAAAABxP7MAAAAAAAAAAAEAAAAAAAAAGAAAAAAAAAABNj6qOGeEH7rQ9O2Ix3nk/mblaiRw3JjA7JwHPQXHsQMAAAAFaGVsbG8AAAAAAAABAAAADwAAAAV3b3JsZAAAAAAAAAAAAAAAAAAAAA=='
const SOURCE_ACCOUNT_SIM = {
  minResourceFee: '5000',
  transactionData: 'AAAAAAAAAAAAAAAAAAAD6AAAAMgAAAEsAAAAAAAAE4g=',
  results: [
    {
      auth: [
        'AAAAAAAAAAAAAAABNj6qOGeEH7rQ9O2Ix3nk/mblaiRw3JjA7JwHPQXHsQMAAAAFaGVsbG8AAAAAAAABAAAADwAAAAV3b3JsZAAAAAAAAAA=',
      ],
    },
  ],
}
const ASSEMBLED =
  'AAAAAgAAAADqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLAAAJ3QAAAAASZYC0wAAAAEAAAAAAAAAAAAAAABxP7MAAAAAAAAAAAEAAAAAAAAAGAAAAAAAAAABNj6qOGeEH7rQ9O2Ix3nk/mblaiRw3JjA7JwHPQXHsQMAAAAFaGVsbG8AAAAAAAABAAAADwAAAAV3b3JsZAAAAAAAAAEAAAAAAAAAAAAAAAE2Pqo4Z4QfutD07YjHeeT+ZuVqJHDcmMDsnAc9BcexAwAAAAVoZWxsbwAAAAAAAAEAAAAPAAAABXdvcmxkAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAPoAAAAyAAAASwAAAAAAAATiAAAAAA='

test('SEP-53 signatures are unchanged', () => {
  for (const [message, signature] of SEP53) {
    assert.equal(signMessageSep53(message, SECRET), signature, JSON.stringify(message))
  }
})

test('a classic payment signs to the same envelope', () => {
  assert.equal(signTransactionXdr(PAYMENT, Networks.TESTNET, SECRET), SIGNED_PAYMENT)
})

test('a simulated contract call assembles to the same transaction', () => {
  const base = TransactionBuilder.fromXDR(INVOKE_BASE, Networks.TESTNET)
  const builder = TransactionBuilder.cloneFrom(base, {
    fee: String(parseInt(base.fee, 10) + parseInt(SOURCE_ACCOUNT_SIM.minResourceFee, 10)),
  })
  builder.setSorobanData(new SorobanDataBuilder(SOURCE_ACCOUNT_SIM.transactionData).build())
  builder.clearOperations()
  const auth = SOURCE_ACCOUNT_SIM.results[0].auth.map((a) =>
    xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64')
  )
  builder.addOperation(Operation.invokeHostFunction({ ...base.operations[0], auth }))
  assert.equal(builder.build().toEnvelope().toXDR('base64'), ASSEMBLED)
})
