import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@synod/ui/styles/fonts';
import '@synod/ui/styles/index.css'
import '@synod/ui/workspace/WorkspaceBase.css';
import '@synod/ui/workspace/WorkspaceShell.css';
import App from '@synod/ui/workspace/SynodApp';
import { bootstrapDesktop } from '../adapters/createDesktopConnection';
import { DesktopProvider } from './DesktopProvider';

const initial = bootstrapDesktop();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DesktopProvider initial={initial}>
      <App />
    </DesktopProvider>
  </StrictMode>,
);
