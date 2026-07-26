// functions/api/contact.js
// Cloudflare Pages Function — handles POST /api/contact
// Sends through Resend.
//
// Environment variables — Pages → Settings → Variables and Secrets:
//   RESEND_API_KEY    (secret)  — from resend.com, after verifying the send subdomain
//   CONTACT_FROM      (plain)   — e.g. noreply@send.subsectiondigital.com
//   CONTACT_TO        (plain)   — where mail lands
//   TURNSTILE_SECRET  (secret)  — optional; omit to skip the CAPTCHA check

const ALLOWED_ORIGINS = [
  'https://subsectiondigital.com',
  'https://www.subsectiondigital.com',
  'http://localhost:8788', // wrangler pages dev
];

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return json({ ok: false, error: 'Request blocked.' }, 403);
  }

  let data;
  try {
    const type = request.headers.get('Content-Type') || '';
    data = type.includes('application/json')
      ? await request.json()
      : Object.fromEntries(await request.formData());
  } catch {
    return json({ ok: false, error: 'Could not read that submission.' }, 400);
  }

  // Honeypot — the field is hidden, so anything in it came from a bot.
  // Return success so the bot logs a win and moves on.
  if (data.website) return json({ ok: true });

  const name = clean(data.name, 100);
  const email = clean(data.email, 200);
  const project = clean(data.project, 150);
  const message = clean(data.message, 5000);

  if (!email || !message) {
    return json({ ok: false, error: 'Add an email address and a message.' }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return json({ ok: false, error: 'That email address looks incomplete.' }, 400);
  }

  // Turnstile verification (skipped entirely if TURNSTILE_SECRET is unset)
  if (env.TURNSTILE_SECRET) {
    const verified = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: env.TURNSTILE_SECRET,
          response: data['cf-turnstile-response'],
          remoteip: request.headers.get('CF-Connecting-IP'),
        }),
      }
    )
      .then((r) => r.json())
      .catch(() => ({ success: false }));

    if (!verified.success) {
      return json({ ok: false, error: 'Verification failed. Reload and try again.' }, 400);
    }
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const country = request.headers.get('CF-IPCountry') || 'unknown';

  const body = [
    `Name:    ${name || '(not given)'}`,
    `Email:   ${email}`,
    `Project: ${project || '(not given)'}`,
    `IP:      ${ip} (${country})`,
    '',
    '---',
    '',
    message,
  ].join('\n');

  let sent;
  try {
    sent = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        // `from` must be on a domain verified in Resend.
        // Never interpolate visitor input into this field.
        from: `Subsection Digital <${env.CONTACT_FROM}>`,
        to: [env.CONTACT_TO],
        reply_to: email,
        subject: `[subsectiondigital.com] ${name || 'Contact form'}`,
        text: body,
      }),
    });
  } catch {
    return json({ ok: false, error: 'Mail service unreachable. Try us on X.' }, 502);
  }

  if (!sent.ok) {
    // Surface the real reason in the deployment log, not to the visitor.
    const detail = await sent.text().catch(() => '');
    console.error('Resend error', sent.status, detail);
    return json({ ok: false, error: 'Could not send right now. Try us on X.' }, 502);
  }

  return json({ ok: true });
}

function clean(value, max) {
  return String(value || '').trim().slice(0, max);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
