// src/index.js — Worker entrypoint
//
// Static assets in ./public are served automatically for any request that
// matches a file. Everything else lands here, which is how /api/contact
// gets handled.

import { handleContact } from './contact.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/contact') {
      if (request.method !== 'POST') {
        return json({ ok: false, error: 'Method not allowed.' }, 405);
      }
      return handleContact(request, env);
    }

    // Anything else: hand back to the static asset server.
    return env.ASSETS.fetch(request);
  },
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
