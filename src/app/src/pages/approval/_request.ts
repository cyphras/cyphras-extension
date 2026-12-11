import { useEffect, useState } from 'react'
import { SERVICE_TYPES } from '@constants/services'

// The wallet's unlocked account as it is now; undefined until known, null while locked. It is read
// again whenever session storage changes, which is where an account switch or a lock lands.
export function useLivePublicKey(): string | null | undefined {
  const [publicKey, setPublicKey] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    const read = () =>
      chrome.runtime.sendMessage({ type: SERVICE_TYPES.GET_WALLET_STATUS }, (response) => {
        if (chrome.runtime.lastError || !response) return
        setPublicKey((response.publicKey as string | undefined) ?? null)
      })
    read()
    const onChanged = (_: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session') read()
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])
  return publicKey
}
