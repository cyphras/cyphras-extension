import { useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ActionHeader } from '@/pages/approval/_shell'

// Rendered in place of every page, so it needs no provider and sends no message to the background.
export function ReloadScreen({ crash = false }: { crash?: boolean }) {
  const [reloading, setReloading] = useState(false)

  function reloadExtension() {
    setReloading(true)
    chrome.runtime.reload()
  }

  return (
    <div className="flex flex-col h-screen bg-background">
      <div className="flex-1 overflow-y-auto flex items-center justify-center px-5 py-5">
        <div className="w-full max-w-[360px]">
          {crash ? (
            <ActionHeader
              icon={<AlertTriangle size={28} className="text-destructive" />}
              title="Something went wrong"
              subtitle="Cyphras could not show this page, so try again or reload the extension."
              variant="destructive"
            />
          ) : (
            <ActionHeader
              icon={<RefreshCw size={28} className="text-primary" />}
              title="Update not finished"
              subtitle="Reload the extension to finish the update, then unlock your wallet again."
            />
          )}
        </div>
      </div>
      <div className="shrink-0 border-t border-border px-5 py-4">
        <div className="mx-auto flex w-full max-w-[360px] gap-3">
          {crash && (
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => window.location.reload()}
              disabled={reloading}
            >
              Try again
            </Button>
          )}
          <Button className="flex-1" onClick={reloadExtension} disabled={reloading}>
            {reloading ? 'Reloading...' : 'Reload extension'}
          </Button>
        </div>
      </div>
    </div>
  )
}
