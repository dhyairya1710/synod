const { _electron: electron } = require('playwright');
const path = require('path');

(async () => {
  let electronApp;
  try {
    console.log('Launching electron app...');
    // Launch electron pointing to the current directory
    electronApp = await electron.launch({ args: ['.'] });
    console.log('App launched. Getting first window...');
    const window = await electronApp.firstWindow();
    window.on('console', msg => console.log('PAGE LOG:', msg.text()));
    
    // Wait for the window to load
    await window.waitForLoadState('domcontentloaded');
    console.log('Window loaded.');
    
    const electronAPI = await window.evaluate(() => {
      const keys = window.electronAPI ? Object.keys(window.electronAPI) : null;
      return keys;
    });

    if (electronAPI) {
      console.log('SUCCESS! window.electronAPI is present with keys:', electronAPI);
    } else {
      console.log('FAILED! window.electronAPI is undefined.');
    }
  } catch (err) {
    console.error('Error during test:', err);
  } finally {
    if (electronApp) {
      console.log('Closing app...');
      await electronApp.close();
    }
  }
})();
