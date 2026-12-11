// Page and signer both decide from memoVerdict, so Sign is never on for what the signer refuses.
import { FeeBumpTransaction, Networks, TransactionBuilder } from '@stellar/stellar-sdk'

export type MemoStatus = 'required' | 'not-required' | 'unknown'

/** One Horizon account read: the HTTP status (0 when nothing came back) and the parsed body. */
export interface AccountResponse {
  status: number
  body?: unknown
}

export interface MemoVerdict {
  required: string[]
  unknown: string[]
}

const ACCOUNT_REQUIRES_MEMO = 'MQ=='
const HORIZON_NOT_FOUND = 'https://stellar.org/horizon-errors/not_found'
const ACCOUNT_RE = /^G[A-Z2-7]{55}$/
const STATUSES: readonly string[] = ['required', 'not-required', 'unknown']
const TIMEOUT_MS = 4000
const RETRY_MS = 500
const MAX_RETRY_AFTER_MS = 2000

/**
 * The accounts a transaction without a memo pays or merges into, in operation order and each once.
 * Empty when the transaction has a memo of any type. M destinations carry their own memo id and the
 * wallet's own account needs none, so neither is listed.
 */
export function memoDestinations(txXdr: string, self: string): string[] {
  // The passphrase only feeds the hash, which this does not read.
  const parsed = TransactionBuilder.fromXDR(txXdr, Networks.PUBLIC)
  const tx = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed
  if (tx.memo.type !== 'none') return []
  const destinations: string[] = []
  for (const op of tx.operations) {
    switch (op.type) {
      case 'payment':
      case 'pathPaymentStrictSend':
      case 'pathPaymentStrictReceive':
      case 'accountMerge': {
        const { destination } = op
        if (destination.startsWith('M') || destination === self) continue
        if (!destinations.includes(destination)) destinations.push(destination)
      }
    }
  }
  return destinations
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Whether `account` asks for a memo, from its Horizon record. An account Horizon reports as not
 * found asks for none; a 404 in any other form is unknown.
 */
export function memoStatusOf(res: AccountResponse, account: string): MemoStatus {
  if (res.status === 404) {
    const horizonNotFound =
      isRecord(res.body) && res.body.type === HORIZON_NOT_FOUND && res.body.status === 404
    return horizonNotFound ? 'not-required' : 'unknown'
  }
  if (res.status !== 200 || !isRecord(res.body) || res.body.account_id !== account) return 'unknown'
  const data = res.body.data
  return isRecord(data) && data['config.memo_required'] === ACCOUNT_REQUIRES_MEMO
    ? 'required'
    : 'not-required'
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function getAccount(
  url: string,
  fetchFn: typeof fetch
): Promise<AccountResponse & { retryAfter: string | null }> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    const retryAfter = res.headers.get('Retry-After')
    try {
      return { status: res.status, body: await res.json(), retryAfter }
    } catch {
      return { status: res.status, retryAfter }
    }
  } catch {
    return { status: 0, retryAfter: null }
  }
}

/** `<base>/accounts/<account>`, keeping the base path and query; null when the base is no URL. */
export function accountUrl(horizonUrl: string, account: string): string | null {
  try {
    const url = new URL(horizonUrl)
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/accounts/${account}`
    return url.href
  } catch {
    return null
  }
}

/**
 * One GET of `<horizonUrl>/accounts/<account>`, asked once more after a network error, a timeout,
 * a 5xx or a 429. Never throws: a request that got no answer has status 0.
 */
export async function loadAccount(
  horizonUrl: string,
  account: string,
  fetchFn: typeof fetch = fetch
): Promise<AccountResponse> {
  const url = accountUrl(horizonUrl, account)
  if (url === null) return { status: 0 }
  const first = await getAccount(url, fetchFn)
  if (first.status !== 0 && first.status !== 429 && first.status < 500) {
    return { status: first.status, body: first.body }
  }
  const asked = Number(first.retryAfter) * 1000
  await wait(
    first.retryAfter !== null && asked >= 0 && asked <= MAX_RETRY_AFTER_MS ? asked : RETRY_MS
  )
  const second = await getAccount(url, fetchFn)
  return { status: second.status, body: second.body }
}

/** Destinations that block signing and those not checked; a missing status counts as unknown. */
export function memoVerdict(
  destinations: string[],
  statuses: Record<string, MemoStatus>
): MemoVerdict {
  const statusOf = (d: string) => (Object.hasOwn(statuses, d) ? statuses[d] : 'unknown')
  return {
    required: destinations.filter((d) => statusOf(d) === 'required'),
    unknown: destinations.filter((d) => statusOf(d) === 'unknown'),
  }
}

/** The lookup result stored in an approval payload; anything malformed counts as no result. */
export function parseMemoStatuses(json: string | undefined): Record<string, MemoStatus> {
  if (json === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(json)
    if (!isRecord(parsed)) return {}
    const entries = Object.entries(parsed)
    const valid = entries.every(
      ([account, status]) =>
        ACCOUNT_RE.test(account) && typeof status === 'string' && STATUSES.includes(status)
    )
    return valid ? (Object.fromEntries(entries) as Record<string, MemoStatus>) : {}
  } catch {
    return {}
  }
}
