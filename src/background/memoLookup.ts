import { loadAccount, memoStatusOf, type MemoStatus } from './signers/memo'

// Kept for the session so a site cannot flood Horizon to turn a seen requirement into unknown.
const SEEN_KEY = 'memoRequiredSeen'
const PARALLEL = 4
const BUDGET_MS = 8000

async function seenRequired(passphrase: string): Promise<{
  all: Record<string, string[]>
  seen: string[]
}> {
  const stored = await chrome.storage.session.get(SEEN_KEY)
  const all = (stored[SEEN_KEY] ?? {}) as Record<string, string[]>
  const seen = all[passphrase]
  return { all, seen: Array.isArray(seen) ? seen : [] }
}

/**
 * Looks up whether each destination requires a memo on `network`, four at a time. Whatever has no
 * answer within the budget is unknown.
 */
export async function lookupMemoStatuses(
  network: { horizonUrl: string; passphrase: string },
  destinations: string[],
  fetchFn: typeof fetch = fetch,
  budgetMs = BUDGET_MS
): Promise<Record<string, MemoStatus>> {
  const { all, seen } = await seenRequired(network.passphrase)
  const statuses: Record<string, MemoStatus> = {}
  for (const d of destinations) statuses[d] = seen.includes(d) ? 'required' : 'unknown'
  const queue = destinations.filter((d) => statuses[d] === 'unknown')

  let expired = false
  const run = async () => {
    for (let d = queue.shift(); d !== undefined && !expired; d = queue.shift()) {
      const status = memoStatusOf(await loadAccount(network.horizonUrl, d, fetchFn), d)
      if (!expired) statuses[d] = status
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs)
  })
  await Promise.race([Promise.all(Array.from({ length: PARALLEL }, run)), budget])
  expired = true
  clearTimeout(timer)

  const result = { ...statuses }
  const found = destinations.filter((d) => result[d] === 'required' && !seen.includes(d))
  if (found.length > 0) {
    await chrome.storage.session.set({
      [SEEN_KEY]: { ...all, [network.passphrase]: [...seen, ...found] },
    })
  }
  return result
}
