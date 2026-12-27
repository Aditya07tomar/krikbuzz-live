export async function onRequest({ request, env }) {
  let backend;
  try {
    backend = new URL(env.BACKEND_URL);
    if (backend.protocol !== 'https:' || backend.href !== backend.origin + '/') throw new Error();
  } catch { return new Response('The live backend is not configured.', { status: 503 }); }

  const incoming = new URL(request.url);
  if (!incoming.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
  const upstream = new URL(incoming.pathname + incoming.search, backend.origin);
  const headers = new Headers(request.headers);
  for (const name of ['host','connection','transfer-encoding','upgrade','x-real-ip','x-krikbuzz-proxy']) headers.delete(name);
  if (env.PROXY_SHARED_SECRET) {
    headers.set('x-krikbuzz-proxy', env.PROXY_SHARED_SECRET);
    const address = request.headers.get('cf-connecting-ip');
    if (address) headers.set('x-real-ip', address);
  }
  try {
    const proxyRequest = new Request(upstream, request);
    const response = await fetch(new Request(proxyRequest, { headers, redirect: 'manual' }));
    if (response.status >= 300 && response.status < 400) return new Response('The live backend is waking up.', { status: 503 });
    return response;
  } catch {
    return new Response(JSON.stringify({ error: 'The live backend is temporarily unavailable.' }), {
      status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
    });
  }
}
