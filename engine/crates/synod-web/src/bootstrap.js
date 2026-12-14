// Runs synchronously in the head, before the renderer. No persistent storage.
(() => {
  const fragment = location.hash;
  if (!fragment.startsWith('#bootstrap=')) return;
  history.replaceState(null, '', location.pathname);
  const ticket = fragment.slice('#bootstrap='.length);
  const failure = code => Object.assign(new Error('Synod session unavailable'), { code });
  const request = async (path, method, authorization) => {
    const offline = method === 'POST' ? 'bootstrap' : 'disconnected';
    const response = await fetch('/api/v1/' + path, {
      method, headers: { Authorization: authorization }, cache: 'no-store',
      // A no-referrer policy can turn the same-origin POST's Origin into "null".
      credentials: 'omit', mode: 'same-origin', redirect: 'error', referrerPolicy: 'same-origin',
      signal: AbortSignal.timeout(8_000),
    }).catch(() => { throw failure(offline); });
    if (response.status === 401 || response.status === 403) throw failure('authentication');
    if (!response.ok) throw failure(offline);
    return response.json().catch(error => {
      throw failure(error instanceof SyntaxError ? 'malformed' : offline);
    });
  };

  // A failed one-time exchange cannot be retried. Only metadata reads can be repeated.
  const ready = request('bootstrap', 'POST', 'Bootstrap ' + ticket).then(reply => {
    if (!Number.isSafeInteger(reply?.version)) throw failure('malformed');
    if (reply.version !== 1) throw failure('version');
    const token = reply.token;
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw failure('malformed');
    return async name => {
      if (!['health', 'session', 'capabilities'].includes(name)) throw new Error('Unsupported endpoint');
      return request(name, 'GET', 'Bearer ' + token);
    };
  });
  // Only the three read operations cross this boundary. Never expose the token.
  Object.defineProperty(window, 'synodWeb', {
    value: Object.freeze({ read: async name => (await ready)(name) }),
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
