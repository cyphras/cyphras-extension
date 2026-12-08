import {
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'

export interface SorobanSimResult {
  results?: Array<{ xdr?: string; auth?: string[] }>
  minResourceFee?: string
  transactionData?: string
  error?: string
}

/**
 * The simulated transaction the wallet then signs as its source only. Every auth entry the
 * simulation returns must be covered by that signature; any other would land unsigned and fail on
 * chain after the fee is paid, so it is refused here instead.
 */
export function assembleTx(baseTx: Transaction, sim: SorobanSimResult): Transaction {
  // Soroban RPC returns auth under results[0].auth, not at the top level
  const auth = (sim.results?.[0]?.auth ?? []).map((a) => {
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64')
    if (
      entry.credentials().switch().value !==
      xdr.SorobanCredentialsType.sorobanCredentialsSourceAccount().value
    ) {
      throw new Error('Needs a signature this wallet does not add')
    }
    return entry
  })

  const baseFee = parseInt(baseTx.fee, 10)
  const resourceFee = parseInt(sim.minResourceFee ?? '0', 10)
  const builder = TransactionBuilder.cloneFrom(baseTx, { fee: String(baseFee + resourceFee) })
  if (sim.transactionData) {
    builder.setSorobanData(new SorobanDataBuilder(sim.transactionData).build())
  }
  builder.clearOperations()
  const op = baseTx.operations[0] as Operation.InvokeHostFunction
  builder.addOperation(Operation.invokeHostFunction({ ...op, auth }))
  return builder.build()
}
