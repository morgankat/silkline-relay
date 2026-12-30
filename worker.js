// Silkline relay: browsers are not allowed to call SEC EDGAR directly, so this
// Cloudflare Worker fetches SEC pages for the app. Only SEC addresses are allowed.
export default {
  async fetch(req, env, ctx) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method === 'POST' && new URL(req.url).pathname === '/ai') return ai(req, env, cors);
    if (req.method !== 'GET') return new Response('GET only', { status: 405, headers: cors });
    const q = new URL(req.url).searchParams;
    let u;
    try { u = new URL(q.get('u')); } catch (e) { return new Response('Silkline relay is running.', { headers: cors }); }
    const ok = u.protocol === 'https:' && (
      (u.hostname === 'www.sec.gov' && u.pathname.startsWith('/Archives/edgar/')) ||
      (u.hostname === 'data.sec.gov' && u.pathname.startsWith('/submissions/')) ||
      (u.hostname === 'www.sec.gov' && u.pathname === '/cgi-bin/browse-edgar' && u.searchParams.get('action') === 'getcurrent'));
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
        const age = u.pathname === '/cgi-bin/browse-edgar' ? 60 : u.hostname === 'data.sec.gov' ? 300 : 86400;
        res.headers.set('Cache-Control', 'public, max-age=' + age);
        ctx.waitUntil(caches.default.put(key, res.clone()));
      }
    }
    const out = new Response(res.body, res);
    for (const k in cors) out.headers.set(k, cors[k]);
    return out;
  }
};

// AI: the NVIDIA key is a Cloudflare secret called NVIDIA_KEY. It is never sent to the browser.
async function ai(req, env, cors) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  if (req.headers.get('Origin') !== (env.APP_ORIGIN || 'https://morgankat.github.io')) return reply(403, { error: 'This relay only serves your own site' });
  if (!env.NVIDIA_KEY) return reply(500, { error: 'Add the NVIDIA_KEY secret in Cloudflare' });
  try {
    const { system, user } = await req.json();
    const messages = [{ role: 'system', content: String(system || '').slice(0, 1000) }, { role: 'user', content: String(user || '').slice(0, 8000) }];
    // NVIDIA retires free models from time to time, so try the next one when one is gone
    const models = [env.NVIDIA_MODEL, 'nvidia/nemotron-3.5-lightning-30b-a3b', 'z-ai/glm-5.3-flash', 'minimaxai/minimax-m3.1-flash'].filter(Boolean);
    let last = 'no model answered';
    for (const model of models) {
      for (const extra of [{ chat_template_kwargs: { enable_thinking: false, thinking: false } }, {}]) {
        let r, d;
        try {
          r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
            method: 'POST', signal: AbortSignal.timeout(25000),
            headers: { Authorization: 'Bearer ' + env.NVIDIA_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, messages, temperature: 0.2, max_tokens: 900, ...extra })
          });
          d = await r.json().catch(() => ({}));
        } catch (e) { last = model + ' did not answer in time'; break; }
        // drop any "thinking" text some models put before the answer
        const text = String(d.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/^[\s\S]*<\/think>/, '').trim();
        if (r.ok && text) return reply(200, { text, model });
        last = 'NVIDIA error ' + r.status + ' ' + (d.detail || d.error?.message || 'empty answer') + ' (' + model + ')';
        if (r.status === 401 || r.status === 429) return reply(502, { error: last });
        if (r.status !== 400) break;   // only a 400 is worth retrying without the extra setting
      }
    }
    return reply(502, { error: last });
  } catch (e) { return reply(502, { error: 'AI request failed' }); }
}
