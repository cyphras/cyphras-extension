import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import { WalletProvider } from './context/WalletContext'
import { PreferencesProvider } from './context/PreferencesContext'
import Onboarding from './pages/Onboarding'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { VersionGate } from './components/VersionGate'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <VersionGate>
        <HashRouter>
          <WalletProvider>
            <PreferencesProvider>
              <Onboarding />
            </PreferencesProvider>
          </WalletProvider>
        </HashRouter>
      </VersionGate>
    </AppErrorBoundary>
  </StrictMode>
)
