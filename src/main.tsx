import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './fonts'
import './index.css'
import App from './App.tsx'
import { bootstrap } from './runtime/createRuntime'
import { RuntimeProvider } from './runtime/RuntimeProvider'

import './components/WorkspaceShell.css'

const initial = bootstrap()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RuntimeProvider initial={initial}>
      <App />
    </RuntimeProvider>
  </StrictMode>,
)
