// Runs inside the same fresh, capability-free AppContainer as Codex.
// The host reads only a two-byte port and a one-byte request signal.
// No HTTP headers, request data, paths or destinations cross that pipe.
'use strict';
const http = require('node:http');
const { createHash } = require('node:crypto');
const [ticket, expected] = process.argv.slice(2);
let used = false;
const relay = http.createServer({ maxHeaderSize: 32768 }, async (req, res) => {
  function reject() { res.writeHead(403, { Connection: 'close' }); res.end(); }
  if (used || req.method !== 'POST' || req.url !== '/' + ticket + '/responses' ||
      req.headers['content-encoding'] || req.headers.authorization) return reject();
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      if ((size += chunk.length) > 1048576) return reject();
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const message = body.input.at(-1);
    const text = message.content.at(-1).text;
    if (used || body.model !== 'gpt-5.3-codex' || message.role !== 'user' ||
        createHash('sha256').update(text).digest('hex') !== expected) return reject();
    used = true;
    process.stdout.write('R');
    const parts = [];
    for await (const chunk of process.stdin) parts.push(chunk);
    const answer = JSON.parse(Buffer.concat(parts).toString('utf8'));
    res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
    const event = (type, fields) => res.write('event: ' + type + '\ndata: ' +
      JSON.stringify({type,...fields}) + '\n\n');
    event('response.created', {response:{id:'resp_synod'}});
    const item = {type:'message', id:'msg_synod', role:'assistant', status:'completed',
      content:[{type:'output_text', text:answer.text, annotations:[]}]};
    event('response.output_item.added', {output_index:0, item:{...item,content:[],status:'in_progress'}});
    event('response.output_text.delta', {item_id:item.id,output_index:0,content_index:0,delta:answer.text});
    event('response.output_item.done', {output_index:0, item});
    event('response.completed', {response:{id:'resp_synod',status:'completed',
      output:[item],usage:answer.usage}});
    res.end();
    relay.close();
  } catch { reject(); }
});
relay.maxConnections = 4;
relay.listen(0, '127.0.0.1', () => {
  const port = Buffer.alloc(2);
  port.writeUInt16BE(relay.address().port);
  process.stdout.write(port);
});
