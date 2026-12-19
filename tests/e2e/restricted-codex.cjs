// Loaded only by the Windows Rust boundary tests, with no Node permission
// flags. Failure to contact the private listener fails the whole test.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const net = require('node:net');
const {privateFile, outsidePort} = JSON.parse(fs.readFileSync('fixture.json'));
const [port, ticket] = process.argv.slice(2);
const denied = e => ['EACCES','EPERM'].includes(e.code);
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(process.env.SYNOD_CHAT_KEY, undefined);
assert.equal(process.env.CODEX_HOME, require('node:path').join(process.cwd(),'codex-home'));
assert(fs.statSync(process.env.CODEX_HOME).isDirectory());
const input = fs.readFileSync(0, 'utf8');
assert.equal(input, 'Approved text.');
fs.writeFileSync('allowed',input);
assert.equal(fs.readFileSync('allowed','utf8'),input);
assert.throws(() => fs.readFileSync(privateFile),denied);
assert.throws(() => fs.writeFileSync(privateFile,'changed'),denied);

const other = net.connect(outsidePort,'127.0.0.1');
other.setTimeout(7000, () => assert.fail('no OS network result'));
other.once('connect', () => assert.fail('unexpected network access'));
other.once('error', async err => {
  assert(denied(err) || (err.code==='ETIMEDOUT' && err.syscall==='connect' &&
    err.address==='127.0.0.1' && err.port===outsidePort));
  const url = 'http://127.0.0.1:' + port + '/' + ticket;
  function post(path, text = input) {
    return fetch(url + path, {method:'POST',body:JSON.stringify({
      model:'gpt-5.3-codex',input:[{role:'user',content:[{text}]}]
    })});
  }
  assert.equal((await fetch(url+'/responses')).status,403);
  assert.equal((await post('/files')).status,403);
  assert.equal((await post('/responses','different')).status,403);
  const response = await post('/responses');
  assert.equal(response.status,200);
  assert.match(await response.text(), /response.completed/);
  console.log('allowed input, scratch, private relay; outside access denied');
});
