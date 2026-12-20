// Runs synchronously in the head, before the renderer. No persistent storage.
(() => {
  const fragment = location.hash;
  if (!fragment.startsWith('#bootstrap=')) return;
  history.replaceState(null, '', location.pathname);
  const ticket = fragment.slice('#bootstrap='.length);
  const failure = code => Object.assign(new Error('Synod session unavailable'), { code });
  const request = async (path, method, authorization, body, listener) => {
    const offline = path === 'bootstrap' ? 'bootstrap' : 'disconnected';
    const headers = { Authorization: authorization };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch('/api/v1/' + path, {
      method, headers, body: JSON.stringify(body), cache: 'no-store',
      // A no-referrer policy can turn the same-origin POST's Origin into "null".
      credentials: 'omit', mode: 'same-origin', redirect: 'error', referrerPolicy: 'same-origin',
      signal: AbortSignal.timeout(listener ? 150_000 :
        ['workspace/open','workspace/confirm','workspace/agents/check','workspace/agents/eligibility'].includes(path) ? 75_000 : path.startsWith('workflows/roles') || path === 'preferences/chat-model/check' ? 24_000 : 8_000),
    }).catch(() => { throw failure(offline); });
    if (response.status === 401 || response.status === 403) throw failure('authentication');
    if (!response.ok) {
      if (path.startsWith('conversations') || path.startsWith('workspace') || path.startsWith('workflows') || path.startsWith('preferences/chat-model')) {
        const reason = await response.json().catch(() => null);
        const code = reason?.error?.code;
        throw failure(typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : 'request_failed');
      }
      throw failure(offline);
    }
    if (response.status === 204) return;
    if (listener) return consume(response, listener, path.startsWith('workflows/'));
    return response.json().catch(error => {
      throw failure(error instanceof SyntaxError ? 'malformed' : offline);
    });
  };

  // The server emits one JSON data line per SSE event. Only a persisted
  // assistant message is authoritative. EOF alone cannot confirm success.
  async function consume(response, listener, workflow) {
    if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream'))
      throw failure('malformed');
    const reader = response.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
    let buffer = '', terminal, error;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end).trimEnd();
          buffer = buffer.slice(end + 1);
          if (!line.startsWith('data:')) continue;
          const event = JSON.parse(line.slice(5));
          if (workflow && event.status !== 'running') terminal = event;
          if (event.type === 'message' && event.message.role === 'assistant' &&
              ['complete', 'stopped', 'error'].includes(event.message.status)) terminal = event.message;
          if (event.type === 'error') error = event.code;
          listener(event);
        }
        if (buffer.length > 4_000_000) throw failure('malformed');
      }
    } catch {
      throw failure('interrupted');
    } finally {
      void reader.cancel().catch(() => {});
    }
    if (error) throw failure(error);
    if (!terminal || terminal.status === 'error' || buffer.trim()) throw failure('interrupted');
    return terminal;
  }

  // A failed one-time exchange cannot be retried.
  const ready = request('bootstrap', 'POST', 'Bootstrap ' + ticket).then(reply => {
    if (!Number.isSafeInteger(reply?.version)) throw failure('malformed');
    if (reply.version !== 1) throw failure('version');
    const token = reply.token;
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw failure('malformed');
    return (path, method, body, listener) => request(path, method, 'Bearer ' + token, body, listener);
  });
  const checkedId = id => {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
      throw failure('invalid_input');
    return id;
  };
  const thread = id => 'conversations/' + checkedId(id);
  const run = id => 'workflows/' + checkedId(id);
  const workflows = Object.freeze({
    roles: async provider => (await ready)(provider === 'codex' ? 'workflows/roles/codex' : 'workflows/roles', 'GET'),
    saveRoles: async team => (await ready)('workflows/roles', 'POST', team),
    delegate: async (id, plan) => (await ready)(run(id) + '/delegate', 'POST', { plan }),
    list: async () => (await ready)('workflows', 'GET'),
    create: async input => (await ready)('workflows', 'POST', input),
    get: async id => (await ready)(run(id), 'GET'),
    proposal: async id => (await ready)(run(id) + '/proposal', 'GET'),
    start: async id => (await ready)(run(id) + '/start', 'POST'),
    cancel: async id => (await ready)(run(id) + '/cancel', 'POST'),
    approve: async (id, revision, digest) => (await ready)(run(id) + '/approve', 'POST', { revision, digest }),
    reject: async (id, revision, digest) => (await ready)(run(id) + '/reject', 'POST', { revision, digest }),
    verify: async id => (await ready)(run(id) + '/verify', 'POST'),
    events: async (id, listener) => {
      if (typeof listener !== 'function') throw failure('invalid_input');
      await (await ready)(run(id) + '/events', 'GET', undefined, listener);
    },
  });
  const conversations = Object.freeze({
    list: async () => (await ready)('conversations', 'GET'),
    create: async workspace => (await ready)('conversations', 'POST', { workspace }),
    get: async id => (await ready)(thread(id), 'GET'),
    rename: async (id, title) => (await ready)(thread(id), 'PATCH', { title }),
    remove: async id => (await ready)(thread(id), 'DELETE'),
    stop: async (id, messageId) => (await ready)(thread(id) + '/stop', 'POST', { messageId }),
    send: async ({ conversationId, model, requestId, content }, listener) => {
      if (typeof listener !== 'function') throw failure('invalid_input');
      return (await ready)(thread(conversationId) + '/messages', 'POST', { model, requestId, content }, listener);
    },
  });
  const read = async name => {
    if (!['health', 'session', 'capabilities'].includes(name)) throw failure('unsupported_endpoint');
    return (await ready)(name, 'GET');
  };
  const chatModel = Object.freeze({
    get: async () => (await ready)('preferences/chat-model', 'GET'),
    check: async model => (await ready)('preferences/chat-model/check', 'POST', { model }),
    set: async model => (await ready)('preferences/chat-model', 'PUT', { model }),
  });
  const workspace = Object.freeze({
    open: async () => (await ready)('workspace/open', 'POST'),
    opening: async () => (await ready)('workspace/open', 'GET'),
    confirm: async () => (await ready)('workspace/confirm', 'POST'),
    eligibility: async (runner, model) => (await ready)('workspace/agents/eligibility', 'POST', { runner, model }),
    cancelProbe: async () => (await ready)('workspace/agents/cancel', 'POST'),
    probe: async (runner, model) => (await ready)('workspace/agents/check', 'POST', { runner, model }),
    agents: async () => (await ready)('workspace/agents', 'GET'),
    tasks: async input => (await ready)('workflows/tasks', input ? 'POST' : 'GET', input),
    info: async () => (await ready)('workspace', 'GET'),
    list: async path => (await ready)('workspace/list', 'POST', { path }),
    read: async path => (await ready)('workspace/read', 'POST', { path }),
  });
  Object.defineProperty(window, 'synodWeb', {
    value: Object.freeze({ read, conversations, chatModel, workspace, workflows }),
  });
  const status = text => {
    const show = () => {
      const label = document.querySelector('main > p#session');
      if (label) label.textContent = text;
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true });
    else show();
  };
  ready.then(() => status('Local session authenticated.'),
    () => status('Unable to authenticate. Restart synod ui for a fresh launch link.'));
})();
