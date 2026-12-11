import {
  Asset,
  LiquidityPoolAsset,
  LiquidityPoolId,
  Operation,
  StrKey,
  type OperationRecord,
  xdr,
} from '@stellar/stellar-sdk'

export type RowValue = { text: string } | { address: string } | { hex: string }

export interface Row {
  label: string
  value: RowValue
}

// Facts the approval page turns into warnings; it decides "own" by comparing with the wallet key.
export type Control =
  | { kind: 'signerAdded'; key: string }
  | { kind: 'masterOff'; account: string }
  | { kind: 'weightsChanged' }
  | { kind: 'merge' }

export interface ClassicSummary {
  title: string
  rows: Row[]
  controls: Control[]
}

const CANNOT_READ = 'Could not be read'
const NO_LIMIT = '922337203685.4775807'

const ACCOUNT_FLAGS: [number, string][] = [
  [1, 'Holders need approval'],
  [2, 'Approval can be revoked'],
  [4, 'Flags can never change'],
  [8, 'Clawback enabled'],
]

const TRUSTLINE_FLAGS: [number, string][] = [
  [1, 'Authorized'],
  [2, 'Authorized to keep existing offers only'],
  [4, 'Clawback enabled'],
]

const AUTHORIZE = ['Not authorized', 'Authorized', 'Authorized to keep existing offers only']

// Thrown for a field this page cannot show exactly; the operation is then "cannot be shown".
class Unrenderable extends Error {}

function printable(raw: Buffer | string): string {
  const bytes = Buffer.from(raw)
  return bytes.every((b) => b >= 0x20 && b <= 0x7e) ? bytes.toString('latin1') : CANNOT_READ
}

function flagWords(bits: number, table: [number, string][]): string {
  const known = table.reduce((all, [bit]) => all | bit, 0)
  if (bits & ~known) throw new Unrenderable('Unknown flag')
  return table
    .filter(([bit]) => bits & bit)
    .map(([, words]) => words)
    .join(', ')
}

function signerKey(signer: Record<string, unknown>): string {
  const bytes = (v: unknown) =>
    typeof v === 'string' ? Buffer.from(v, 'hex') : Buffer.from(v as Buffer)
  if (typeof signer.ed25519PublicKey === 'string') return signer.ed25519PublicKey
  if (signer.preAuthTx !== undefined) return StrKey.encodePreAuthTx(bytes(signer.preAuthTx))
  if (signer.sha256Hash !== undefined) return StrKey.encodeSha256Hash(bytes(signer.sha256Hash))
  if (typeof signer.ed25519SignedPayload === 'string') return signer.ed25519SignedPayload
  throw new Unrenderable('Unknown signer key')
}

const isIssuedXlm = (asset: Asset) => !asset.isNative() && asset.getCode().toUpperCase() === 'XLM'

// An issued asset coded XLM carries its issuer in its name, so it never reads as native XLM.
function codeOf(asset: Asset): string {
  if (asset.isNative()) return 'XLM'
  return isIssuedXlm(asset) ? `${asset.getCode()} issued by ${asset.getIssuer()}` : asset.getCode()
}

// Rows for one card: the issuer of each credit asset follows the first row that names it.
class Rows {
  rows: Row[] = []
  private issuers = new Set<string>()

  text(label: string, text: string) {
    this.rows.push({ label, value: { text } })
  }

  address(label: string, address: string) {
    this.rows.push({ label, value: { address } })
  }

  hex(label: string, hex: string) {
    this.rows.push({ label, value: { hex } })
  }

  asset(label: string, asset: Asset, amount?: string) {
    const code = codeOf(asset)
    this.text(label, amount === undefined ? code : `${amount} ${code}`)
    if (asset.isNative()) return
    const issuer = asset.getIssuer() as string
    const key = `${asset.getCode()}:${issuer}`
    if (this.issuers.has(key)) return
    this.issuers.add(key)
    if (isIssuedXlm(asset)) {
      this.text('Warning', `This is not native XLM. It is a token issued by ${issuer}.`)
    } else {
      this.address(`${code} issuer`, issuer)
    }
  }
}

function price(value: string, counter: Asset, base: Asset): string {
  return `${value} ${codeOf(counter)} per 1 ${codeOf(base)}`
}

function offer(
  r: Rows,
  kind: 'sell' | 'buy',
  op: { selling: Asset; buying: Asset; price: string; offerId: string },
  amount: string
): string {
  const cancel = op.offerId !== '0' && amount === '0.0000000'
  const [first, second] =
    kind === 'sell' ? (['selling', 'buying'] as const) : (['buying', 'selling'] as const)
  r.asset(first === 'selling' ? 'Selling' : 'Buying', op[first], cancel ? undefined : amount)
  r.asset(second === 'selling' ? 'Selling' : 'Buying', op[second])
  if (!cancel) {
    r.text(
      'Price',
      kind === 'sell'
        ? price(op.price, op.buying, op.selling)
        : price(op.price, op.selling, op.buying)
    )
  }
  if (op.offerId !== '0') r.text('Offer id', op.offerId)
  const word = kind === 'sell' ? 'sell offer' : 'buy offer'
  if (cancel) return `Cancel ${word}`
  return op.offerId !== '0' ? `Update ${word}` : kind === 'sell' ? 'Sell offer' : 'Buy offer'
}

function build(raw: xdr.Operation, op: OperationRecord, source: string): ClassicSummary | null {
  const r = new Rows()
  const controls: Control[] = []
  let title: string
  switch (op.type) {
    case 'payment':
      title = 'Payment'
      r.address('To', op.destination)
      r.asset('Amount', op.asset, op.amount)
      break
    case 'pathPaymentStrictSend':
    case 'pathPaymentStrictReceive': {
      title = 'Payment with conversion'
      r.address('To', op.destination)
      if (op.type === 'pathPaymentStrictSend') {
        r.asset('Send exactly', op.sendAsset, op.sendAmount)
        r.asset('Receive at least', op.destAsset, op.destMin)
      } else {
        r.asset('Send at most', op.sendAsset, op.sendMax)
        r.asset('Receive exactly', op.destAsset, op.destAmount)
      }
      if (op.path.length > 0) r.text('Via', op.path.map(codeOf).join(', '))
      break
    }
    case 'createAccount':
      title = 'Create account'
      r.address('New account', op.destination)
      r.text('Starting balance', `${op.startingBalance} XLM`)
      break
    case 'manageSellOffer':
      title = offer(r, 'sell', op, op.amount)
      break
    case 'manageBuyOffer':
      title = offer(r, 'buy', op, op.buyAmount)
      break
    case 'createPassiveSellOffer':
      title = 'Passive sell offer'
      r.asset('Selling', op.selling, op.amount)
      r.asset('Buying', op.buying)
      r.text('Price', price(op.price, op.buying, op.selling))
      break
    case 'setOptions': {
      title = 'Change account settings'
      const attrs = raw.body().setOptionsOp()
      if (op.inflationDest) r.address('Inflation destination', op.inflationDest)
      if (op.setFlags !== undefined) r.text('Set flags', flagWords(op.setFlags, ACCOUNT_FLAGS))
      if (op.clearFlags !== undefined) {
        r.text('Clear flags', flagWords(op.clearFlags, ACCOUNT_FLAGS))
      }
      if (op.masterWeight !== undefined) r.text('Master weight', String(op.masterWeight))
      if (op.lowThreshold !== undefined) r.text('Low threshold', String(op.lowThreshold))
      if (op.medThreshold !== undefined) r.text('Medium threshold', String(op.medThreshold))
      if (op.highThreshold !== undefined) r.text('High threshold', String(op.highThreshold))
      const domain = attrs.homeDomain()
      if (domain != null) r.text('Home domain', printable(domain))
      if (op.signer) {
        const key = signerKey(op.signer as unknown as Record<string, unknown>)
        const weight = Number(op.signer.weight ?? 0)
        r.address('Signer', key)
        r.text('Signer weight', weight === 0 ? '0 (removes this signer)' : String(weight))
        if (weight > 0) controls.push({ kind: 'signerAdded', key })
      }
      if (op.masterWeight === 0) controls.push({ kind: 'masterOff', account: source })
      if (
        (op.masterWeight !== undefined && op.masterWeight > 0) ||
        op.lowThreshold !== undefined ||
        op.medThreshold !== undefined ||
        op.highThreshold !== undefined ||
        (op.signer && Number(op.signer.weight ?? 0) === 0)
      ) {
        controls.push({ kind: 'weightsChanged' })
      }
      break
    }
    case 'changeTrust': {
      const remove = op.limit === '0.0000000'
      title = remove ? 'Remove trustline' : 'Add or change trustline'
      let code: string
      if (op.line instanceof LiquidityPoolAsset) {
        const { assetA, assetB, fee } = op.line.getLiquidityPoolParameters()
        code = 'pool shares'
        r.text('Pool', `${codeOf(assetA)} / ${codeOf(assetB)} pool shares`)
        for (const a of [assetA, assetB]) {
          if (!a.isNative()) r.address(`${a.getCode()} issuer`, a.getIssuer() as string)
        }
        r.text('Pool fee', `${fee} basis points`)
      } else {
        code = codeOf(op.line as Asset)
        r.asset('Asset', op.line as Asset)
      }
      if (!remove) r.text('Limit', op.limit === NO_LIMIT ? 'No limit' : `${op.limit} ${code}`)
      break
    }
    case 'allowTrust': {
      title = 'Change trustline authorization'
      const authorize = Number(op.authorize)
      if (!(authorize in AUTHORIZE)) throw new Unrenderable('Unknown authorization')
      r.address('Trustor', op.trustor)
      r.text('Asset', op.assetCode)
      r.text('Authorization', AUTHORIZE[authorize])
      break
    }
    case 'setTrustLineFlags': {
      title = 'Change trustline authorization'
      const attrs = raw.body().setTrustLineFlagsOp()
      r.address('Trustor', op.trustor)
      r.asset('Asset', op.asset)
      const set = flagWords(attrs.setFlags(), TRUSTLINE_FLAGS)
      const clear = flagWords(attrs.clearFlags(), TRUSTLINE_FLAGS)
      if (set) r.text('Set flags', set)
      if (clear) r.text('Clear flags', clear)
      break
    }
    case 'accountMerge':
      title = 'Close account and send all XLM'
      r.address('Send all XLM to', op.destination)
      controls.push({ kind: 'merge' })
      break
    case 'manageData': {
      const attrs = raw.body().manageDataOp()
      const value = attrs.dataValue()
      title = value ? 'Set data entry' : 'Remove data entry'
      r.text('Name', printable(attrs.dataName()))
      if (value) r.text('Value size', `${value.length} bytes`)
      break
    }
    case 'bumpSequence':
      title = 'Change sequence number'
      r.text('Bump to', op.bumpTo)
      break
    case 'createClaimableBalance': {
      title = 'Create claimable balance'
      r.asset('Amount', op.asset, op.amount)
      op.claimants.forEach((c, i) => r.address(`Claimant ${i + 1}`, c.destination))
      const any = op.claimants.every(
        (c) =>
          c.predicate.switch().value === xdr.ClaimPredicateType.claimPredicateUnconditional().value
      )
      r.text('Can be claimed', any ? 'Any time' : 'With conditions, see the XDR below')
      break
    }
    case 'claimClaimableBalance':
      title = 'Claim claimable balance'
      r.hex('Balance id', op.balanceId)
      break
    case 'beginSponsoringFutureReserves':
      title = 'Start paying reserves for another account'
      r.address('Sponsored account', op.sponsoredId)
      break
    case 'endSponsoringFutureReserves':
      title = 'Stop paying reserves for another account'
      break
    case 'revokeAccountSponsorship':
      title = 'Revoke sponsorship'
      r.text('Sponsorship of', 'Account')
      r.address('Account', op.account)
      break
    case 'revokeTrustlineSponsorship':
      title = 'Revoke sponsorship'
      r.text('Sponsorship of', 'Trustline')
      r.address('Account', op.account)
      if (op.asset instanceof LiquidityPoolId) r.hex('Pool id', op.asset.getLiquidityPoolId())
      else r.asset('Asset', op.asset as Asset)
      break
    case 'revokeOfferSponsorship':
      title = 'Revoke sponsorship'
      r.text('Sponsorship of', 'Offer')
      r.address('Account', op.seller)
      r.text('Offer id', op.offerId)
      break
    case 'revokeDataSponsorship':
      title = 'Revoke sponsorship'
      r.text('Sponsorship of', 'Data entry')
      r.address('Account', op.account)
      r.text('Name', printable(raw.body().revokeSponsorshipOp().ledgerKey().data().dataName()))
      break
    case 'revokeClaimableBalanceSponsorship':
      title = 'Revoke sponsorship'
      r.text('Sponsorship of', 'Claimable balance')
      r.hex('Balance id', op.balanceId)
      break
    case 'revokeLiquidityPoolSponsorship':
      title = 'Revoke sponsorship'
      r.text('Sponsorship of', 'Liquidity pool')
      r.hex('Pool id', op.liquidityPoolId)
      break
    case 'revokeSignerSponsorship':
      title = 'Revoke sponsorship'
      r.text('Sponsorship of', 'Signer')
      r.address('Account', op.account)
      r.address('Signer', signerKey(op.signer as unknown as Record<string, unknown>))
      break
    case 'clawback':
      title = 'Clawback'
      r.address('From', op.from)
      r.asset('Amount', op.asset, op.amount)
      break
    case 'clawbackClaimableBalance':
      title = 'Clawback claimable balance'
      r.hex('Balance id', op.balanceId)
      break
    case 'liquidityPoolDeposit':
      title = 'Add to liquidity pool'
      r.hex('Pool id', op.liquidityPoolId)
      r.text('Most of first asset', op.maxAmountA)
      r.text('Most of second asset', op.maxAmountB)
      r.text('Minimum price', op.minPrice)
      r.text('Maximum price', op.maxPrice)
      break
    case 'liquidityPoolWithdraw':
      title = 'Withdraw from liquidity pool'
      r.hex('Pool id', op.liquidityPoolId)
      r.text('Pool shares', `${op.amount} pool shares`)
      r.text('Least of first asset', op.minAmountA)
      r.text('Least of second asset', op.minAmountB)
      break
    case 'inflation':
      title = 'Inflation (no longer used)'
      break
    case 'extendFootprintTtl':
      title = 'Extend contract data lifetime'
      r.text('Extend by ledgers', String(op.extendTo))
      break
    case 'restoreFootprint':
      title = 'Restore contract data'
      break
    default:
      return null
  }
  return { title, rows: r.rows, controls }
}

/**
 * The card of one classic operation, or null when any part of it cannot be shown exactly (an
 * operation type or field value this page has no words for). `source` is the operation's
 * effective source account.
 */
export function describeClassic(raw: xdr.Operation, source: string): ClassicSummary | null {
  try {
    return build(raw, Operation.fromXDRObject(raw), source)
  } catch (e) {
    if (e instanceof Unrenderable) return null
    throw e
  }
}
