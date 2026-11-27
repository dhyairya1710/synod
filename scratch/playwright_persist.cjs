const { _electron: electron } = require('playwright');
const path = require('path');

(async () => {
  let electronApp;
  try {
    console.log('Launching electron app (Run 1)...');
    electronApp = await electron.launch({ args: ['.'] });
    let window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    
    console.log('Waiting for boot sequence to finish...');
    // The boot sequence fades out after a bit. Wait for it.
    await window.waitForSelector('.app-shell', { state: 'visible', timeout: 10000 });
    
    // Check if tools exist in window.electronAPI config
    const config1 = await window.evaluate(() => window.electronAPI.getConfig());
    console.log('Initial Config:', config1);
    
    // Simulate setting a config
    console.log('Setting config via updateConfig simulation...');
    await window.evaluate((cfg) => window.electronAPI.saveConfig({ ...cfg, persistence_test: 'SUCCESS' }), config1);
    
    // Simulate creating a new thread
    const threads1 = await window.evaluate(() => window.electronAPI.getThreads());
    console.log('Initial Threads:', threads1.length);
    
    await window.evaluate(() => window.electronAPI.saveThreads([{
      id: 'test-thread',
      title: 'Persistence Test Thread',
      messages: [],
      updatedAt: Date.now()
    }]));
    
    console.log('Closing app...');
    await electronApp.close();
    
    // Wait a moment for files to flush
    await new Promise(r => setTimeout(r, 1000));
    
    console.log('Relaunching electron app (Run 2)...');
    electronApp = await electron.launch({ args: ['.'] });
    window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    
    console.log('Checking config and threads...');
    const config2 = await window.evaluate(() => window.electronAPI.getConfig());
    console.log('Restarted Config:', config2);
    
    const threads2 = await window.evaluate(() => window.electronAPI.getThreads());
    console.log('Restarted Threads:', threads2.length);
    
    if (config2.persistence_test === 'SUCCESS' && threads2.length > 0 && threads2[0].id === 'test-thread') {
      console.log('TEST PASSED! Data persisted across restarts.');
    } else {
      console.log('TEST FAILED! Data was lost.');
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
