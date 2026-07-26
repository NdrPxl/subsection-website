// src/contact.js — contact form handler
//
// Variables — Worker → Settings → Variables and secrets:
//   RESEND_API_KEY    (secret)  — from resend.com
//   CONTACT_FROM      (text)    — e.g. noreply@send.subsectiondigital.com
//   CONTACT_TO        (text)    — where mail lands
//   TURNSTILE_SECRET  (secret)  — optional; omit to skip the CAPTCHA check

const ALLOWED_ORIGINS = [
  'https://subsectiondigital.com',
  'https://www.subsectiondigital.com',
  'http://localhost:8787', // wrangler dev
];

export async function handleContact(request, env) {
  const origin = request.headers.get('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    // Preview deployments live on *.workers.dev — allow them too.
    if (!/^https:\/\/[a-z0-9-]+\.workers\.dev$/.test(origin)) {
      return json({ ok: false, error: 'Request blocked.' }, 403);
    }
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

  // Fail loudly in the log if config is missing, rather than 502-ing blind.
  if (!env.RESEND_API_KEY || !env.CONTACT_FROM || !env.CONTACT_TO) {
    console.error('Missing config', {
      hasKey: Boolean(env.RESEND_API_KEY),
      hasFrom: Boolean(env.CONTACT_FROM),
      hasTo: Boolean(env.CONTACT_TO),
    });
    return json({ ok: false, error: 'Form is not configured yet.' }, 500);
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
  } catch (err) {
    console.error('Resend unreachable', String(err));
    return json({ ok: false, error: 'Mail service unreachable. Try us on X.' }, 502);
  }

  if (!sent.ok) {
    // The real reason goes to the log, not to the visitor.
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
