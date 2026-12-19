import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@synod/ui/styles/fonts'
import '@synod/ui/styles/index.css'
import '@synod/ui/workspace/WorkspaceBase.css'
import App from '@synod/ui/workspace/SynodApp.tsx'
import { demoRuntime } from '@synod/demo/adapters/demoRuntime'
import { RuntimeContext } from '@synod/shared/contracts/useRuntime'

import '@synod/ui/workspace/WorkspaceShell.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RuntimeContext.Provider value={demoRuntime()}>
      <App />
    </RuntimeContext.Provider>
  </StrictMode>,
)
