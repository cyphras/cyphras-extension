import { useEffect, useState, type ReactNode } from 'react'
import { SERVICE_TYPES } from '@constants/services'
import { gateStateOf, type GateState } from '@/lib/version'
import { ReloadScreen } from './ReloadScreen'

const RETRY_MS = [250, 500, 1000, 2000]

// After an update that only replaced the files, pages load the new code while the old background
// keeps running; nothing below mounts, or sends a message, until both are the same version.
export function VersionGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>('waiting')

  useEffect(() => {
    let attempt = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = () => {
      chrome.runtime.sendMessage({ type: SERVICE_TYPES.GET_WALLET_STATUS }, (response: unknown) => {
        const failed = !!chrome.runtime.lastError
        if (stopped) return
        const next = gateStateOf(__APP_VERSION__, response, failed)
        if (next === 'waiting') {
          timer = setTimeout(ask, RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)])
          return
        }
        setState(next)
      })
    }
    ask()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [])

  if (state === 'waiting') return null
  if (state === 'mismatch') return <ReloadScreen />
  return children
}
