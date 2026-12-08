import { Component, type ReactNode } from 'react'
import { ReloadScreen } from './ReloadScreen'

// A page that throws while rendering shows the crash screen instead of an empty window.
export class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? <ReloadScreen crash /> : this.props.children
  }
}
