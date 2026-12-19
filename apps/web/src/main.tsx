import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@synod/ui/styles/fonts'
import '@synod/ui/styles/index.css'
import '@synod/ui/workspace/WorkspaceBase.css'
import { bootstrap } from './runtime/createRuntime'
import { BrowserRoot } from './runtime/BrowserRoot'

import '@synod/ui/workspace/WorkspaceShell.css'

const initial = bootstrap()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRoot initial={initial} />
  </StrictMode>,
)
