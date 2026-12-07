/* Kontaktní formulář webu → e-mail na prodejnu (+ potvrzení odesílateli).
   POST /api/kontakt  JSON { name, email, message, elapsed, website(honeypot) }
   Nastavení (Vercel → Project → Settings → Environment Variables):
     SHOP_EMAIL   kam chodí zprávy (výchozí lhotsky.stavebniny@seznam.cz)
     buď  SMTP_USER + SMTP_PASS (+ SMTP_HOST výchozí smtp.seznam.cz, SMTP_PORT 465) – odesílá se z této schránky
     nebo RESEND_API_KEY + MAIL_FROM ("Stavebniny Lhotský <web@stavebninylhotsky.cz>", doména ověřená v Resend)
     MAIL_DRYRUN=1  nic neposílá, jen vrátí složený e-mail (lokální test)
   Bez nastavení vrací 503 { ok:false, error:'not_configured' } a web odkáže na telefon. */
'use strict';

const SHOP_EMAIL = process.env.SHOP_EMAIL || 'lhotsky.stavebniny@seznam.cz';
const MAX_BODY = 256 * 1024;

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clean = (s, max = 200) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
const cleanML = (s, max = 4000) => String(s == null ? '' : s).replace(/\r/g, '').trim().slice(0, max);
const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
const nowCz = () => new Date().toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' });
function refNumber() {
  const d = new Date(), tz = new Date(d.toLocaleString('en-US', { timeZone: 'Europe/Prague' }));
  const p = n => String(n).padStart(2, '0');
  return `Z-${String(tz.getFullYear()).slice(2)}${p(tz.getMonth() + 1)}${p(tz.getDate())}-${p(tz.getHours())}${p(tz.getMinutes())}${String(Math.floor(Math.random() * 90) + 10)}`;
}

function build(b) {
  const c = { name: clean(b.name, 120), email: clean(b.email, 160).toLowerCase(), phone: clean(b.phone, 40), message: cleanML(b.message) };
  if (!c.name) return { error: 'missing_name' };
  if (!c.email || !isEmail(c.email)) return { error: 'bad_email' };
  if (!c.message) return { error: 'missing_message' };
  const num = refNumber();
  const rows = [['Jméno', c.name], ['E-mail', c.email], ['Telefon', c.phone]].filter(r => r[1]);
  const text = `Nová zpráva z kontaktního formuláře ${num}\n${nowCz()}\n\n`
    + rows.map(r => `${r[0]}: ${r[1]}`).join('\n')
    + `\n\nZpráva:\n${c.message}`;
  const html = `<h2 style="margin:0 0 6px">Nová zpráva z webu <span style="font-family:monospace">${num}</span></h2>`
    + `<p style="color:#666;margin:0 0 16px">${nowCz()}</p>`
    + `<table cellpadding="6" style="border-collapse:collapse;font-size:14px">`
    + rows.map(r => `<tr><td style="color:#666">${esc(r[0])}</td><td><b>${esc(r[1])}</b></td></tr>`).join('')
    + `</table><h3>Zpráva</h3>`
    + `<pre style="white-space:pre-wrap;font-family:inherit;font-size:14px;background:#f6f6f6;padding:12px;border-radius:8px">${esc(c.message)}</pre>`;
  const confirm = {
    subject: `Přijali jsme vaši zprávu ${num} – Stavebniny Lhotský`,
    text: `Dobrý den, ${c.name},\n\nděkujeme za zprávu, přijali jsme ji a brzy se vám ozveme. Kdyby to spěchalo, volejte +420 739 032 676 (Po–Pá 7–16).\n\nČíslo zprávy: ${num}\n\nVaše zpráva:\n${c.message}\n\nStavebniny Lhotský · Budišovská 256, Vítkov · Berounská, Budišov nad Budišovkou\nlhotsky.stavebniny@seznam.cz · stavebninylhotsky.cz`
  };
  return { num, subject: `Zpráva z webu ${num}: ${c.name}`, text, html, replyTo: c.email, confirm, customer: c };
}

async function sendMail({ to, subject, text, html, replyTo }) {
  if (process.env.MAIL_DRYRUN) return { dryrun: true };
  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    const nodemailer = require('nodemailer');
    const t = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.seznam.cz',
      port: +(process.env.SMTP_PORT || 465),
      secure: (process.env.SMTP_PORT || '465') === '465',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
    return t.sendMail({ from: process.env.MAIL_FROM || `"Stavebniny Lhotský" <${process.env.SMTP_USER}>`, to, replyTo, subject, text, html });
  }
  if (process.env.RESEND_API_KEY) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.MAIL_FROM || 'Stavebniny Lhotský <web@stavebninylhotsky.cz>', to: [to], reply_to: replyTo, subject, text, html })
    });
    if (!r.ok) throw new Error('resend ' + r.status + ' ' + (await r.text()).slice(0, 200));
    return r.json();
  }
  const e = new Error('not_configured'); e.code = 'not_configured'; throw e;
}
const configured = () => !!(process.env.MAIL_DRYRUN || process.env.RESEND_API_KEY || (process.env.SMTP_USER && process.env.SMTP_PASS));

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined) return resolve(req.body);
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('too_large'), { code: 'too_large' })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(Object.assign(new Error('bad_json'), { code: 'bad_json' })); } });
    req.on('error', reject);
  });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const out = (status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
  if (req.method !== 'POST') return out(405, { ok: false, error: 'method' });
  let b;
  try { b = await readBody(req); if (typeof b === 'string') b = JSON.parse(b); }
  catch (e) { return out(e.code === 'too_large' ? 413 : 400, { ok: false, error: e.code || 'bad_json' }); }
  if (!b || typeof b !== 'object') return out(400, { ok: false, error: 'bad_json' });
  if (b.website) return out(200, { ok: true, number: 'Z-000000-0000' });                 // honeypot: tichý úspěch
  if (!(Number(b.elapsed) >= 3000)) return out(429, { ok: false, error: 'too_fast' });    // vyplněno pod 3 s = robot
  if (!configured()) return out(503, { ok: false, error: 'not_configured' });
  const m = build(b);
  if (m.error) return out(400, { ok: false, error: m.error });
  try {
    await sendMail({ to: SHOP_EMAIL, subject: m.subject, text: m.text, html: m.html, replyTo: m.replyTo });
    if (m.confirm) { try { await sendMail({ to: m.customer.email, subject: m.confirm.subject, text: m.confirm.text }); } catch (e) { console.error('confirm mail failed', e.message); } }
  } catch (e) {
    console.error('mail failed', e.message);
    return out(e.code === 'not_configured' ? 503 : 502, { ok: false, error: e.code === 'not_configured' ? 'not_configured' : 'send_failed' });
  }
  return out(200, { ok: true, number: m.num, dryrun: !!process.env.MAIL_DRYRUN, preview: process.env.MAIL_DRYRUN ? m.text : undefined });
};
module.exports.build = build;
