import { useEffect, useMemo, useState } from 'react'
import { useNetwork } from '@/context/NetworkContext'
import { KeyRound, ChevronDown, ChevronUp, Copy, Check } from 'lucide-react'
import { Asset } from '@stellar/stellar-sdk'
import {
  decodeAuthEntry,
  describeAuthEntry,
  planAuthEntry,
  type AuthEntryPlan,
  type AuthSummary,
} from '@bg/signers/describe'
import { requestChanges, requestContextOf, type RequestContext } from '@bg/signers/request'
import { APPROVAL_PAYLOAD_STORAGE_KEY } from '@constants/external'
import { useLivePublicKey } from './_request'
import { ApprovalShell, ActionHeader, InfoCard, InfoRow, TrustNote, AddressChip } from './_shell'
import {
  AddressValue,
  CreateRows,
  CredentialWords,
  NameValue,
  RequestChangedBoxes,
  SignerRows,
  SubCallRows,
  TokenRows,
  WarningBox,
} from './_auth'
import { NetworkValue } from '@/components/TxDetailParts'
import { useStellarChain } from '@/hooks/useStellarChain'

type View =
  | { state: 'loading' }
  | { state: 'undecodable' }
  | { state: 'decoded'; summary: AuthSummary; plan: AuthEntryPlan; request: RequestContext }

const NO_PLACE =
  "This authorization does not have exactly one place for this wallet's signature, so it cannot be signed. Reject it and check with the site."

const NOT_SIGNABLE = {
  covered:
    'This authorization is covered by the transaction itself and needs no separate signature. Reject it and check with the site.',
  notOwnAccount: NO_PLACE,
  noSlot: NO_PLACE,
  unsupportedSigner: NO_PLACE,
  foreignSignature: NO_PLACE,
}

export default function SignAuthEntry() {
  const [origin, setOrigin] = useState('')
  const [requestId, setRequestId] = useState('')
  // null until the payload is read
  const [entryXdr, setEntryXdr] = useState<string | null>(null)
  const [request, setRequest] = useState<RequestContext | null>(null)
  const stellarChain = useStellarChain(
    request ? { id: request.networkId, name: request.networkName } : undefined
  )
  const { activeNetwork, loading: networkLoading } = useNetwork()
  const liveChain = useStellarChain()
  const livePublicKey = useLivePublicKey()
  const nativeContract = useMemo(
    () => (request ? Asset.native().contractId(request.networkPassphrase) : ''),
    [request]
  )
  const [showXdr, setShowXdr] = useState(false)
  const [copied, setCopied] = useState(false)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
    const id = params.get('id') ?? ''
    setRequestId(id)
    setOrigin(params.get('origin') ?? '')

    if (!id) {
      setEntryXdr('')
      return
    }
    chrome.storage.session?.get(APPROVAL_PAYLOAD_STORAGE_KEY).then((result) => {
      const store = (result?.[APPROVAL_PAYLOAD_STORAGE_KEY] ?? {}) as Record<
        string,
        Record<string, string>
      >
      const payload = store[id]
      if (payload?.origin) setOrigin(payload.origin)
      setRequest(requestContextOf(payload))
      setEntryXdr(payload?.entryXdr ?? '')
    })
  }, [])

  const view = useMemo<View>(() => {
    if (entryXdr === null) return { state: 'loading' }
    if (!request) return { state: 'undecodable' }
    try {
      const summary = describeAuthEntry(decodeAuthEntry(entryXdr))
      const plan = planAuthEntry(entryXdr, request.publicKey, request.networkPassphrase)
      return { state: 'decoded', summary, plan, request }
    } catch {
      return { state: 'undecodable' }
    }
  }, [entryXdr, request])

  function handleCopy() {
    navigator.clipboard.writeText(entryXdr ?? '')
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  function respond(approved: boolean) {
    setLoading(true)
    chrome.runtime.sendMessage({ type: 'APPROVAL_RESPONSE', id: requestId, approved }, () =>
      window.close()
    )
  }

  const decoded = view.state === 'decoded' ? view : null
  const plan = decoded?.plan ?? null
  const summary = decoded?.summary
  const self = request?.publicKey
  const contextKnown = !networkLoading && livePublicKey !== undefined
  // Locked or no account: disabled as for no wallet, without a change notice.
  const changes =
    request && contextKnown && livePublicKey
      ? requestChanges(request, {
          networkPassphrase: activeNetwork.passphrase,
          publicKey: livePublicKey,
        })
      : []

  return (
    <ApprovalShell
      origin={origin}
      loading={loading}
      primary={{
        label: 'Authorize',
        loadingLabel: 'Authorizing...',
        onClick: () => respond(true),
        disabled:
          !plan?.signable || !contextKnown || !livePublicKey || changes.length > 0 || loading,
      }}
      secondary={{ label: 'Reject', onClick: () => respond(false) }}
    >
      <ActionHeader
        icon={<KeyRound size={28} className="text-primary" />}
        title="Authorize Contract"
        subtitle="This site wants you to authorize a Soroban contract call"
      />

      <RequestChangedBoxes
        changes={changes}
        requestNetwork={stellarChain.name}
        activeNetwork={liveChain.name}
      />
      {view.state === 'undecodable' && (
        <WarningBox
          title="This request cannot be read"
          body="Cyphras could not decode this authorization, so it cannot be signed. Reject it and try again from the site."
        />
      )}
      {plan && !plan.signable && (
        <WarningBox title="Nothing here for this wallet to sign" body={NOT_SIGNABLE[plan.reason]} />
      )}

      <InfoCard>
        {request && (
          <InfoRow label="Signing as">
            <AddressChip publicKey={request.publicKey} />
          </InfoRow>
        )}
        <InfoRow label="Network">
          <span className="text-sm font-medium text-foreground">
            <NetworkValue name={stellarChain.name} icon={stellarChain.icon} />
          </span>
        </InfoRow>
      </InfoCard>

      {summary && (
        <InfoCard>
          <InfoRow label="Authorization">
            <CredentialWords type={summary.type} />
          </InfoRow>
          <SignerRows auth={summary} self={self} />
          {summary.root.kind === 'call' ? (
            <>
              <InfoRow label="Contract">
                <AddressValue address={summary.root.contract} self={self} />
              </InfoRow>
              <InfoRow label="Function">
                <NameValue name={summary.root.function} />
              </InfoRow>
              <TokenRows call={summary.root} self={self} nativeContract={nativeContract} />
            </>
          ) : (
            <>
              <InfoRow label="Action">
                <span className="text-sm font-medium text-foreground">Create contract</span>
              </InfoRow>
              <CreateRows call={summary.root} self={self} />
            </>
          )}
          <SubCallRows auth={summary} self={self} nativeContract={nativeContract} />
          {summary.expiration !== undefined && (
            <InfoRow label="Valid until ledger">
              <span className="text-sm font-medium text-foreground">{summary.expiration}</span>
            </InfoRow>
          )}
          {plan?.signable && summary.type === 'addressWithDelegates' && (
            <InfoRow label="Your signature goes on">
              <span className="text-sm font-medium text-foreground">
                {plan.slot === 0 ? 'Signer' : `Delegate ${plan.slot}`}
              </span>
            </InfoRow>
          )}
        </InfoCard>
      )}

      {entryXdr && (
        <div className="rounded-xl bg-card overflow-hidden">
          <button
            onClick={() => setShowXdr((p) => !p)}
            className="w-full flex items-center justify-between px-4 py-3 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors cursor-pointer"
          >
            <span>Auth Entry XDR</span>
            {showXdr ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          {showXdr && (
            <div className="border-t border-border px-4 pb-4 pt-3">
              <div className="relative rounded-xl bg-muted p-3">
                <p className="font-mono text-xs text-muted-foreground break-all leading-relaxed pr-7">
                  {entryXdr}
                </p>
                <button
                  onClick={handleCopy}
                  className="absolute top-2.5 right-2.5 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  title="Copy XDR"
                >
                  {copied ? (
                    <Check size={13} className="pop-enter text-primary" />
                  ) : (
                    <Copy size={13} />
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <TrustNote>This authorization covers every call listed here, including sub-calls</TrustNote>
    </ApprovalShell>
  )
}
