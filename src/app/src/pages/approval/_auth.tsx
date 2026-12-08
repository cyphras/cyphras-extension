import { AlertTriangle } from 'lucide-react'
import type { AuthSummary, CredentialType } from '@bg/signers/describe'
import { AddressChip, InfoRow } from './_shell'

const CREDENTIAL_WORDS: Record<CredentialType, string> = {
  sourceAccount: 'Signed with this transaction',
  address: 'Separate signature',
  addressV2: 'Separate signature (v2)',
  addressWithDelegates: 'Separate signature with delegates',
}

export function CredentialWords({ type }: { type: CredentialType }) {
  return <span className="text-sm font-medium text-foreground">{CREDENTIAL_WORDS[type]}</span>
}

export function AddressValue({ address, self }: { address: string; self?: string }) {
  return (
    <>
      <AddressChip publicKey={address} full={address.startsWith('W')} />
      {address === self && <span className="text-xs text-muted-foreground">(you)</span>}
    </>
  )
}

export function NameValue({ name }: { name: string }) {
  return <span className="text-sm font-mono font-medium text-foreground break-all">{name}</span>
}

// The root signer and every delegate below it, in the order the entry lists them.
export function SignerRows({ auth, self }: { auth: AuthSummary; self?: string }) {
  if (!auth.address) return null
  return (
    <>
      <InfoRow label="Signer">
        <AddressValue address={auth.address} self={self} />
      </InfoRow>
      {auth.delegates.map((d, i) => (
        <InfoRow key={i} label={d.depth === 1 ? 'Delegate' : 'Nested delegate'}>
          <AddressValue address={d.address} self={self} />
        </InfoRow>
      ))}
    </>
  )
}

export function WarningBox({ title, body }: { title: string; body: string }) {
  return (
    <div
      role="alert"
      className="flex gap-2.5 rounded-xl border border-destructive/20 bg-destructive/10 px-3.5 py-3"
    >
      <AlertTriangle size={13} className="text-destructive mt-0.5 shrink-0" aria-hidden="true" />
      <div className="flex flex-col gap-0.5">
        <p className="text-xs font-semibold text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{body}</p>
      </div>
    </div>
  )
}
