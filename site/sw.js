// Sempre busca na internet primeiro; a cópia guardada só serve para o site abrir quando a rede falha.
const CAIXA = 'rpr-2.0';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k !== CAIXA).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  const chave = e.request.mode === 'navigate' ? '/' : e.request;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok && r.status === 200) { const c = r.clone(); caches.open(CAIXA).then(x => x.put(chave, c)); }
    return r;
  }).catch(() => caches.match(chave).then(r => r || Response.error())));
});
