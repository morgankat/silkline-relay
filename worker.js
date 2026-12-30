// Silkline relay: browsers are not allowed to call SEC EDGAR directly, so this
// Cloudflare Worker fetches SEC pages for the app. Only SEC addresses are allowed.
export default {
  async fetch(req, env, ctx) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': '*' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'GET') return new Response('GET only', { status: 405, headers: cors });
    const q = new URL(req.url).searchParams;
    let u;
    try { u = new URL(q.get('u')); } catch (e) { return new Response('Silkline relay is running.', { headers: cors }); }
    const ok = u.protocol === 'https:' && (
      (u.hostname === 'www.sec.gov' && u.pathname.startsWith('/Archives/edgar/')) ||
      (u.hostname === 'data.sec.gov' && u.pathname.startsWith('/submissions/')));
    if (!ok) return new Response('Only SEC filing addresses are allowed', { status: 403, headers: cors });
    // SEC requires a contact e-mail in the User-Agent
    const contact = (env.SEC_CONTACT || q.get('c') || '').replace(/[^\w.+@-]/g, '').slice(0, 80);
    if (!contact.includes('@')) return new Response('Add your contact e-mail in Silkline setup', { status: 400, headers: cors });
    const key = new Request(u.toString());
    let res = await caches.default.match(key);
    if (!res) {
      const r = await fetch(u.toString(), { headers: { 'User-Agent': 'Silkline ' + contact, 'Accept-Encoding': 'gzip, deflate' } });
      res = new Response(r.body, { status: r.status, headers: { 'Content-Type': r.headers.get('Content-Type') || 'text/plain' } });
      if (r.ok) {
        const age = u.hostname === 'data.sec.gov' ? 300 : 86400;
        res.headers.set('Cache-Control', 'public, max-age=' + age);
        ctx.waitUntil(caches.default.put(key, res.clone()));
      }
    }
    const out = new Response(res.body, res);
    for (const k in cors) out.headers.set(k, cors[k]);
    return out;
  }
};
