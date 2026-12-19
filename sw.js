// Tiene l'app sul telefono così si apre anche senza campo.
var CACHE = 'interventi-vp-v29';
// libreria PDF da CDN, controllata con impronta SRI nella pagina
var JSPDF = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js';
var FILE = ['./', 'index.html', 'app.css', 'app.js', 'config.js', 'manifest.webmanifest', 'icona-192.png', 'icona-512.png', 'icona-180.png', 'icona-512-mask.png', 'logo-penta.png', 'logo-trucks.png'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILE).then(function () { return c.add(new Request(JSPDF, { mode: 'cors' })); }); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (k) {
    return Promise.all(k.filter(function (n) { return n !== CACHE; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});
// stesso sito: prima la rete (per avere sempre l'ultima versione), se manca il campo uso la copia
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.url === JSPDF) {
    e.respondWith(caches.match(JSPDF).then(function (r) { return r || fetch(e.request); }));
    return;
  }
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  var rete = new Promise(function (ok, ko) {
    var t = setTimeout(function () { ko(new Error('lento')); }, 4000);
    // no-cache: chiede sempre al sito se il file e' cambiato (senza aspettare i 10 minuti di GitHub)
    fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (r) { clearTimeout(t); ok(r); }, function (x) { clearTimeout(t); ko(x); });
  });
  e.respondWith(rete.then(function (r) {
    // salvo la copia solo se la risposta e' buona (un errore momentaneo di GitHub non deve finire nella copia offline)
    if (r.ok) { var copia = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copia); }); }
    else if (r.status >= 500) throw new Error('sito non disponibile');
    return r;
  }).catch(function () {
    return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || caches.match('index.html'); });
  }));
});
