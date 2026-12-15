import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@synod/ui/styles/fonts'
import '@synod/ui/styles/index.css'
import App from '@synod/ui/workspace/SynodApp.tsx'
import { bootstrap } from './runtime/createRuntime'
import { RuntimeProvider } from './runtime/RuntimeProvider'

import '@synod/ui/workspace/WorkspaceShell.css'

const initial = bootstrap()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RuntimeProvider initial={initial}>
      <App />
    </RuntimeProvider>
  </StrictMode>,
)
