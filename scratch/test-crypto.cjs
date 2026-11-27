const { app, safeStorage } = require('electron');

app.whenReady().then(() => {
  if (safeStorage.isEncryptionAvailable()) {
    const original = JSON.stringify({ hello: 'world' });
    const encrypted = safeStorage.encryptString(original);
    const base64 = encrypted.toString('base64');
    
    console.log('Encrypted Base64:', base64);
    
    const buffer = Buffer.from(base64, 'base64');
    const decrypted = safeStorage.decryptString(buffer);
    
    console.log('Decrypted:', decrypted);
    console.log('Match?', decrypted === original);
  } else {
    console.log('Encryption not available.');
  }
  app.quit();
});
