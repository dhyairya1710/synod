// Runs synchronously in the head, before the renderer. No persistent storage.
(() => {
  const fragment = location.hash;
  if (!fragment.startsWith('#bootstrap=')) return;
  history.replaceState(null, '', location.pathname);
  const ticket = fragment.slice('#bootstrap='.length);
  const request = (path, method, authorization) => fetch('/api/v1/' + path, {
    method, headers: { Authorization: authorization }, cache: 'no-store',
    // A no-referrer policy can turn the same-origin POST's Origin into "null".
    credentials: 'omit', mode: 'same-origin', redirect: 'error', referrerPolicy: 'same-origin',
  }).then(response => {
    if (!response.ok) throw new Error('Synod session unavailable');
    return response.json();
  });

  const ready = request('bootstrap', 'POST', 'Bootstrap ' + ticket).then(({ token }) => {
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
