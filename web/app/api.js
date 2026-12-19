// Talks to the Counterfoil server. The browser preview swaps this for web/local/engine.js,
// which answers the same calls from inside the page.

export class ApiError extends Error {
  constructor(error) {
    super(error?.message || 'Something went wrong. Try again.');
    Object.assign(this, error);
  }
}

export function createHttpApi() {
  async function call(name, body = {}) {
    let res;
    try {
      res = await fetch(`/api/${name.replace('.', '/')}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'counterfoil' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ApiError({ code: 'OFFLINE', message: 'We could not reach the server. Check your connection and try again.' });
    }
    let json;
    try { json = await res.json(); } catch { throw new ApiError({ code: 'BAD_REPLY', message: 'The server gave an answer we could not read. Try again.' }); }
    if (!json.ok) throw new ApiError(json.error);
    return json.data;
  }

  // Live events. Re-open after signing in or out so the stream carries the right player's updates.
  function subscribe(handler) {
    let source = null;
    const open = () => {
      source = new EventSource('/api/stream');
      source.onmessage = (e) => { try { handler(JSON.parse(e.data)); } catch { /* ignore a malformed event */ } };
    };
    open();
    return {
      reopen() { source?.close(); open(); },
      close() { source?.close(); },
    };
  }

  return { mode: 'server', call, subscribe };
}
