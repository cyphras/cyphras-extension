import { useEffect, useMemo, useState } from 'react'
import { useNetwork } from '@/context/NetworkContext'
import { Asset } from '@stellar/stellar-sdk'
import { PenLine, ChevronDown, ChevronUp, Copy, Check } from 'lucide-react'
import {
  describeTransaction,
  isShowable,
  type InvokeSummary,
  type TxSummary,
} from '@bg/signers/describe'
import {
  memoDestinations,
  memoVerdict,
  parseMemoStatuses,
  type MemoVerdict,
} from '@bg/signers/memo'
import {
  CannotShowCard,
  ClassicCard,
  MemoRows,
  OperationWarnings,
  RowValueView,
  SourceRows,
} from './_classic'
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
  | { state: 'ready'; summary: TxSummary; request: RequestContext; memo: MemoVerdict }
  | { state: 'undecodable' }

const ACTIONS: Record<InvokeSummary['action'], string> = {
  call: 'Call contract',
  createContract: 'Create contract',
  uploadWasm: 'Upload contract code',
}

function stroopsToXlm(stroops: string): string {
  const value = BigInt(stroops)
  return `${value / 10_000_000n}.${(value % 10_000_000n).toString().padStart(7, '0')}`
}

function InvokeCard({
  n,
  invoke,
  source,
  self,
  nativeContract,
}: {
  n: number
  invoke: InvokeSummary
  source: string
  self?: string
  nativeContract: string
}) {
  return (
    <InfoCard label={`Operation ${n}`}>
      <InfoRow label={`Operation ${n}`}>
        <span className="text-sm font-medium text-foreground">{ACTIONS[invoke.action]}</span>
      </InfoRow>
      <SourceRows source={source} self={self} />
      {invoke.contract && (
        <InfoRow label="Contract">
          <AddressValue address={invoke.contract} self={self} />
        </InfoRow>
      )}
      {invoke.function !== undefined && (
        <InfoRow label="Function">
          <NameValue name={invoke.function} />
        </InfoRow>
      )}
      {invoke.auth.map((auth, i) => (
        <div key={i} className="divide-y divide-border">
          <InfoRow label={`Authorization ${i + 1}`}>
            <CredentialWords type={auth.type} />
          </InfoRow>
          <SignerRows auth={auth} self={self} />
          {auth.rootContract && auth.rootContract !== invoke.contract && (
            <InfoRow label="For contract">
              <AddressValue address={auth.rootContract} self={self} />
            </InfoRow>
          )}
          {auth.rootFunction !== undefined && auth.rootFunction !== invoke.function && (
            <InfoRow label="For function">
              <NameValue name={auth.rootFunction} />
            </InfoRow>
          )}
          {auth.root.kind === 'call' && (
            <TokenRows call={auth.root} self={self} nativeContract={nativeContract} />
          )}
          {auth.root.kind === 'create' &&
            JSON.stringify(auth.root) !== JSON.stringify(invoke.create) && (
              <>
                <InfoRow label="Action">
                  <span className="text-sm font-medium text-foreground">Create contract</span>
                </InfoRow>
                <CreateRows call={auth.root} self={self} />
              </>
            )}
          <SubCallRows auth={auth} self={self} nativeContract={nativeContract} />
        </div>
      ))}
      {invoke.auth.length === 0 && (
        <InfoRow label="Authorizations">
          <span className="text-sm font-medium text-foreground">None</span>
        </InfoRow>
      )}
    </InfoCard>
  )
}

export default function SignTransaction() {
  const [origin, setOrigin] = useState('')
  const [requestId, setRequestId] = useState('')
  const [xdr, setXdr] = useState('')
  const [view, setView] = useState<View>({ state: 'loading' })
  const request = view.state === 'ready' ? view.request : null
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
  const [loading, setLoading] = useState(false)
  const [xdrExpanded, setXdrExpanded] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
    const id = params.get('id') ?? ''
    setRequestId(id)
    setOrigin(params.get('origin') ?? '')

    if (!id) {
      setView({ state: 'undecodable' })
      return
    }
    chrome.storage.session?.get(APPROVAL_PAYLOAD_STORAGE_KEY).then((result) => {
      const store = (result?.[APPROVAL_PAYLOAD_STORAGE_KEY] ?? {}) as Record<
        string,
        Record<string, string>
      >
      const payload = store[id]
      const xdrValue = payload?.xdr ?? ''
      if (payload?.origin) setOrigin(payload.origin)
      setXdr(xdrValue)
      const context = requestContextOf(payload)
      try {
        if (!context) throw new Error('The request names no network or account')
        const summary = describeTransaction(xdrValue)
        // The signer refuses on this same verdict over the lookup the worker stored.
        const memo = memoVerdict(
          memoDestinations(xdrValue, context.publicKey),
          parseMemoStatuses(payload.memoStatuses)
        )
        setView({ state: 'ready', summary, request: context, memo })
      } catch {
        setView({ state: 'undecodable' })
      }
    })
  }, [])

  function handleCopy() {
    navigator.clipboard.writeText(xdr)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  function handleSign() {
    setLoading(true)
    chrome.runtime.sendMessage({ type: 'APPROVAL_RESPONSE', id: requestId, approved: true }, () =>
      window.close()
    )
  }

  function handleReject() {
    chrome.runtime.sendMessage({ type: 'APPROVAL_RESPONSE', id: requestId, approved: false }, () =>
      window.close()
    )
  }

  const summary = view.state === 'ready' ? view.summary : null
  const memo = view.state === 'ready' ? view.memo : null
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
        label: 'Sign',
        loadingLabel: 'Signing...',
        onClick: handleSign,
        disabled:
          !summary ||
          !isShowable(summary) ||
          !contextKnown ||
          !livePublicKey ||
          changes.length > 0 ||
          loading ||
          (memo?.required.length ?? 0) > 0,
      }}
      secondary={{ label: 'Reject', onClick: handleReject }}
    >
      <ActionHeader
        icon={<PenLine size={28} className="text-primary" />}
        title="Sign Transaction"
        subtitle="Review this transaction before signing"
      />

      <RequestChangedBoxes
        changes={changes}
        requestNetwork={stellarChain.name}
        activeNetwork={liveChain.name}
      />
      {view.state === 'undecodable' && (
        <WarningBox
          title="This request cannot be read"
          body="Cyphras could not decode this transaction, so it cannot be signed. Reject it and try again from the site."
        />
      )}
      {summary && (
        <OperationWarnings operations={summary.operations} self={self} memo={memo ?? undefined} />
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
        {summary && summary.source !== self && (
          <InfoRow label="Transaction source">
            <AddressValue address={summary.source} self={self} />
          </InfoRow>
        )}
        {summary?.memo && (
          <InfoRow label="Memo">
            <RowValueView value={summary.memo} self={self} />
          </InfoRow>
        )}
        {memo && <MemoRows memo={memo} />}
        {summary && (
          <InfoRow label="Network fee">
            <span className="text-sm font-medium text-foreground">
              {stroopsToXlm(summary.fee)} XLM
            </span>
          </InfoRow>
        )}
        {summary?.feeSource && (
          <InfoRow label="Fee paid by">
            <AddressValue address={summary.feeSource} self={self} />
          </InfoRow>
        )}
        {summary && (
          <InfoRow label="Operations">
            <span className="text-sm font-medium text-foreground">
              {summary.operations.length > 3
                ? `${summary.operations.length}, listed below`
                : summary.operations.length}
            </span>
          </InfoRow>
        )}
      </InfoCard>

      {summary?.operations.map((op, i) => {
        const source = op.source ?? summary.source
        if (op.invoke) {
          return (
            <InvokeCard
              key={i}
              n={i + 1}
              invoke={op.invoke}
              source={source}
              self={self}
              nativeContract={nativeContract}
            />
          )
        }
        if (op.classic) {
          return <ClassicCard key={i} n={i + 1} classic={op.classic} source={source} self={self} />
        }
        return <CannotShowCard key={i} n={i + 1} />
      })}

      {xdr && (
        <div className="rounded-xl bg-card overflow-hidden">
          <button
            onClick={() => setXdrExpanded((p) => !p)}
            className="w-full flex items-center justify-between px-4 py-3 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors cursor-pointer"
          >
            <span>Transaction XDR</span>
            {xdrExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          {xdrExpanded && (
            <div className="border-t border-border px-4 pb-4 pt-3">
              <div className="relative rounded-xl bg-muted p-3">
                <p className="font-mono text-xs text-muted-foreground break-all leading-relaxed pr-7">
                  {xdr}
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

      <TrustNote>Only sign transactions from sites you trust</TrustNote>
    </ApprovalShell>
  )
}
