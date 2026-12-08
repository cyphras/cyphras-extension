import type { ClassicSummary, RowValue } from '@bg/signers/classic'
import type { OperationSummary } from '@bg/signers/describe'
import { InfoCard, InfoRow } from './_shell'
import { AddressValue, HexValue, WarningBox } from './_auth'

const TEXT = 'text-sm font-medium text-foreground'

// "operation 2", "operations 2 and 5", "operations 2, 4 and 5"
function operationNumbers(numbers: number[]): string {
  if (numbers.length === 1) return `operation ${numbers[0]}`
  return `operations ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`
}

/** One row value of a classic card: the wallet's key short, any other address in full. */
export function RowValueView({ value, self }: { value: RowValue; self?: string }) {
  if ('address' in value) return <AddressValue address={value.address} self={self} />
  if ('hex' in value) return <HexValue hex={value.hex} />
  return <span className={`${TEXT} break-all text-right`}>{value.text}</span>
}

/** Source account and its note, when an operation acts on an account that is not the wallet. */
export function SourceRows({ source, self }: { source: string; self?: string }) {
  if (source === self) return null
  return (
    <>
      <InfoRow label="Source account">
        <AddressValue address={source} self={self} />
      </InfoRow>
      <InfoRow label="Note">
        <span className={TEXT}>This operation acts on another account</span>
      </InfoRow>
    </>
  )
}

export function ClassicCard({
  n,
  classic,
  source,
  self,
}: {
  n: number
  classic: ClassicSummary
  source: string
  self?: string
}) {
  return (
    <InfoCard label={`Operation ${n}`}>
      <InfoRow label={`Operation ${n}`}>
        <span className={TEXT}>{classic.title}</span>
      </InfoRow>
      <SourceRows source={source} self={self} />
      {classic.rows.map((row, i) => (
        <InfoRow key={i} label={row.label}>
          <RowValueView value={row.value} self={self} />
        </InfoRow>
      ))}
    </InfoCard>
  )
}

export function CannotShowCard({ n }: { n: number }) {
  return (
    <InfoCard label={`Operation ${n}`}>
      <InfoRow label={`Operation ${n}`}>
        <span className={TEXT}>Cannot be shown</span>
      </InfoRow>
    </InfoCard>
  )
}

const CONTROL_BOXES: { kind: string; title: string; body: string }[] = [
  {
    kind: 'signerAdded',
    title: 'This adds a signer',
    body: 'Another key will be able to sign for the account, with the weight shown. Only approve if you control that key.',
  },
  {
    kind: 'ownKeyOff',
    title: 'Your key stops signing',
    body: "Master weight is set to 0, so this wallet's key can no longer sign for the account.",
  },
  {
    kind: 'otherKeyOff',
    title: 'A key stops signing',
    body: "Master weight is set to 0, so that account's own key can no longer sign for it.",
  },
  {
    kind: 'weightsChanged',
    title: 'This changes who can sign',
    body: 'The signing weights or thresholds of the account change. Only approve if you meant to change them.',
  },
  {
    kind: 'merge',
    title: 'This closes the account',
    body: 'All XLM in the account goes to the address shown and the account is removed.',
  },
]

/** The cannot-be-shown notice, then one notice per control warning kind, each naming its operations. */
export function OperationWarnings({
  operations,
  self,
}: {
  operations: OperationSummary[]
  self?: string
}) {
  const unshown = operations.flatMap((op, i) => (op.unrenderable ? [i + 1] : []))
  const byKind = new Map<string, number[]>()
  operations.forEach((op, i) => {
    for (const control of op.classic?.controls ?? []) {
      if (control.kind === 'signerAdded' && control.key === self) continue
      const kind =
        control.kind === 'masterOff'
          ? control.account === self
            ? 'ownKeyOff'
            : 'otherKeyOff'
          : control.kind
      const numbers = byKind.get(kind) ?? []
      if (!numbers.includes(i + 1)) numbers.push(i + 1)
      byKind.set(kind, numbers)
    }
  })
  return (
    <>
      {unshown.length > 0 && (
        <WarningBox
          title="This request cannot be shown"
          body={`Cyphras cannot show ${operationNumbers(unshown)} of this transaction, so it cannot be signed. Reject it and try again from the site.`}
        />
      )}
      {CONTROL_BOXES.filter(({ kind }) => byKind.has(kind)).map(({ kind, title, body }) => {
        const numbers = byKind.get(kind) as number[]
        const see = operationNumbers(numbers)
        return <WarningBox key={kind} title={title} body={`${body} See ${see}.`} />
      })}
    </>
  )
}
