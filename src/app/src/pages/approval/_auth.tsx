import { AlertTriangle } from 'lucide-react'
import type { AuthSummary, CallNode, CredentialType } from '@bg/signers/describe'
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

// Only the wallet's own key is shortened: a shortened address of anyone else could be a look-alike.
export function AddressValue({ address, self }: { address: string; self?: string }) {
  return (
    <>
      <AddressChip publicKey={address} full={address !== self} />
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

const TEXT = 'text-sm font-medium text-foreground'

// 7 decimals for the native XLM contract only; any other token in base units, no decimals guessed.
function Amount({ amount, xlm }: { amount: string; xlm: boolean }) {
  if (!xlm) {
    return (
      <span className={TEXT}>
        {amount} <span className="text-xs text-muted-foreground">base units</span>
      </span>
    )
  }
  const value = BigInt(amount)
  const abs = value < 0n ? -value : value
  const sign = value < 0n ? '-' : ''
  return (
    <span className={TEXT}>
      {`${sign}${abs / 10_000_000n}.${(abs % 10_000_000n).toString().padStart(7, '0')} XLM`}
    </span>
  )
}

/** A hash or id shortened to 4...4, with the full hex in its title and label. */
export function HexValue({ hex }: { hex: string }) {
  return (
    <span title={hex} aria-label={hex} className="text-sm font-mono font-medium text-foreground">
      {`${hex.slice(0, 4)}...${hex.slice(-4)}`}
    </span>
  )
}

function CodeValue({ call }: { call: Extract<CallNode, { kind: 'create' }> }) {
  if ('wasmHash' in call.code) return <HexValue hex={call.code.wasmHash} />
  return <span className={TEXT}>Stellar asset contract</span>
}

/** Deployer and code rows of a create contract call. */
export function CreateRows({
  call,
  self,
}: {
  call: Extract<CallNode, { kind: 'create' }>
  self?: string
}) {
  return (
    <>
      {call.deployer && (
        <InfoRow label="Deployer">
          <AddressValue address={call.deployer} self={self} />
        </InfoRow>
      )}
      <InfoRow label="Contract code">
        <CodeValue call={call} />
      </InfoRow>
    </>
  )
}

/** The argument rows of a recognised token call, or one row saying its arguments do not fit. */
export function TokenRows({
  call,
  self,
  nativeContract,
}: {
  call: Extract<CallNode, { kind: 'call' }>
  self?: string
  nativeContract: string
}) {
  if (call.unreadable) {
    return (
      <InfoRow label="Details">
        <span className={TEXT}>Could not be read</span>
      </InfoRow>
    )
  }
  const token = call.token
  if (!token) return null
  const xlm = call.contract === nativeContract
  return (
    <>
      <InfoRow label="From">
        <AddressValue address={token.from} self={self} />
      </InfoRow>
      {token.name === 'transfer' && (
        <InfoRow label="To">
          <AddressValue address={token.to} self={self} />
        </InfoRow>
      )}
      {token.name === 'approve' && (
        <InfoRow label="Spender">
          <AddressValue address={token.spender} self={self} />
        </InfoRow>
      )}
      <InfoRow label="Amount">
        <Amount amount={token.amount} xlm={xlm} />
      </InfoRow>
      {token.name === 'approve' && (
        <InfoRow label="Allowance until ledger">
          <span className={TEXT}>{token.liveUntil}</span>
        </InfoRow>
      )}
    </>
  )
}

/** Every sub-call of an entry, numbered by its path, then a count of any not listed. */
export function SubCallRows({
  auth,
  self,
  nativeContract,
}: {
  auth: AuthSummary
  self?: string
  nativeContract: string
}) {
  return (
    <>
      {auth.subCalls.map(({ path, call }) => {
        const label = `Sub-call ${path.join('.')}`
        return (
          <div key={label} role="group" aria-label={label} className="divide-y divide-border">
            {call.kind === 'call' ? (
              <>
                <InfoRow label={label}>
                  <AddressValue address={call.contract} self={self} />
                </InfoRow>
                <InfoRow label="Function">
                  <NameValue name={call.function} />
                </InfoRow>
                <TokenRows call={call} self={self} nativeContract={nativeContract} />
              </>
            ) : (
              <>
                <InfoRow label={label}>
                  <span className={TEXT}>Create contract</span>
                </InfoRow>
                <CreateRows call={call} self={self} />
              </>
            )}
          </div>
        )
      })}
      {auth.moreCalls > 0 && (
        <InfoRow label="More calls">
          <span className={TEXT}>
            {auth.moreCalls === 1
              ? '1 more call is not listed. See the XDR below.'
              : `${auth.moreCalls} more calls are not listed. See the XDR below.`}
          </span>
        </InfoRow>
      )}
    </>
  )
}

/** The notices for a wallet that is no longer on the request's network or account. */
export function RequestChangedBoxes({
  changes,
  requestNetwork,
  activeNetwork,
}: {
  changes: ('network' | 'account')[]
  requestNetwork: string
  activeNetwork: string
}) {
  return (
    <>
      {changes.includes('network') && (
        <WarningBox
          title="The network changed"
          body={`This request is for ${requestNetwork}, but Cyphras is now on ${activeNetwork}. It cannot be signed. Reject it and send the request again from the site.`}
        />
      )}
      {changes.includes('account') && (
        <WarningBox
          title="The account changed"
          body="This request was made for a different account than the one now active in Cyphras. It cannot be signed. Reject it and send the request again from the site."
        />
      )}
    </>
  )
}
