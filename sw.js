// Tiene l'app sul dispositivo: si apre subito dalla copia salvata, anche senza campo.
// Le versioni nuove si scaricano in sottofondo e partono quando l'app lo chiede
// (tocco su "Aggiorna", oppure da sola se l'aggiornamento e' obbligatorio).
var VER = '1.35';
var CACHE = 'interventi-vp-' + VER;
// libreria PDF da CDN, controllata con impronta SRI nella pagina
var JSPDF = 'https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js';
// icone e manifest con ?v=3: GitHub non puo' dare una copia vecchia di un indirizzo mai chiesto prima
// (la pagina li trova lo stesso grazie a ignoreSearch, piu' sotto)
var FILE = ['./', 'index.html', 'app.css', 'app.js', 'config.js', 'manifest.webmanifest?v=3', 'icona-192.png?v=3', 'icona-512.png?v=3', 'icona-180.png?v=3', 'icona-512-mask.png?v=3', 'logo-penta.png', 'logo-trucks.png'];
// questi devono essere tutti della stessa versione (dentro c'e' scritto "@versione 1.35"):
// se GitHub da' ancora un file vecchio, l'installazione si ferma e si riprova piu' tardi
var CONTROLLATI = ['./', 'index.html', 'app.css', 'app.js'];

// mai tornare indietro: se sul dispositivo c'e' gia' la copia di una versione piu' nuova
// (subito dopo una pubblicazione GitHub puo' dare per qualche minuto i file vecchi), questa installazione si ferma
function piuNuova(a, b) {
  var x = String(a).split('.'), y = String(b).split('.');
  for (var i = 0; i < Math.max(x.length, y.length); i++) { var d = (Number(x[i]) || 0) - (Number(y[i]) || 0); if (d) return d > 0; }
  return false;
}

self.addEventListener('install', function (e) {
  e.waitUntil(caches.keys().then(function (k) {
    var dopo = k.filter(function (n) { return n.indexOf('interventi-vp-') === 0 && piuNuova(n.slice(14), VER); });
    if (dopo.length) throw new Error('sul dispositivo c\'e\' gia\' una versione piu\' nuova: ' + dopo.join(', '));
    return caches.open(CACHE);
  }).then(function (c) {
    return Promise.all(FILE.map(function (f) {
      // 'reload': sempre dal sito, mai da una copia vecchia del browser
      return fetch(new Request(f, { cache: 'reload', credentials: 'same-origin' })).then(function (r) {
        if (!r.ok) throw new Error(f + ': ' + r.status);
        if (CONTROLLATI.indexOf(f) < 0) return c.put(f, r);
        return r.clone().text().then(function (t) {
          if (t.indexOf('@versione ' + VER) < 0) throw new Error(f + ': non ancora aggiornato');
          return c.put(f, r);
        });
      });
    })).then(function () {
      // la libreria PDF: la copio dalla versione di prima se e' la stessa, altrimenti la scarico
      return caches.match(JSPDF).then(function (r) { return r ? c.put(JSPDF, r) : c.add(new Request(JSPDF, { mode: 'cors' })); });
    });
  }));
  // niente skipWaiting qui: la versione nuova parte solo quando l'app la attiva
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (k) {
    return Promise.all(k.filter(function (n) { return n !== CACHE && n.indexOf('interventi-vp-') === 0; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('message', function (e) {
  var d = e.data || {};
  if (d.tipo === 'versione' && e.ports && e.ports[0]) e.ports[0].postMessage({ versione: VER });
  if (d.tipo === 'attiva') self.skipWaiting();
});

// prima la copia salvata (apertura immediata); quello che non c'e' nella copia arriva dalla rete.
// ignoreSearch: icona-192.png?v=3 (nome nuovo nel manifest, cosi' il telefono si accorge dell'icona nuova) = icona-192.png
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  if (req.url === JSPDF) {
    e.respondWith(caches.open(CACHE).then(function (c) { return c.match(JSPDF); }).then(function (r) { return r || fetch(req); }));
    return;
  }
  var u = new URL(req.url);
  if (u.origin !== location.origin) return;
  if (/\/versione\.json$/.test(u.pathname)) return;  // il controllo aggiornamenti va sempre in rete
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(req, { ignoreSearch: true }).then(function (r) {
      if (r) return r;
      return fetch(req).catch(function (err) {
        // senza rete: la pagina dell'app (solo per la cartella dell'app, non per altre sotto-cartelle)
        var base = new URL('./', self.registration.scope).pathname;
        if (req.mode === 'navigate' && (u.pathname === base || u.pathname === base + 'index.html')) return c.match('index.html');
        throw err;
      });
    });
  }));
});
