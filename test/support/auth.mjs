// Constructed Soroban authorization entries and envelopes for tests. These are built here, not taken
// from the network: no mainnet sample with delegates or a W address exists yet.
import { readFileSync } from 'node:fs'
import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'

// Raw ed25519 seed of 32 bytes 0x07; a test key that never held funds.
export const SECRET = 'SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X'
export const WALLET = Keypair.fromSecret(SECRET).publicKey()
export const OTHER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey()
export const THIRD = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11)).publicKey()
export const CONTRACT = 'CDV4V6W4MGMEVYYXENX2QXZCID7NT2UGAH2EWEBO3JUHO47Q27J7NTLL'

export const MUXED = JSON.parse(
  readFileSync(new URL('../fixtures/muxed-contracts.json', import.meta.url), 'utf8')
).vectors

export const scAddress = (strkey) => {
  const muxed = MUXED.find((v) => v.muxed === strkey)
  return muxed
    ? xdr.ScAddress.fromXDR(muxed.scAddressXdr, 'base64')
    : new Address(strkey).toScAddress()
}

export function invocation(contract = CONTRACT, fn = 'transfer', args = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: scAddress(contract), functionName: fn, args })
    ),
    subInvocations: [],
  })
}

function delegateNodes(delegates) {
  return delegates.map(
    (d) =>
      new xdr.SorobanDelegateSignature({
        address: scAddress(d.address),
        signature: xdr.ScVal.scvVoid(),
        nestedDelegates: delegateNodes(d.nested ?? []),
      })
  )
}

// type: 'sourceAccount' | 'address' | 'addressV2' | 'addressWithDelegates'
export function authEntry({
  type,
  root = WALLET,
  delegates = [],
  expiration = 123456,
  nonce = 77n,
  invoke = invocation(),
}) {
  const address = new xdr.SorobanAddressCredentials({
    address: scAddress(root),
    nonce: new xdr.Int64(nonce),
    signatureExpirationLedger: expiration,
    signature: xdr.ScVal.scvVoid(),
  })
  const credentials = {
    sourceAccount: () => xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    address: () => xdr.SorobanCredentials.sorobanCredentialsAddress(address),
    addressV2: () => xdr.SorobanCredentials.sorobanCredentialsAddressV2(address),
    addressWithDelegates: () =>
      xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({
          addressCredentials: address,
          delegates: delegateNodes(delegates),
        })
      ),
  }[type]()
  return new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: invoke })
}

// A testnet contract call from the wallet carrying the given auth entries.
export function invokeEnvelope({ contract = CONTRACT, fn = 'transfer', args = [], auth = [] }) {
  return new TransactionBuilder(new Account(WALLET, '41'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: 0 },
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: scAddress(contract),
            functionName: fn,
            args,
          })
        ),
        auth,
      })
    )
    .build()
    .toEnvelope()
    .toXDR('base64')
}
