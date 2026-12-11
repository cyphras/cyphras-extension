import type { ComponentType } from 'react'
import { FileSearch, Layers, ListChecks, RefreshCw, StickyNote } from 'lucide-react'
import { BottomSheet } from '@/components/BottomSheet'
import { Button } from '@/components/ui/button'

const ITEMS: {
  icon: ComponentType<{ size?: number; className?: string }>
  title: string
  body: string
}[] = [
  {
    icon: ListChecks,
    title: 'Clearer approvals',
    body: 'The approval screen now shows every operation and authorization before you sign.',
  },
  {
    icon: Layers,
    title: 'Protocol 30 support',
    body: 'Sign transactions and authorizations in the newer Stellar formats.',
  },
  {
    icon: FileSearch,
    title: 'Full contract addresses',
    body: 'Addresses that start with W are shown in full when you sign.',
  },
  {
    icon: StickyNote,
    title: 'Memo check',
    body: 'Cyphras stops a payment when the receiving account asks for a memo and none is added.',
  },
  {
    icon: RefreshCw,
    title: 'Smoother updates',
    body: 'If an update is only half applied, Cyphras asks you to reload instead of showing an empty window.',
  },
]

export function WhatsNewSheet({
  open,
  version,
  onClose,
  onShowAddress,
}: {
  open: boolean
  version: string
  onClose: () => void
  onShowAddress: () => void
}) {
  return (
    <BottomSheet open={open} title={`What's new in ${version}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col gap-2">
          {ITEMS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-3 rounded-xl bg-card px-4 py-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Icon size={16} />
              </span>
              <span>
                <span className="block text-sm font-semibold text-foreground">{title}</span>
                <span className="block text-xs leading-relaxed text-muted-foreground">{body}</span>
              </span>
            </li>
          ))}
        </ul>
        {/* pinned to the bottom of the sheet, so closing never needs a scroll first */}
        <div className="sticky bottom-0 grid grid-cols-2 gap-2 bg-background pt-1">
          <Button variant="outline" className="w-full" onClick={onShowAddress}>
            My addresses
          </Button>
          <Button className="w-full" onClick={onClose}>
            Got it
          </Button>
        </div>
      </div>
    </BottomSheet>
  )
}
