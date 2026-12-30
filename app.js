/* Interventi esterni Gasparato (Volvo Penta e Volvo Trucks) - app per telefono e PC (funziona anche senza campo) */
// @versione 1.37
(function () {
  'use strict';
  var VERSIONE = '1.37';
  var CFG = window.CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  // l'app non parte dentro la pagina di un altro sito (si potrebbe ingannare chi la usa)
  if (window.top !== window.self) { document.body.textContent = 'Apri l\'app direttamente dal suo indirizzo.'; return; }

  /* ---------------- archivio locale (IndexedDB) ---------------- */
  var dbP = new Promise(function (ok, ko) {
    var r = indexedDB.open('interventi-vp', 1);
    r.onupgradeneeded = function () {
      var d = r.result;
      d.createObjectStore('kv');
      d.createObjectStore('coda', { keyPath: 'id', autoIncrement: true });
      d.createObjectStore('rapporti', { keyPath: 'commessa' });
    };
    r.onsuccess = function () { ok(r.result); };
    r.onerror = function () { ko(r.error); };
  });
  // una sola operazione su più archivi del dispositivo (es. togliere una bozza e mettere in coda il suo annullo):
  // o vanno a buon fine tutte e due le cose o nessuna
  function txPiu(stores, fn) {
    return dbP.then(function (d) {
      return new Promise(function (ok, ko) {
        var t = d.transaction(stores, 'readwrite'), s = {};
        stores.forEach(function (n) { s[n] = t.objectStore(n); });
        try { fn(s); } catch (e) { try { t.abort(); } catch (e2) { /* già chiusa */ } ko(e); return; }
        t.oncomplete = function () { ok(); };
        t.onerror = function () { ko(t.error); };
        t.onabort = function () { ko(t.error || new Error('Memoria del telefono piena?')); };
      });
    });
  }
  function tx(store, modo, fn) {
    return dbP.then(function (d) {
      return new Promise(function (ok, ko) {
        var t = d.transaction(store, modo);
        var s = t.objectStore(store);
        var res = fn(s);
        t.oncomplete = function () { ok(res && 'result' in res ? res.result : res); };
        t.onerror = function () { ko(t.error); };
        t.onabort = function () { ko(t.error || new Error('Memoria del telefono piena?')); };
      });
    });
  }
  var idb = {
    get: function (st, k) { return tx(st, 'readonly', function (s) { return s.get(k); }); },
    put: function (st, v, k) { return tx(st, 'readwrite', function (s) { return k === undefined ? s.put(v) : s.put(v, k); }); },
    del: function (st, k) { return tx(st, 'readwrite', function (s) { return s.delete(k); }); },
    all: function (st) { return tx(st, 'readonly', function (s) { return s.getAll(); }); },
    chiavi: function (st) { return tx(st, 'readonly', function (s) { return s.getAllKeys(); }); }
  };

  /* ---------------- stato ---------------- */
  var sess = JSON.parse(localStorage.getItem('vp_sess') || 'null');
  var dati = { clienti: [], motori: [], interventi: [], promemoria: [] };  // dati della sezione aperta
  var archivio = archivioVuoto();  // tutte e due le sezioni
  var rapportiLocali = [];  // rapporti della sezione aperta
  var rapportiTutti = [];

  // due sezioni: P = Volvo Penta (motori, ore), T = Volvo Trucks (camion, targa, km)
  var SET = {
    P: { nome: 'Volvo Penta', chiave: 'Matricola', chiaveLunga: 'Matricola motore', tipo: 'Tipo motore', mis: 'Ore motore', unita: 'ore',
         ultime: 'Ultime ore', oggetto: 'motore', Oggetto: 'Motore', plurale: 'Motori', pluraleMin: 'motori', riquadro: 'MOTORE', soglia: 25, pref: '' },
    T: { nome: 'Volvo Trucks', chiave: 'Targa', chiaveLunga: 'Targa', tipo: 'Modello', mis: 'Km', unita: 'km',
         ultime: 'Ultimi km', oggetto: 'veicolo', Oggetto: 'Veicolo', plurale: 'Veicoli', pluraleMin: 'veicoli', riquadro: 'VEICOLO', soglia: 2000, pref: 'T-' }
  };
  var settore = localStorage.getItem('vp_pref') || '';  // sezione aperta ('' = ancora da scegliere)
  function S() { return settore === 'T' ? 'T' : 'P'; }
  function ST(x) { return SET[x === 'T' ? 'T' : 'P']; }
  function archivioVuoto() {
    var v = function () { return { motori: [], interventi: [], promemoria: [], ultimoNumero: 0 }; };
    return { clienti: [], P: v(), T: v() };
  }
  // i camion arrivano dal Foglio con targa/modello/km: li porto ai nomi usati nell'app
  function mappaTrucks(t) {
    t = t || {};
    return {
      ultimoNumero: t.ultimoNumero || 0,
      motori: (t.veicoli || []).map(function (v) { return Object.assign({}, v, { Matricola: v.Targa, TipoMotore: v.Modello, UltimeOre: v.UltimiKm }); }),
      interventi: (t.interventi || []).map(function (i) { return Object.assign({}, i, { Matricola: i.Targa, TipoMotore: i.Modello, OreMotore: i.Km }); }),
      promemoria: (t.promemoria || []).map(function (p) { return Object.assign({}, p, { Matricola: p.Targa, ScadenzaOre: p.ScadenzaKm }); })
    };
  }
  function vistaSettore() {
    var x = archivio[S()] || archivioVuoto().P;
    dati = { clienti: archivio.clienti || [], motori: x.motori || [], interventi: x.interventi || [], promemoria: x.promemoria || [],
      ultimoNumero: x.ultimoNumero || 0, minutiPin: archivio.minutiPin, aggiornato: archivio.aggiornato };
    ultimoNumeroServer = dati.ultimoNumero;
    rapportiLocali = rapportiTutti.filter(function (r) { return (r.settore || 'P') === S(); });
  }
  var coda = [];
  var ricaricoIo = false;  // l'app si riapre da sola (aggiornamento): niente avviso "rapporti non inviati"
  function ricarica() { ricaricoIo = true; location.reload(); }
  var ultimoNumeroServer = 0;
  var form = null;            // intervento in compilazione
  var rapportoAperto = null;  // intervento mostrato in v-rapporto
  var tabStorico = 'motori';
  var motoreAperto = '';

  function serverUrl() { return (sess && sess.server) || CFG.SERVER_URL || ''; }
  function oggi() { var d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function piuGiorni(n) { var d = new Date(Date.now() + n * 86400000); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function normM(m) { return S() === 'T' ? String(m || '').toUpperCase().replace(/[^A-Z0-9]/g, '') : String(m || '').toUpperCase().replace(/\s+/g, ''); }
  function normT(t) { return String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function dataIt(iso) { if (!iso) return ''; var p = String(iso).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : iso; }
  function toast(msg, ms) { var t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(function () { t.hidden = true; }, ms || 3000); }

  /* ---------------- comunicazione con Google ---------------- */
  function api(azione, corpo, secondi) {
    var url = serverUrl();
    if (!url) return Promise.reject(new Error('Indirizzo del server mancante'));
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, (secondi || 40) * 1000);
    var body = Object.assign({ azione: azione, dispositivo: sess && sess.dispositivo, chiave: sess && sess.chiave, anno: String(new Date().getFullYear()), app: VERSIONE }, corpo || {});
    return fetch(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctl.signal, redirect: 'follow' })
      .then(function (r) { if (!r.ok) throw new Error('Server: errore ' + r.status); return r.json(); })
      .then(function (j) {
        if (j && j.revocato && azione !== 'attiva') { cancellaTutto('Questo dispositivo è stato bloccato dall\'ufficio. Serve una nuova attivazione.', true); throw new Error('Dispositivo bloccato'); }
        // Google non accetta piu' questa versione dell'app (aggiornamento di sicurezza): si aggiorna prima di continuare
        if (j && j.aggiorna) { segnaMinima(j.minima); mostraObbligatorio(); throw new Error('Serve aggiornare l\'app'); }
        return j;
      })
      .finally(function () { clearTimeout(timer); });
  }

  /* ---------------- dati uniti (server + locali non ancora inviati) ---------------- */
  function interventiTutti() {
    var visti = {};
    var lista = dati.interventi.map(function (i) { visti[i.Commessa] = 1; return i; });
    rapportiLocali.forEach(function (r) { if (!visti[r.commessa]) lista.push(formaServer(r)); });
    return lista.sort(function (a, b) { return (b.Data + b.Commessa).localeCompare(a.Data + a.Commessa); });
  }
  function formaServer(r) {
    return { Commessa: r.commessa, Data: r.data, Tecnico: r.tecnico, Matricola: normM(r.matricola), TipoMotore: r.tipoMotore,
      TipoMacchina: r.settore === 'T' ? '' : r.tipoMacchina || '', RifCliente: r.settore === 'T' ? '' : r.rifCliente || '',
      Cliente: r.cliente, IndirizzoCliente: r.indirizzoCliente, OreMotore: r.oreMotore, LavoriEseguiti: r.lavori,
      NoteInterne: r.noteInterne, LuogoIntervento: r.luogo, Lat: r.lat, Lon: r.lon, NumFoto: String((r.foto || []).length),
      LinkPDF: r.linkPdf || '', _locale: true, _inviato: !!r.inviato, _settore: r.settore || 'P',
      Stato: r.annullato ? 'ANNULLATO' : '', Sostituisce: r.sostituisce || '', RegistratoIl: '', _creato: r.creato };
  }
  /* ---------------- annulla e rifai ---------------- */
  // 2026-MC-0003-R1 si mostra come "2026-MC-0003 rev.1"
  function numLeg(c) { return String(c || '').replace(/-R(\d+)$/, ' rev.$1'); }
  // macchina in cui è montato il motore (solo Volvo Penta, facoltativa): "KONECRANES · rif. cliente RS16"
  function testoMacchina(tipo, rif) { return [tipo, rif ? 'rif. cliente ' + rif : ''].filter(Boolean).join(' · '); }
  function annullato(i) { return !!i && i.Stato === 'ANNULLATO'; }
  var ORE_ANNULLO = 24;
  function quandoRegistrato(i) {
    var s = String(i.RegistratoIl || '');
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) return new Date(s.slice(0, 16).replace(' ', 'T'));
    return i._creato ? new Date(i._creato) : null;
  }
  // il tecnico che l'ha fatto entro 24 ore, i supervisori sempre (il server ricontrolla comunque)
  function puoAnnullare(i) {
    if (!i || annullato(i) || (i._locale && !i._inviato)) return false;
    if (archivio.supervisore) return true;
    if (!sess || i.Tecnico !== sess.sigla) return false;
    var d = quandoRegistrato(i);
    return !!d && !isNaN(d) && Date.now() - d.getTime() <= ORE_ANNULLO * 3600000;
  }
  function motoriTutti() {
    var mappa = {};
    dati.motori.forEach(function (m) { mappa[normM(m.Matricola)] = Object.assign({}, m, { _foglio: true }); });
    interventiTutti().slice().reverse().forEach(function (i) {
      var k = normM(i.Matricola); if (!k || annullato(i)) return;
      var m = mappa[k] || (mappa[k] = { Matricola: k, UltimeOre: '' });
      // il foglio Motori comanda (anche se corretto a mano): lo superano solo
      // gli interventi piu' recenti o quelli fatti qui e non ancora inviati
      var vince = !m._foglio || !m.UltimoIntervento || i.Data > m.UltimoIntervento || (i._locale && !i._inviato);
      if (!m.UltimoIntervento || i.Data >= m.UltimoIntervento) m.UltimoIntervento = i.Data;
      if (vince) {
        if (i.TipoMotore) m.TipoMotore = i.TipoMotore;
        if (i.TipoMacchina) m.TipoMacchina = i.TipoMacchina;
        if (i.RifCliente) m.RifCliente = i.RifCliente;
        if (i.Cliente) { m.Cliente = i.Cliente; m.Indirizzo = i.IndirizzoCliente; }
      }
      if (Number(i.OreMotore) > (Number(m.UltimeOre) || 0)) m.UltimeOre = i.OreMotore;
    });
    var clientiPerNome = {};
    clientiTutti().forEach(function (c) { clientiPerNome[normT(c.RagioneSociale)] = c; });
    return Object.keys(mappa).map(function (k) {
      var m = mappa[k]; var c = clientiPerNome[normT(m.Cliente)];
      if (c && !m.Indirizzo) m.Indirizzo = c.Indirizzo;
      return m;
    }).sort(function (a, b) { return String(b.UltimoIntervento).localeCompare(String(a.UltimoIntervento)); });
  }
  function clientiTutti() {
    var mappa = {};
    dati.clienti.forEach(function (c) { mappa[normT(c.RagioneSociale)] = Object.assign({}, c); });
    rapportiTutti.forEach(function (r) {
      var k = normT(r.cliente); if (!k) return;
      if (!mappa[k]) mappa[k] = { RagioneSociale: r.cliente, Indirizzo: r.indirizzoCliente };
      else if (r.indirizzoCliente && !r.inviato && !mappa[k].Indirizzo) mappa[k].Indirizzo = r.indirizzoCliente;
    });
    return Object.keys(mappa).map(function (k) { return mappa[k]; })
      .sort(function (a, b) { return a.RagioneSociale.localeCompare(b.RagioneSociale); });
  }
  function promemoriaTutti() {
    var chiusi = {};
    var mia = function (c) { return (c.dati.settore || 'P') === S(); };
    coda.forEach(function (c) { if (c.tipo === 'chiudiPromemoria' && mia(c)) chiusi[c.dati.id] = 1; });
    var lista = dati.promemoria.slice();
    var visti = {}; lista.forEach(function (p) { visti[p.ID] = 1; });
    coda.forEach(function (c) {
      if (c.tipo === 'salvaPromemoria' && mia(c) && !visti[c.dati.id]) {
        lista.push({ ID: c.dati.id, Matricola: normM(c.dati.matricola), Testo: c.dati.testo, ScadenzaData: c.dati.scadenzaData, ScadenzaOre: c.dati.scadenzaOre, _locale: true });
      }
    });
    var motori = {}; motoriTutti().forEach(function (m) { motori[m.Matricola] = m; });
    return lista.filter(function (p) { return !chiusi[p.ID]; }).map(function (p) {
      var m = motori[normM(p.Matricola)];
      var stato = 'ok', motivi = [];
      if (p.ScadenzaData) {
        if (p.ScadenzaData < oggi()) { stato = 'scaduto'; motivi.push('scaduto il ' + dataIt(p.ScadenzaData)); }
        else if (p.ScadenzaData <= piuGiorni(7)) { stato = 'vicino'; motivi.push('entro il ' + dataIt(p.ScadenzaData)); }
        else motivi.push('entro il ' + dataIt(p.ScadenzaData));
      }
      if (p.ScadenzaOre) {
        var st = ST(S()), u = ' ' + st.unita, ogg = ' (' + st.oggetto + ' a ';
        var ore = m ? Number(m.UltimeOre) || 0 : 0;
        var manc = Number(p.ScadenzaOre) - ore;
        if (m && ore && manc <= 0) { stato = 'scaduto'; motivi.push('a ' + p.ScadenzaOre + u + ogg + ore + ')'); }
        else if (m && ore && manc <= st.soglia) { if (stato !== 'scaduto') stato = 'vicino'; motivi.push('mancano ' + manc + u); }
        else motivi.push('a ' + p.ScadenzaOre + u + (ore ? ogg + ore + ')' : ''));
      }
      return Object.assign({}, p, { _stato: stato, _motivi: motivi.join(', '), _motore: m });
    }).sort(function (a, b) {
      var o = { scaduto: 0, vicino: 1, ok: 2 }; return o[a._stato] - o[b._stato] || String(a.ScadenzaData || 'z').localeCompare(String(b.ScadenzaData || 'z'));
    });
  }

  function caricaLocale() {
    var chiaveFirma = sess && sess.sigla ? 'firma:' + sess.sigla : '';
    return Promise.all([idb.get('kv', 'dati'), idb.all('rapporti'), idb.all('coda'),
      chiaveFirma ? idb.get('kv', chiaveFirma).catch(function () { return null; }) : null]).then(function (r) {
      cacheSugg = {};
      firmaSalvata = r[3] && imgFirma(r[3].img) ? r[3] : null;  // una firma "da eliminare" non ha immagine
      var a = r[0];
      // archivio della versione 1.2 (solo Volvo Penta): lo sposto nella sezione P
      if (a && !a.P) a = { clienti: a.clienti || [], minutiPin: a.minutiPin, aggiornato: a.aggiornato,
        P: { motori: a.motori || [], interventi: a.interventi || [], promemoria: a.promemoria || [], ultimoNumero: a.ultimoNumero || 0 }, T: archivioVuoto().T };
      archivio = a || archivioVuoto();
      archivio.bozze = archivio.bozze || [];
      rapportiTutti = r[1] || [];
      coda = r[2] || [];
      vistaSettore();
    });
  }

  /* ---------------- sincronizzazione ---------------- */
  var sincInCorso = false, ultimaSincro = 0;
  function sincronizza(manuale) {
    if (!sess || sincInCorso) return Promise.resolve();
    ultimaSincro = Date.now();
    if (!navigator.onLine) { aggiornaStato(); if (manuale) toast('Nessuna connessione: i dati restano sul telefono'); return Promise.resolve(); }
    sincInCorso = true; aggiornaStato();
    var errore = null, saltati = {}, giri = {};
    var passo = function () {
      return idb.all('coda').then(function (lista) {
        coda = lista;
        // un elemento rifiutato da Google si riprova dopo un'ora (o col tasto in alto), intanto passano gli altri
        var el = lista.filter(function (x) {
          return !saltati[x.id] && (manuale || !x.erroreIl || Date.now() - Date.parse(x.erroreIl) > 3600000);
        })[0];
        if (!el) return;
        var corpo = {};
        if (el.tipo === 'salvaIntervento') corpo.intervento = el.dati;
        else if (el.tipo === 'salvaPromemoria') corpo.promemoria = el.dati;
        else { corpo.id = el.dati.id; corpo.settore = el.dati.settore || 'P'; if (el.dati.base !== undefined) corpo.base = el.dati.base; }
        return api(el.tipo, corpo, el.tipo === 'salvaIntervento' ? 180 : 40).then(function (r) {
          if (!r.ok && r.numeroOccupato && el.tipo === 'salvaIntervento' && (giri[el.id] = (giri[el.id] || 0) + 1) <= 3)
            return rinumera(el, r.prossimo).then(passo);
          if (!r.ok) {
            // rifiutato (non e' un problema di rete): resta sul telefono con il motivo, e si va avanti con i successivi
            errore = (el.dati && el.dati.commessa ? numLeg(el.dati.commessa) + ': ' : '') + (r.errore || 'errore sconosciuto');
            saltati[el.id] = 1; el.errore = r.errore || 'errore sconosciuto'; el.erroreIl = new Date().toISOString();
            return idb.put('coda', el).then(passo);
          }
          var dopo = Promise.resolve();
          if (el.tipo === 'salvaIntervento') {
            dopo = idb.get('rapporti', el.dati.commessa).then(function (rap) {
              if (!rap) return;
              rap.inviato = true; rap.linkPdf = r.linkPdf || rap.linkPdf; rap.cartella = r.cartella;
              if (r.luogo && !rap.luogo) rap.luogoServer = r.luogo;
              // stesso intervento gia' salvato da un altro dispositivo: Google l'ha registrato ANNULLATO (doppione)
              if (r.doppione) { rap.annullato = true; rap.doppioneDi = r.valido || ''; }
              rap.foto = []; // le foto ora sono su Drive: libero spazio sul telefono
              return idb.put('rapporti', rap);
            });
          }
          if (el.tipo === 'salvaIntervento' && r.doppione)
            toast('Il rapporto ' + numLeg(el.dati.commessa) + ' era un doppione: lo stesso intervento era già stato salvato da un altro dispositivo' +
              (r.valido ? ' con il numero ' + numLeg(r.valido) : '') + '. ' + (el.dati.firmaCliente === false ? 'Non era firmato dal cliente ed è stato annullato' : 'È stato annullato') +
              ' in automatico: non serve fare niente.', 12000);
          // dalla 1.27: il secondo rapporto dello stesso modulo, firmato dal cliente, non si annulla da solo: decide l'ufficio
          if (el.tipo === 'salvaIntervento' && r.daDecidere)
            toast('Attenzione: per questo intervento c\'era già il rapporto ' + numLeg(r.altro) + ', salvato da un altro dispositivo. ' +
              (r.altroValido ? 'Il ' + numLeg(el.dati.commessa) + ' è firmato dal cliente e non è stato annullato: per ora valgono tutti e due, l\'ufficio deciderà quale annullare.'
                             : 'Quello era annullato: vale il ' + numLeg(el.dati.commessa) + '.'), 15000);
          return dopo.then(function () { return idb.del('coda', el.id); }).then(passo);
        });
      });
    };
    return passo().then(function () {
      return caricaBozze();
    }).then(function () {
      return inviaFirma();
    }).then(function () {
      return idb.get('kv', 'firma:' + sess.sigla).catch(function () { return null; });
    }).then(function (f) {
      // dico a Google quali dati ho gia': se non e' cambiato niente risponde "nessuna novita'" senza rimandarli
      var mia = archivio.app === VERSIONE && archivio.ver ? archivio.ver : '';
      var chiedi = function (ver) { return api('sincronizza', { firmaAgg: f && f.agg || '', ver: ver }, 60); };
      return chiedi(mia).then(function (r) {
        if (r && r.ok && r.invariato && (!mia || archivio.ver !== mia)) return chiedi('');  // nel frattempo i dati qui sono cambiati: li chiedo tutti
        return r;
      });
    }).then(function (r) {
      if (!r.ok) throw new Error(r.errore);
      var prima = archivio, uguali = !!r.invariato, t = r.trucks || {};
      archivio = { clienti: uguali ? prima.clienti : r.clienti || [], minutiPin: r.minutiPin, aggiornato: new Date().toISOString(),
        ver: r.ver || '', app: VERSIONE,
        P: uguali ? Object.assign({}, prima.P, { ultimoNumero: r.ultimoNumero || 0 })
          : { motori: r.motori || [], interventi: r.interventi || [], promemoria: r.promemoria || [], ultimoNumero: r.ultimoNumero || 0 },
        T: uguali ? Object.assign({}, prima.T, { ultimoNumero: t.ultimoNumero || 0 }) : mappaTrucks(t),
        bozze: r.bozze || [], supervisore: !!r.supervisore, numeri: r.numeri || null };
      vistaSettore();
      return idb.put('kv', archivio, 'dati').then(function () { return riceviFirma(r.firma); }).then(pulisciRapporti).then(controllaBozze);
    }).then(function () {
      if (errore) toast('Non inviato: ' + errore, 7000);
      else if (manuale) toast('Dati aggiornati');
    }).catch(function (e) {
      if (manuale || errore) toast('Invio non riuscito: ' + (e.name === 'AbortError' ? 'connessione troppo lenta' : e.message), 5000);
    }).finally(function () {
      sincInCorso = false;
      return caricaLocale().then(function () {
        aggiornaStato(); aggiornaVista();
        if (vistaAttuale() === 'rapporto' && rapportoAperto) {
          var c = rapportoAperto.Commessa;
          if (rinumerati[c]) apriRapporto(rinumerati[c]); else apriRapportoAggiorna(c);
        }
      });
    });
  }
  // il numero era già stato usato da un altro intervento (stesso tecnico su due dispositivi senza internet):
  // prendo il primo numero libero, rifaccio il PDF con il numero nuovo e lo rimetto in coda al suo posto
  var rinumerati = {};
  function rinumera(el, prossimoServer) {
    var vecchio = el.dati.commessa;
    var pref = vecchio.slice(0, vecchio.lastIndexOf('-') + 1);
    return idb.all('rapporti').then(function (tutti) {
      var max = Math.max((Number(prossimoServer) || 1) - 1, Number(localStorage.getItem('vp_num_' + pref)) || 0);
      tutti.forEach(function (x) { if (String(x.commessa).indexOf(pref) === 0) max = Math.max(max, Number(x.commessa.slice(pref.length)) || 0); });
      var nuovo = pref + String(max + 1).padStart(4, '0');
      localStorage.setItem('vp_num_' + pref, String(max + 1));
      var rap = tutti.filter(function (x) { return x.commessa === vecchio; })[0];
      var fatto = rap ? creaPdf(Object.assign({}, rap, { commessa: nuovo })).then(function (pdf) {
        var nuovoRap = Object.assign({}, rap, { commessa: nuovo, pdf: pdf, numeroPrima: vecchio });
        el.dati.pdf = pdf;
        return idb.put('rapporti', nuovoRap).then(function () { return idb.del('rapporti', vecchio); });
      }) : Promise.resolve();
      return fatto.then(function () {
        el.dati.commessa = nuovo;
        rinumerati[vecchio] = nuovo;
        return idb.put('coda', el);
      }).then(function () {
        alert('Il numero ' + vecchio + ' era già stato usato da un altro tuo intervento (fatto su un altro dispositivo).\n\n' +
          'Questo rapporto ora è il numero ' + nuovo + ' e il PDF è stato rifatto con il numero giusto.\n\n' +
          'Se avevi già mandato al cliente il PDF con il numero ' + vecchio + ', mandagli quello nuovo.');
      });
    });
  }
  // tengo sul telefono gli ultimi 40 rapporti già inviati (per rimandarli al cliente)
  function pulisciRapporti() {
    return idb.all('rapporti').then(function (l) {
      var inviati = l.filter(function (r) { return r.inviato; }).sort(function (a, b) { return String(b.creato).localeCompare(String(a.creato)); });
      // un rapporto già inviato che non c'è più nel foglio (riga tolta a mano dall'ufficio) sparisce anche dal telefono
      var sulServer = {};
      ['P', 'T'].forEach(function (k) { ((archivio[k] || {}).interventi || []).forEach(function (i) { sulServer[i.Commessa] = 1; }); });
      var tolti = inviati.filter(function (r) { return !sulServer[r.commessa]; });
      return Promise.all(inviati.slice(40).concat(tolti).map(function (r) { return idb.del('rapporti', r.commessa); }));
    });
  }
  function aggiornaStato() {
    var b = $('statoRete');
    var n = coda.length;
    b.classList.toggle('offline', !navigator.onLine || n > 0);
    b.textContent = sincInCorso ? 'Invio...' : !navigator.onLine ? 'Senza rete' + (n ? ' · ' + n : '') : n ? n + ' da inviare' : 'Aggiornato';
    b.hidden = !sess;
  }

  /* ---------------- sezione Volvo Penta / Volvo Trucks ---------------- */
  // scrive le etichette giuste (matricola/targa, ore/km...) e cambia il colore della barra
  function applicaSettore() {
    var st = ST(S());
    document.body.classList.toggle('trucks', S() === 'T');
    document.querySelectorAll('[data-et]').forEach(function (el) { el.textContent = st[el.dataset.et]; });
    $('sCerca').placeholder = 'Cerca ' + st.chiave.toLowerCase() + ', cliente, commessa, testo...';
    $('btnNuovoSuMotore').textContent = '+ Nuovo intervento su questo ' + st.oggetto;
    $('pOreEt').textContent = 'Oppure a ' + (S() === 'T' ? 'km' : 'ore motore');
    $('nMatricola').setAttribute('autocapitalize', 'characters');
    $('hSettore').textContent = st.nome;
    $('btnCambiaSettore').textContent = 'Passa a ' + ST(S() === 'T' ? 'P' : 'T').nome;
  }
  function scegliSettore(x, ricorda) {
    settore = x === 'T' ? 'T' : 'P';
    if (ricorda) localStorage.setItem('vp_pref', settore);
    else if (ricorda === false) localStorage.removeItem('vp_pref');
    form = null; motoreAperto = ''; rapportoAperto = null; tabStorico = 'motori'; $('sCerca').value = '';
    vistaSettore();
    pila = ['home']; history.replaceState({ v: 'home' }, ''); mostra('home');
  }
  function apriScelta() {
    $('scRicorda').checked = !!localStorage.getItem('vp_pref');
    vai('scelta');
  }
  // dopo l'attivazione o all'avvio: se c'è una sezione preferita si apre quella, altrimenti si sceglie.
  // Se la pagina è stata solo ricaricata (F5 sul PC, trascinare in giù sul telefono) si torna dove si era.
  function avviaSezione() {
    var dove = null;
    try { dove = JSON.parse(sessionStorage.getItem('vp_dove') || 'null'); } catch (e) { dove = null; }
    if (dove && (dove.s === 'P' || dove.s === 'T')) settore = dove.s; else dove = null;
    if (settore) { vistaSettore(); pila = ['home']; history.replaceState({ v: 'home' }, ''); mostra('home'); if (dove) riapriDove(dove); }
    else { pila = ['scelta']; history.replaceState({ v: 'scelta' }, ''); $('scRicorda').checked = false; mostra('scelta'); }
  }
  // pagina aperta in questa finestra: resta solo finché l'app (o la scheda) non si chiude
  function ricordaDove(v) {
    if (!sess || !settore || v === 'login' || v === 'scelta') return;
    try {
      sessionStorage.setItem('vp_dove', JSON.stringify({ s: settore, v: v, m: v === 'motore' ? motoreAperto : '',
        c: v === 'rapporto' && rapportoAperto ? rapportoAperto.Commessa : '', b: v === 'nuovo' && form ? form.id : '' }));
    } catch (e) { /* niente */ }
  }
  function riapriDove(d) {
    if (d.v === 'storico' || d.v === 'promemoria' || d.v === 'impostazioni') vai(d.v);
    else if (d.v === 'motore' && d.m) { motoreAperto = String(d.m); vai('motore'); }
    else if (d.v === 'rapporto' && d.c) apriRapporto(String(d.c));
    else if (d.v === 'nuovo' && d.b) {
      // le ultime parole scritte prima di ricaricare (se non avevano fatto in tempo a salvarsi)
      var u = null; try { u = JSON.parse(sessionStorage.getItem('vp_bozzaUscita') || 'null'); } catch (e) { u = null; }
      sessionStorage.removeItem('vp_bozzaUscita');
      (u && u.id === d.b ? idb.put('kv', u, chiaveBozza(u.id)).then(function () { return u; }) : idb.get('kv', chiaveBozza(d.b)))
        .then(function (b) { if (b && vistaAttuale() === 'home') apriBozzaLocale(b); }).catch(function () {});
    }
  }
  document.querySelectorAll('[data-settore]').forEach(function (b) {
    b.onclick = function () { scegliSettore(b.dataset.settore, $('scRicorda').checked); };
  });
  $('btnCambiaSettore').onclick = function () { scegliSettore(S() === 'T' ? 'P' : 'T'); };
  $('btnIngranaggio').onclick = function () { if (sess && !bloccata) vai('impostazioni'); };

  /* ---------------- navigazione ---------------- */
  var pila = [];
  var TITOLI = { login: 'Interventi esterni Gasparato', scelta: 'Interventi esterni Gasparato', nuovo: 'Nuovo intervento', rapporto: 'Rapporto', storico: 'Storico', promemoria: 'Promemoria', impostazioni: 'Impostazioni' };
  function vai(v, sostituisci) {
    if (!sostituisci && pila[pila.length - 1] !== v) { pila.push(v); history.pushState({ v: v }, ''); }
    else if (sostituisci) pila[pila.length - 1] = v;
    mostra(v);
  }
  function mostra(v) {
    // senza attivazione valida si vede solo la schermata di attivazione (anche col tasto Indietro)
    if ((!sess || !sess.chiave) && v !== 'login') { v = 'login'; pila = ['login']; }
    if (v !== 'nuovo') salvaSubito();  // chi esce dal modulo trova subito l'intervento tra i non finiti
    document.querySelectorAll('.vista').forEach(function (s) { s.classList.toggle('attiva', s.id === 'v-' + v); });
    applicaSettore();
    $('titolo').textContent = v === 'motore' ? ST(S()).Oggetto + ' ' + motoreAperto : v === 'rapporto' && rapportoAperto ? numLeg(rapportoAperto.Commessa)
      : v === 'home' ? 'Interventi ' + ST(S()).nome : v === 'nuovo' ? 'Nuovo intervento ' + (S() === 'T' ? 'Trucks' : 'Penta') : TITOLI[v];
    $('btnIndietro').hidden = v === 'home' || v === 'login' || (v === 'scelta' && pila.length < 2);
    // ingranaggio: sempre, tranne prima dell'attivazione, dentro le Impostazioni e mentre si scrive un intervento
    $('btnIngranaggio').hidden = !sess || v === 'login' || v === 'impostazioni' || v === 'nuovo';
    // tasto Salva in alto: solo mentre si scrive un intervento (1.37)
    $('btnSalvaTesta').hidden = v !== 'nuovo';
    window.scrollTo(0, 0);
    aggiornaVista();
    // la parte impronta si ridisegna solo entrando (una sincronizzazione non deve chiudere il campo PIN mentre si scrive)
    if (v === 'impostazioni') { disegnaBio(); disegnaImpostazioni(); }
    ricordaDove(v);
  }
  function indietro() {
    if (pila.length > 1) { pila.pop(); mostra(pila[pila.length - 1]); } else { pila = ['home']; mostra('home'); }
  }
  window.addEventListener('popstate', function () {
    // uscita dai tasti Salva (1.37): l'intervento e' gia' salvato, niente domanda
    var salvato = Date.now() - salvaUscita < 3000; salvaUscita = 0;
    if (vistaAttuale() === 'nuovo' && !salvato && form && (form.lavori || form.foto.length) && !confirm('Uscire? L\'intervento resta tra quelli non finiti nella pagina iniziale.')) { history.pushState({}, ''); return; }
    indietro();
  });
  function vistaAttuale() { var a = document.querySelector('.vista.attiva'); return a ? a.id.slice(2) : ''; }
  function aggiornaVista() {
    var v = vistaAttuale();
    riempiSuggerimenti();
    if (v === 'home') disegnaHome();
    if (v === 'storico') disegnaStorico();
    if (v === 'motore') disegnaMotore();
    if (v === 'promemoria') disegnaPromemoria();
    if (v === 'impostazioni') disegnaFirmaSalvata();
  }
  // gli elenchi per i suggerimenti si ricalcolano solo quando arrivano dati nuovi, non a ogni lettera
  var cacheSugg = {};
  function riempiSuggerimenti() { cacheSugg = {}; }

  /* ---------------- suggerimenti mentre si scrive (massimo 3, cercati sul telefono) ---------------- */
  // chiave per riconoscere lo stesso cliente scritto in modo diverso: senza accenti, punteggiatura,
  // maiuscole e forma societaria (Rossi SRL = rossi s.r.l. = Rossi Srl = Rossi)
  function chiaveCliente(t) {
    var x = String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\./g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
    x = x.replace(/\b([A-Z]) (?=[A-Z]\b)/g, '$1'); // "S R L" -> "SRL"
    x = (' ' + x + ' ').replace(/ (SRLS|SRLU|SRL|SPA|SNC|SAS|SAPA|SS|SCARL|SCRL|SCPA|SC|COOP|ONLUS) /g, ' ');
    return x.replace(/ /g, '') || normT(t);
  }
  // quante lettere bisogna cambiare per passare da a a b (si ferma presto se sono troppo diverse)
  function distanza(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prec = [], i, j;
    for (j = 0; j <= b.length; j++) prec[j] = j;
    for (i = 1; i <= a.length; i++) {
      var cur = [i], minRiga = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prec[j] + 1, cur[j - 1] + 1, prec[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < minRiga) minRiga = cur[j];
      }
      if (minRiga > max) return max + 1;
      prec = cur;
    }
    return prec[b.length];
  }
  function cerca(lista, testo, chiave) {
    var q = chiave(testo);
    if (!q) return [];
    var inizio = [], dentro = [];
    for (var i = 0; i < lista.length; i++) {
      var k = lista[i]._k;
      if (k === undefined) k = lista[i]._k = chiave(lista[i].v);
      if (k.indexOf(q) === 0) inizio.push(lista[i]); else if (k.indexOf(q) > 0) dentro.push(lista[i]);
      if (inizio.length >= 3) break;
    }
    return inizio.concat(dentro).slice(0, 3);
  }
  function suggerimenti(input, voci, chiave, scegli) {
    var box = document.createElement('div');
    box.className = 'sugg'; box.hidden = true;
    var label = input.closest('label') || input;
    label.parentNode.insertBefore(box, label.nextSibling);
    var trovati = [];
    function mostra() {
      var testo = input.value;
      trovati = testo.trim() ? cerca(voci(), testo, chiave) : [];
      // se c'è una sola voce ed è già quella scritta, non serve suggerirla
      if (trovati.length === 1 && chiave(trovati[0].v) === chiave(testo) && trovati[0].v === testo) trovati = [];
      box.innerHTML = trovati.map(function (t, i) { return '<button type="button" data-i="' + i + '">' + esc(t.v) + (t.sub ? '<small>' + esc(t.sub) + '</small>' : '') + '</button>'; }).join('');
      box.hidden = !trovati.length;
    }
    input.addEventListener('input', mostra);
    input.addEventListener('focus', function () { if (input.value.trim()) mostra(); });
    input.addEventListener('blur', function () { setTimeout(function () { box.hidden = true; }, 200); });
    // mousedown: scelgo prima che il campo perda il fuoco
    box.addEventListener('mousedown', function (e) { e.preventDefault(); });
    box.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var t = trovati[Number(b.dataset.i)];
      box.hidden = true;
      input.value = t.v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      box.hidden = true;
      if (scegli) scegli(t);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  function inCache(nome, crea) {
    var k = nome + S();
    return cacheSugg[k] || (cacheSugg[k] = crea());
  }
  function vociMatricole() {
    return inCache('mat', function () { return motoriTutti().map(function (m) { return { v: m.Matricola, sub: [m.TipoMotore, testoMacchina(m.TipoMacchina, m.RifCliente), m.Cliente].filter(Boolean).join(' - ') }; }); });
  }
  function vociMacchine() {
    return inCache('macc', function () {
      var t = {}; motoriTutti().forEach(function (m) { if (m.TipoMacchina) t[m.TipoMacchina] = 1; });
      return Object.keys(t).sort().map(function (x) { return { v: x }; });
    });
  }
  function vociClienti() {
    return inCache('cli', function () { return clientiTutti().map(function (x) { return { v: x.RagioneSociale, sub: x.Indirizzo || '', c: x, _k: chiaveCliente(x.RagioneSociale) }; }); });
  }
  function vociTipi() {
    return inCache('tipi', function () {
      var t = {}; motoriTutti().forEach(function (m) { if (m.TipoMotore) t[m.TipoMotore] = 1; });
      return Object.keys(t).sort().map(function (x) { return { v: x }; });
    });
  }
  suggerimenti($('nMatricola'), vociMatricole, function (t) { return normM(t); });
  suggerimenti($('pMatricola'), vociMatricole, function (t) { return normM(t); });
  suggerimenti($('nTipo'), vociTipi, normT);
  suggerimenti($('nMacchina'), vociMacchine, normT);
  suggerimenti($('nCliente'), vociClienti, chiaveCliente);

  // "Forse intendevi...?": quando il cliente scritto non c'è ma ce n'è uno molto simile
  function clientiSimili(nome) {
    var k = chiaveCliente(nome), esatto = normT(nome);
    if (!k) return [];
    var lista = vociClienti();
    if (lista.some(function (x) { return normT(x.v) === esatto; })) return [];
    var max = k.length <= 5 ? 1 : 2, out = [];
    lista.forEach(function (x) {
      var d = distanza(k, x._k, max);
      if (d <= max) out.push({ c: x.c, d: d });
    });
    return out.sort(function (a, b) { return a.d - b.d; }).slice(0, 3).map(function (x) { return x.c; });
  }
  var clientiConfermati = {};
  function controllaSimili() {
    var box = $('nSimili');
    if (!form || !form.cliente || clientiConfermati[normT(form.cliente)]) { box.hidden = true; return; }
    // già mostrato per questo nome: non lo ridisegno (altrimenti il tocco su un bottone si perde)
    if (!box.hidden && box.dataset.per === form.cliente) return;
    var sim = clientiSimili(form.cliente);
    if (!sim.length) { box.hidden = true; return; }
    box.dataset.per = form.cliente;
    box.innerHTML = '<b>Forse intendevi un cliente già presente?</b><div class="azioni">' +
      sim.map(function (c, i) { return '<button type="button" data-sim="' + i + '">Usa: ' + esc(c.RagioneSociale) + (c.Indirizzo ? ' – ' + esc(c.Indirizzo) : '') + '</button>'; }).join('') +
      '<button type="button" data-sim="nuovo">No, "' + esc(form.cliente) + '" è un cliente nuovo</button></div>';
    box.hidden = false;
    box.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.sim === 'nuovo') clientiConfermati[normT(form.cliente)] = 1;
      else { var c = sim[Number(b.dataset.sim)]; form.cliente = c.RagioneSociale; if (c.Indirizzo) form.indirizzoCliente = c.Indirizzo; mostraForm(); salvaBozza(); }
      box.hidden = true;
    };
  }

  /* ---------------- sicurezza: attivazione, PIN, blocco ---------------- */
  // iPhone e iPad: aperta nel browser (Safari) i dati sono separati da quelli dell'icona "app web" della schermata Home
  // e Safari li puo' cancellare dopo qualche giorno senza aprire l'app; l'icona come app web no
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  var APPWEB = navigator.standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  var IOS_BROWSER = IOS && !APPWEB;
  var linkAttivazione = '';  // il link aperto qui, da copiare per l'icona (iPhone)
  // il link di attivazione porta codice e server dopo il simbolo # (non arriva a nessun server).
  // Si puo' anche incollare il link intero nel campo del codice (app web su iPhone: il link aperto in Safari non arriva all'icona)
  var RE_LINK = /#attiva=([A-Z0-9-]+)\.([A-Za-z0-9_=-]+)/ig;
  var RE_SERVER = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$|^http:\/\/localhost[:\/]/;
  function usaLinkAttivazione(testo) {
    // piu' link nel testo incollato: vale l'ultimo (di solito il piu' recente)
    var m = null, t; RE_LINK.lastIndex = 0;
    while ((t = RE_LINK.exec(String(testo || '')))) m = t;
    if (!m) return false;
    $('lCodice').value = m[1].toUpperCase();
    var server = '';
    try { server = atob(m[2].replace(/-/g, '+').replace(/_/g, '/')).trim(); } catch (e) { server = ''; }
    $('lServer').value = server;  // un link senza server valido non lascia quello di prima
    $('lAvanzate').open = !server;
    $('lErrore').textContent = '';
    m.server = server;
    // link tagliato (es. a capo in un'email): lo dico senza spaventare
    if (!RE_SERVER.test(server)) { $('lErrore').textContent = ERR_LINK_INCOMPLETO; m.server = ''; return m; }
    // link falso: lo dico subito, prima che il tecnico scriva il PIN
    if (crypto.subtle) serverDellOfficina(server).then(function (ok) { if (!ok && $('lServer').value.trim() === server) $('lErrore').textContent = ERR_SERVER_ESTRANEO; }).catch(function () {});
    return m;
  }
  var ERR_LINK_INCOMPLETO = 'Il link di attivazione è incompleto: copialo di nuovo intero dal messaggio dell\'ufficio (o chiedi un nuovo link)';
  (function () {
    var m = /^#attiva=/i.test(location.hash) && usaLinkAttivazione(location.hash);
    if (!m) return;
    history.replaceState(null, '', location.pathname);
    // il tasto "Copia il link per l'app" compare solo per un link dell'officina
    var link = location.origin + location.pathname + '#attiva=' + m[1].toUpperCase() + '.' + m[2];
    if (m.server && crypto.subtle) serverDellOfficina(m.server).then(function (ok) { if (ok) { linkAttivazione = link; mostraIphone(); } }).catch(function () {});
  })();
  if (!$('lServer').value) $('lServer').value = CFG.SERVER_URL || '';
  $('lCodice').addEventListener('input', function () { if (/#attiva=/i.test(this.value)) usaLinkAttivazione(this.value); });
  // copia il link per incollarlo nell'icona; se il telefono non lo permette, il link resta selezionato da copiare a mano
  function copiaLink(campo, fatto) {
    function aMano() {
      $(campo).value = linkAttivazione; $(campo).hidden = false;
      $(campo).focus(); $(campo).select(); try { $(campo).setSelectionRange(0, linkAttivazione.length); } catch (e) { /* niente */ }
      $(fatto).hidden = false; $(fatto).textContent = 'Tieni premuto il link qui sotto e scegli «Copia»';
    }
    if (!linkAttivazione) return;
    if (!navigator.clipboard || !navigator.clipboard.writeText) { aMano(); return; }
    navigator.clipboard.writeText(linkAttivazione).then(function () {
      $(fatto).hidden = false; $(fatto).textContent = 'Copiato. Ora aggiungi l\'app alla schermata Home (passo qui sotto).';
    }, aMano);
  }
  $('btnCopiaLink').onclick = function () { copiaLink('lLinkCopia', 'lCopiato'); };
  $('btnCopiaLink2').onclick = function () { copiaLink('hLinkCopia', 'hCopiato'); };
  function mostraIphone() {
    $('lIphone').hidden = !IOS_BROWSER;
    $('lIphoneCopia').hidden = !linkAttivazione;
    $('lIphoneSenzaLink').hidden = !!linkAttivazione;
    $('hIphone').hidden = !IOS_BROWSER;
    $('hIphoneCopia').hidden = !linkAttivazione;
    if (IOS_BROWSER && linkAttivazione) $('hIphone').open = true;
  }
  mostraIphone();

  // suggerisce il nome del dispositivo dal modello (Chrome su Android lo dice solo se richiesto)
  function tipoDispositivo() {
    var ua = navigator.userAgent;
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Telefono Android' : 'Tablet Android';
    if (/Windows/.test(ua)) return 'Computer Windows';
    if (/Macintosh/.test(ua)) return 'Mac';
    return 'Computer';
  }
  function nomeModello(m) {
    m = String(m || '').trim();
    var s = { 'SM-S': 'Samsung Galaxy S', 'SM-G': 'Samsung Galaxy', 'SM-A': 'Samsung Galaxy A', 'SM-M': 'Samsung Galaxy M',
      'SM-F': 'Samsung Galaxy Z', 'SM-N': 'Samsung Galaxy Note', 'SM-X': 'Samsung Galaxy Tab', 'SM-T': 'Samsung Galaxy Tab', 'SM-P': 'Samsung Galaxy Tab' };
    var p = m.slice(0, 4).toUpperCase();
    return s[p] ? s[p] + ' (' + m + ')' : m;
  }
  (function suggerisciNome() {
    var base = tipoDispositivo();
    $('lNomeDisp').value = base;
    if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues && /Android/.test(navigator.userAgent)) {
      navigator.userAgentData.getHighEntropyValues(['model']).then(function (v) {
        var mod = nomeModello(v.model);
        if (mod && $('lNomeDisp').value === base) $('lNomeDisp').value = (/Tablet/.test(base) ? 'Tablet ' : 'Telefono ') + mod;
      }).catch(function () {});
    }
  })();
  $('lAvanzate').open = !$('lServer').value;

  function buf2b64(b) { return btoa(String.fromCharCode.apply(null, new Uint8Array(b))); }
  function hashPinLocale(pin, saleB64) {
    var sale = Uint8Array.from(atob(saleB64), function (c) { return c.charCodeAt(0); });
    return crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']).then(function (k) {
      return crypto.subtle.deriveBits({ name: 'PBKDF2', salt: sale, iterations: 210000, hash: 'SHA-256' }, k, 256);
    }).then(buf2b64);
  }

  // il server deve essere quello dell'officina: un link di attivazione falso (con lo script Google di un estraneo)
  // non deve ricevere il PIN. Si confronta l'impronta dell'indirizzo con quella scritta in config.js
  function serverDellOfficina(server) {
    if (!CFG.SERVER_IMPRONTA || /^http:\/\/localhost[:\/]/.test(server)) return Promise.resolve(true);  // localhost: solo laboratorio (online lo blocca la CSP)
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(server)).then(function (h) {
      var hex = Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      return hex === String(CFG.SERVER_IMPRONTA).toLowerCase();
    });
  }
  var ERR_SERVER_ESTRANEO = 'Questo link di attivazione non porta al server dell\'officina Gasparato: non scrivere il PIN e chiedi un nuovo link all\'ufficio';

  $('btnLogin').onclick = function () {
    if (/#attiva=/i.test($('lCodice').value)) usaLinkAttivazione($('lCodice').value);
    var codice = $('lCodice').value.trim().toUpperCase(), pin = $('lPin').value.trim(), server = $('lServer').value.trim();
    $('lErrore').textContent = '';
    if (!codice || !pin) { $('lErrore').textContent = 'Inserisci codice di attivazione e PIN'; return; }
    // come il server: contano solo lettere e numeri (spazi e trattini non importano)
    if (codice.replace(/[^A-Z0-9]/g, '').length !== 16) { $('lErrore').textContent = 'Il codice di attivazione non è scritto giusto: sono 16 lettere e numeri (oppure incolla il link intero)'; return; }
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(server) && !/^http:\/\/localhost[:\/]/.test(server)) { $('lErrore').textContent = "Indirizzo del server mancante o non valido"; return; }
    if (!crypto.subtle) { $('lErrore').textContent = 'Apri l\'app dall\'indirizzo https'; return; }
    if (IOS_BROWSER) {
      var t0 = Date.now();
      if (!confirm('Su iPhone e iPad è meglio attivare l\'app dall\'icona sulla schermata Home (passi qui sopra): nel browser i dati si possono cancellare se l\'app resta chiusa per qualche giorno, e il codice vale una volta sola.\n\nAttivare comunque qui nel browser?')) {
        // risposta "no" immediata = la domanda non si e' vista (browser dentro un'altra app): non attivo qui
        $('lErrore').textContent = Date.now() - t0 < 50 ? 'Apri questa pagina in Safari e attiva l\'app dall\'icona sulla schermata Home (passi qui sopra).'
          : 'Va bene: segui i passi qui sopra per attivare l\'app dall\'icona sulla schermata Home.';
        return;
      }
    }
    $('btnLogin').disabled = true; $('btnLogin').textContent = 'Attivo...';
    var nomeDisp = ($('lNomeDisp').value.trim() || tipoDispositivo()).replace(/[<>]/g, '').slice(0, 50);
    var sale = buf2b64(crypto.getRandomValues(new Uint8Array(16)));
    serverDellOfficina(server).then(function (ok) {
      if (!ok) { var e = new Error(ERR_SERVER_ESTRANEO); e.estraneo = true; throw e; }
      sess = { server: server };
      return api('attiva', { codice: codice, pin: pin, nomeDispositivo: nomeDisp }, 60);
    }).then(function (r) {
      if (!r.ok) throw new Error(r.errore);
      return hashPinLocale(pin, sale).then(function (h) {
        sess = { server: server, dispositivo: r.dispositivo, chiave: r.chiave, sigla: r.tecnico.sigla, nome: r.tecnico.nome, pinSale: sale, pinHash: h };
        localStorage.setItem('vp_sess', JSON.stringify(sess));
        localStorage.removeItem('vp_errpin');
        ultimoNumeroServer = r.ultimoNumero || 0;
        $('lCodice').value = ''; $('lPin').value = '';
        segnaAttivita();
        return ripristinaTenuti(sess.sigla).then(caricaLocale).then(function () {
          avviaSezione();
          sincronizza(true);
          bioPronto = Date.now() + 120000;  // il PIN e' appena stato scritto: l'impronta si attiva con un tocco
          proponiBio();
        });
      });
    }).catch(function (e) {
      sess = null;
      if (e && e.estraneo) $('lPin').value = '';
      $('lErrore').textContent = e.name === 'AbortError' || e instanceof TypeError ? 'Server non raggiungibile: per l\'attivazione serve la connessione' : e.message;
    }).finally(function () { $('btnLogin').disabled = false; $('btnLogin').textContent = 'Attiva'; });
  };

  // blocco dopo inattività: il PIN si controlla sul telefono, funziona anche senza campo
  var MAX_ERR_PIN = 10;
  var bloccata = false;
  function segnaAttivita() { if (!bloccata) localStorage.setItem('vp_attivita', String(Date.now())); }
  function controllaBlocco() {
    if (!sess || !sess.pinHash || bloccata) return;
    var ultima = Number(localStorage.getItem('vp_attivita') || 0);
    // i minuti si decidono nel Foglio (Impostazioni > MinutiPin); senza dati vale config.js
    var minuti = Number(dati && dati.minutiPin) || CFG.MINUTI_BLOCCO || 20;
    if (Date.now() - ultima > minuti * 60000) blocca();
  }
  // manuale = tasto "Esci": in quel caso l'impronta non si chiede da sola subito
  // sotto la pagina di accesso l'app resta irraggiungibile anche con tastiera o lettore dello schermo
  function copriApp(si) { $('barra').inert = si; document.querySelector('main').inert = si; }
  function blocca(manuale) {
    bloccata = true; copriApp(true);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if ($('dlgFirma').open) $('dlgFirma').close();
    if ($('dlgBio').open) { bioSenzaRisposta = true; $('dlgBio').close(); }  // si richiede dopo lo sblocco col PIN
    $('blocco').hidden = false; $('bPin').value = ''; $('bErrore').textContent = '';
    var n = Number(localStorage.getItem('vp_errpin') || 0), bio = bioAttivo();
    $('bTesto').textContent = 'Ciao ' + (sess.nome || '') + ', ' + (bio ? 'entra con ' + conBio() + ' oppure scrivi il tuo PIN' : 'scrivi il tuo PIN per entrare') +
      (n ? ' (tentativi PIN rimasti: ' + (MAX_ERR_PIN - n) + ')' : '');
    $('btnSbloccaBio').hidden = !bio; $('btnSbloccaBio').textContent = 'Accedi con ' + conBio();
    $('btnSblocca').classList.toggle('primario', !bio);
    // con l'impronta attiva non apro la tastiera: l'impronta si chiede da sola (o col tasto grande).
    // Dopo "Esci" niente tastiera e niente impronta subito: chi esce non vuole rientrare
    if (manuale) return;
    if (!bio) setTimeout(function () { $('bPin').focus(); }, 100);
    else setTimeout(provaBioSubito, 300);
  }
  function sbloccaOk() {
    localStorage.removeItem('vp_errpin');
    bloccata = false; $('blocco').hidden = true; copriApp(false); segnaAttivita();
    if (avvisoVersione) { toast(avvisoVersione, 5000); avvisoVersione = ''; }
  }
  function sblocca() {
    var pin = $('bPin').value.trim();
    if (!pin) return;
    $('btnSblocca').disabled = true;
    hashPinLocale(pin, sess.pinSale).then(function (h) {
      if (h === sess.pinHash) { sbloccaOk(); bioPronto = Date.now() + 120000; proponiBio(); return; }
      var n = Number(localStorage.getItem('vp_errpin') || 0) + 1;
      localStorage.setItem('vp_errpin', String(n));
      if (n >= MAX_ERR_PIN) { cancellaTutto('Troppi PIN sbagliati: per sicurezza i dati sono stati cancellati da questo dispositivo. Chiedi un nuovo codice all\'ufficio.', CONSERVA_DOPO_PIN); return; }
      $('bPin').value = '';
      $('bErrore').textContent = 'PIN sbagliato. Tentativi rimasti: ' + (MAX_ERR_PIN - n) + (MAX_ERR_PIN - n <= 3 ? ' (poi i dati vengono cancellati)' : '');
    }).finally(function () { $('btnSblocca').disabled = false; });
  }
  $('btnSblocca').onclick = sblocca;
  // sblocco con impronta / volto / Windows Hello; se non va resta il PIN
  var bioInCorso = false, bioUltimaProva = 0;
  function sbloccoConBio(auto) {
    var btn = $('btnSbloccaBio');
    if (bioInCorso) return;
    bioInCorso = true; btn.disabled = true; $('bErrore').textContent = '';
    verificaBio().then(function () { if (bloccata && sess) sbloccaOk(); }).catch(function (e) {
      // richiesta automatica annullata (o il dispositivo vuole prima un tocco): resta il tasto, senza messaggi
      if (auto && e && e.name === 'NotAllowedError') return;
      $('bErrore').textContent = (e && e.name === 'NotAllowedError' ? 'Annullato o non riconosciuto' : 'Accesso con ' + conBio() + ' non riuscito') + ': riprova oppure scrivi il PIN';
    }).finally(function () { bioInCorso = false; btn.disabled = false; bioUltimaProva = Date.now(); });
  }
  // appena compare il blocco (o si torna sull'app bloccata) l'impronta / il volto / Windows Hello si chiede da solo.
  // Una volta sola: se si annulla, resta il tasto "Accedi con ..." e il PIN (niente richieste a ripetizione)
  function provaBioSubito() {
    if (!bloccata || !sess || !bioAttivo() || document.hidden || bioInCorso || !$('aggObbl').hidden) return;
    if (Date.now() - bioUltimaProva < 4000) return;
    bioUltimaProva = Date.now();
    sbloccoConBio(true);
  }
  // dentro il tocco (l'iPhone lo pretende); se non va resta il PIN
  $('btnSbloccaBio').onclick = function () { sbloccoConBio(false); };
  $('bPin').addEventListener('keydown', function (e) { if (e.key === 'Enter') sblocca(); });
  ['pointerdown', 'keydown', 'input'].forEach(function (ev) { document.addEventListener(ev, segnaAttivita, true); });
  setInterval(controllaBlocco, 20000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { controllaBlocco(); provaBioSubito(); } });

  // Il lavoro non ancora inviato (rapporti firmati, promemoria, interventi non finiti) non si butta:
  // se il dispositivo viene bloccato resta qui, nascosto e non leggibile dall'app, e riparte da solo
  // quando il dispositivo viene riattivato per lo stesso tecnico (serve un nuovo codice dell'ufficio + il PIN).
  var CONSERVA_DOPO_PIN = true;  // anche dopo troppi PIN sbagliati
  function conservaNonInviati(chi) {
    if (!chi || !chi.sigla) return Promise.resolve(0);
    return Promise.all([idb.all('coda'), idb.all('rapporti'), bozzeLocali(), idb.get('kv', 'tenuti')]).then(function (r) {
      var cd = r[0].map(function (c) { var x = Object.assign({}, c); delete x.id; return x; });
      var bz = r[2];
      if (!cd.length && !bz.length) return 0;
      var t = r[3] || {};
      var p = t[chi.sigla] || { coda: [], rapporti: [], bozze: [] };
      p.nome = chi.nome || chi.sigla; p.quando = new Date().toISOString();
      p.coda = p.coda.concat(cd);
      p.rapporti = p.rapporti.concat(r[1].filter(function (x) { return !x.inviato; }));
      p.bozze = p.bozze.concat(bz);
      t[chi.sigla] = p;
      return idb.put('kv', t, 'tenuti').then(function () {
        return cd.filter(function (c) { return c.tipo !== 'annullaBozza'; }).length + bz.length;
      });
    }).catch(function () { return 0; });
  }
  function ripristinaTenuti(sigla) {
    return idb.get('kv', 'tenuti').then(function (t) {
      if (!t) return;
      var p = t[sigla];
      var altri = Object.keys(t).filter(function (k) { return k !== sigla; }).map(function (k) { return t[k].nome || k; });
      var fatto = Promise.resolve();
      if (p) {
        fatto = p.coda.reduce(function (pr, c) { return pr.then(function () { return idb.put('coda', c); }); }, Promise.resolve())
          .then(function () { return Promise.all(p.rapporti.map(function (x) { return idb.put('rapporti', x); })); })
          .then(function () { return Promise.all(p.bozze.map(function (b) { return idb.put('kv', b, chiaveBozza(b.id)); })); })
          .then(function () { delete t[sigla]; return Object.keys(t).length ? idb.put('kv', t, 'tenuti') : idb.del('kv', 'tenuti'); });
      }
      return fatto.then(function () {
        if (p) alert('Su questo dispositivo c\'era del lavoro non ancora inviato (' + (p.coda.length + p.bozze.length) + ' elementi): è stato ripreso e ora viene inviato.');
        if (altri.length) alert('Su questo dispositivo ci sono dati non ancora inviati di ' + altri.join(', ') + '. Restano salvati e nascosti: partono solo quando il dispositivo viene riattivato per ' + (altri.length === 1 ? 'questo tecnico' : 'questi tecnici') + '.');
      });
    }).catch(function () {});
  }
  // cancella dati, chiave e coda dal dispositivo (con conserva: il lavoro non inviato resta da parte)
  function cancellaTutto(messaggio, conserva) {
    var chi = sess;
    sess = null; bloccata = false;
    if ($('dlgBio').open) $('dlgBio').close();
    var prima = conserva && chi ? Promise.resolve(salvaSubito()).catch(function () {}).then(function () { return conservaNonInviati(chi); }) : Promise.resolve(0);
    return prima.then(function (n) {
      var bio = null; try { bio = JSON.parse(localStorage.getItem('vp_bio') || 'null'); } catch (e) { /* niente */ }
      ['vp_sess', 'vp_errpin', 'vp_attivita', 'vp_bio'].forEach(function (k) { localStorage.removeItem(k); });
      Object.keys(localStorage).forEach(function (k) { if (k.indexOf('vp_num_') === 0 || k.indexOf('vp_firma_chiesta_') === 0 || k.indexOf('vp_bio_chiesto_') === 0) localStorage.removeItem(k); });
      dimenticaChiaveBio(bio); firmaSalvata = null; bioPronto = 0;
      dati = { clienti: [], motori: [], interventi: [], promemoria: [] }; archivio = archivioVuoto(); rapportiLocali = []; rapportiTutti = []; coda = []; form = null;
      localStorage.removeItem('vp_pref'); settore = ''; sessionStorage.removeItem('vp_dove'); sessionStorage.removeItem('vp_bozzaUscita');
      // il lavoro tenuto da parte ("tenuti") non si cancella mai da qui
      return idb.get('kv', 'tenuti').catch(function () { return null; }).then(function (tenuti) {
        return Promise.all(['kv', 'coda', 'rapporti'].map(function (st) { return tx(st, 'readwrite', function (s) { return s.clear(); }); }))
          .then(function () { if (tenuti) return idb.put('kv', tenuti, 'tenuti'); });
      }).catch(function () {}).then(function () {
        $('blocco').hidden = true; copriApp(false); pila = ['login']; mostra('login'); aggiornaStato();
        if (messaggio) $('lErrore').textContent = messaggio + (n ? ' ' + (n === 1 ? 'Un elemento non ancora inviato resta salvato' : n + ' elementi non ancora inviati restano salvati') +
          ' qui: partono da soli quando il dispositivo viene riattivato per ' + (chi.nome || chi.sigla) + '.' : '');
      });
    });
  }
  $('btnEsci').onclick = function () {
    if (coda.length) { alert('Ci sono ' + coda.length + ' elementi non ancora inviati. Collegati a internet prima di disattivare.'); return; }
    if (!confirm('Disattivare questo dispositivo? I dati vengono cancellati da qui e servirà un nuovo codice di attivazione.')) return;
    var btn = this; btn.textContent = 'Disattivo...';
    // prima lo segno disattivato nel Foglio (Attivo = NO), poi cancello tutto dal dispositivo
    api('disattiva', {}, 20).then(function (r) { return r && r.ok; }).catch(function () { return false; }).then(function (ok) {
      btn.textContent = 'Disattiva questo dispositivo';
      return cancellaTutto(ok ? 'Dispositivo disattivato.' : 'Dispositivo disattivato qui. Senza connessione il Foglio non è stato aggiornato: avvisa l\'ufficio di mettere NO nella scheda Dispositivi.');
    });
  };

  /* ---------------- home ---------------- */
  function disegnaHome() {
    if (!sess) return;
    $('hNome').textContent = sess.nome || sess.sigla;
    $('btnLogout').hidden = !sess.pinHash;
    $('hVersione').textContent = 'versione ' + VERSIONE + (dati.aggiornato ? ' · dati del ' + new Date(dati.aggiornato).toLocaleString('it-IT') : '') + ' · impostazioni con l\'ingranaggio in alto';
    var n = coda.length;
    var rifiutati = coda.filter(function (c) { return c.errore; });
    $('hCoda').hidden = !n;
    $('hCoda').innerHTML = esc(n + (n === 1 ? ' elemento salvato sul telefono, verrà inviato' : ' elementi salvati sul telefono, verranno inviati') + ' appena c\'è connessione.') +
      (rifiutati.length ? '<br><b>Attenzione:</b> ' + esc(rifiutati.length === 1 ? '1 non è stato accettato da Google' : rifiutati.length + ' non sono stati accettati da Google') + ' (' +
        rifiutati.map(function (c) { return esc((c.dati && c.dati.commessa ? numLeg(c.dati.commessa) + ': ' : '') + c.errore); }).join('; ') + '). Restano salvati qui: avvisa l\'ufficio.' : '');
    var prom = promemoriaTutti().filter(function (p) { return p._stato !== 'ok'; });
    $('hNumProm').hidden = !prom.length; $('hNumProm').textContent = prom.length;
    $('hScadenze').innerHTML = prom.length ? prom.map(htmlPromemoria).join('') : '<p class="vuoto">Nessun promemoria in scadenza</p>';
    disegnaBozze();
    var ult = interventiTutti().slice(0, 5);
    $('hUltimi').innerHTML = ult.length ? ult.map(htmlIntervento).join('') : '<p class="vuoto">Ancora nessun intervento</p>';
  }

  function disegnaBozze() {
    var sez = S();
    bozzeLocali().then(function (loc) {
      var qui = {};
      var righe = loc.filter(function (b) { return (b.settore || 'P') === sez; }).map(function (b) {
        qui[b.id] = 1;
        return { ID: b.id, Matricola: b.matricola, Cliente: b.cliente, Riassunto: String(b.lavori || '').replace(/\s+/g, ' ').slice(0, 100),
          NumFoto: (b.foto || []).length, Aggiornato: b.agg || '',
          dove: 'su questo dispositivo' + (b.copiaDi ? (b.copiaMotivo === 'conflitto' ? ' · DUE VERSIONI: da confrontare' : b.copiaStato === 'ANNULLATA' ? ' · modifiche rimaste fuori (cancellato altrove)' : ' · modifiche rimaste fuori dal rapporto') : '') };
      });
      (archivio.bozze || []).forEach(function (b) {
        if (b.Stato !== 'APERTA' || (b.Settore || 'P') !== sez || qui[b.ID]) return;
        var altrui = b.Tecnico && b.Tecnico !== sess.sigla;
        righe.push(Object.assign({}, b, { altrui: altrui, dove: altrui ? 'di ' + b.Tecnico + ' (solo lettura)' : (b.Dispositivo ? 'ultima modifica su «' + b.Dispositivo + '»' : 'iniziato su un altro dispositivo') }));
      });
      righe.sort(function (a, b) { return String(b.Aggiornato).localeCompare(String(a.Aggiornato)); });
      $('hBozze').hidden = !righe.length;
      $('hBozzeLista').innerHTML = righe.map(function (b) {
        var quando = b.Aggiornato ? new Date(b.Aggiornato).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        return '<button class="voce bozza" ' + (b.altrui ? 'data-bozza-altrui' : 'data-bozza') + '="' + esc(b.ID) + '"><b>' + esc(b.Matricola || 'Senza ' + ST(sez).chiave.toLowerCase()) + '</b>' + (b.Cliente ? ' · ' + esc(b.Cliente) : '') +
          '<div class="sub">' + esc(b.dove) + (quando ? ' · modificato il ' + esc(quando) : '') + (Number(b.NumFoto) ? ' · ' + esc(b.NumFoto) + ' foto' : '') + '</div>' +
          (b.Riassunto ? '<div class="testo">' + esc(b.Riassunto) + '</div>' : '') + '</button>';
      }).join('');
    });
  }

  function htmlIntervento(i) {
    var stato = annullato(i) ? '<span class="etichetta annullato">ANNULLATO</span>' : i._locale && !i._inviato ? '<span class="etichetta">da inviare</span>' : '';
    return '<button class="voce' + (annullato(i) ? ' annullato' : '') + '" data-commessa="' + esc(i.Commessa) + '"><b>' + esc(numLeg(i.Commessa)) + '</b> · ' + esc(dataIt(i.Data)) + stato +
      '<div class="sub">' + esc(i.Matricola) + ' ' + esc(i.TipoMotore || '') + ' · ' + esc(i.Cliente || '') + (i.OreMotore ? ' · ' + esc(i.OreMotore) + ' ' + ST(S()).unita : '') + '</div>' +
      '<div class="testo">' + esc(String(i.LavoriEseguiti || '').slice(0, 160)) + (String(i.LavoriEseguiti || '').length > 160 ? '...' : '') + '</div></button>';
  }
  function htmlPromemoria(p) {
    return '<div class="voce ' + p._stato + '"><b>' + esc(p.Testo) + '</b>' + (p._locale ? '<span class="etichetta">da inviare</span>' : '') +
      '<div class="sub">' + (p.Matricola ? esc(p.Matricola) + (p._motore && p._motore.Cliente ? ' · ' + esc(p._motore.Cliente) : '') + ' · ' : 'Generale · ') + esc(p._motivi || 'senza scadenza') + '</div>' +
      '<div class="azioni">' + (p.Matricola ? '<button data-motore="' + esc(p.Matricola) + '">Apri ' + ST(S()).oggetto + '</button>' : '') +
      '<button data-chiudi-prom="' + esc(p.ID) + '">Fatto</button></div></div>';
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-vai],[data-commessa],[data-motore],[data-chiudi-prom],[data-cliente],[data-tab],[data-bozza],[data-bozza-altrui]');
    if (!t) return;
    if (t.tagName === 'A') e.preventDefault();
    if (t.dataset.vai) { if (t.dataset.vai === 'nuovo') apriNuovo(); else if (t.dataset.vai === 'home') { pila = ['home']; mostra('home'); } else vai(t.dataset.vai); }
    else if (t.dataset.commessa) apriRapporto(t.dataset.commessa);
    else if (t.dataset.motore) { motoreAperto = t.dataset.motore; vai('motore'); }
    else if (t.dataset.chiudiProm) chiudiPromemoria(t.dataset.chiudiProm);
    else if (t.dataset.cliente) { $('sCerca').value = t.dataset.cliente; tabStorico = 'motori'; disegnaStorico(); }
    else if (t.dataset.tab) { tabStorico = t.dataset.tab; disegnaStorico(); }
    else if (t.dataset.bozza) apriBozzaServer(t.dataset.bozza);
    else if (t.dataset.bozzaAltrui) apriBozzaAltrui(t.dataset.bozzaAltrui);
  });

  /* ---------------- nuovo intervento ---------------- */
  // numeri tenuti da parte dal server per questo dispositivo (validi anche senza internet)
  function numeroPrenotato() {
    var anno = String(new Date().getFullYear());
    var pref = anno + '-' + ST(S()).pref + sess.sigla + '-';
    var usati = {};
    interventiTutti().forEach(function (i) { usati[i.Commessa] = 1; });
    rapportiTutti.forEach(function (r) { usati[r.commessa] = 1; if (r.numeroPrima) usati[r.numeroPrima] = 1; });
    coda.forEach(function (c) { if (c.tipo === 'salvaIntervento') usati[c.dati.commessa] = 1; });
    return (((archivio.numeri || {})[S()]) || []).filter(function (n) { return String(n).indexOf(pref) === 0 && !usati[n]; }).sort()[0] || '';
  }
  function prossimoNumero() {
    var p = numeroPrenotato();
    if (p) return p;
    var anno = String(new Date().getFullYear());
    var pref = anno + '-' + ST(S()).pref + sess.sigla + '-';
    var max = Math.max(Number(localStorage.getItem('vp_num_' + pref)) || 0, ultimoNumeroServer || 0);
    interventiTutti().forEach(function (i) { if (String(i.Commessa).indexOf(pref) === 0) max = Math.max(max, Number(i.Commessa.slice(pref.length)) || 0); });
    return pref + String(max + 1).padStart(4, '0');
  }
  function formVuoto() {
    return { data: oggi(), matricola: '', tipoMotore: '', tipoMacchina: '', rifCliente: '', oreMotore: '', cliente: '', indirizzoCliente: '', lavori: '', noteInterne: '',
      foto: [], fotoNelPdf: true, lat: '', lon: '', precisione: '', luogo: '', firmaTecnico: firmaSalvata ? firmaSalvata.img : '', firmaCliente: '', firmatario: '', id: nuovoId(), settore: S() };
  }
  // ogni "Nuovo intervento" parte vuoto: quelli lasciati a metà restano tra gli "Interventi non finiti"
  function salvaSubito() {
    if (!bozzaTimer || !form) return;
    clearTimeout(bozzaTimer); bozzaTimer = null;
    var f = form; return idb.put('kv', f, chiaveBozza(f.id)).then(pianificaCaricamento);
  }
  function apriNuovo(matricola) {
    salvaSubito();
    form = formVuoto(); moduliNuovi[form.id] = 1;
    if (matricola) applicaMotore(matricola, true);
    vai('nuovo');
    mostraForm();
    rilevaPosizione(true);
    if (matricola) controllaAperti();
  }
  function apriBozzaLocale(b) {
    salvaSubito();
    form = b; if (!form.settore) form.settore = S();
    // ripreso dai non finiti: non è più un modulo appena aperto ("Apri quello già iniziato" non lo butta)
    delete moduliNuovi[form.id];
    $('nAperti').dataset.form = '';
    vai('nuovo'); mostraForm();
    toast('Intervento ripreso: continua da qui');
    // c'è anche su Google: guardo subito se un altro dispositivo l'ha cambiato (se sì e qui non si è ancora scritto, si aggiorna)
    if ((archivio.bozze || []).some(function (x) { return x.ID === form.id; }) && navigator.onLine && Date.now() - ultimaSincro > 10000) sincronizza(false);
  }
  function mostraForm() {
    $('nSimili').hidden = true;
    if ($('nAperti').dataset.form !== form.id) $('nAperti').hidden = true;
    $('nDoppione').hidden = true;
    $('nCommessa').value = form.revisione ? numLeg(form.revisione) : prossimoNumero();
    $('nRevisione').hidden = !form.revisione;
    // senza numeri tenuti da parte (finiti senza internet) il numero è provvisorio: lo dico prima di dare il PDF al cliente
    $('nProvvisorio').hidden = !!form.revisione || !!numeroPrenotato();
    if (form.revisione) $('nRevisione').innerHTML = '<b>Stai rifacendo il rapporto annullato ' + esc(numLeg(form.sostituisce)) + '.</b> ' +
      'Controlla e correggi i dati, poi fai firmare di nuovo' + (form.foto.length ? '.' : ' e rimetti le foto (quelle vecchie restano su Drive).');
    $('nData').value = form.data; $('nMatricola').value = form.matricola; $('nTipo').value = form.tipoMotore;
    $('nMacchina').value = form.tipoMacchina || ''; $('nRifCliente').value = form.rifCliente || '';
    $('nOre').value = form.oreMotore; $('nCliente').value = form.cliente; $('nIndirizzo').value = form.indirizzoCliente;
    $('nLavori').value = form.lavori; $('nNote').value = form.noteInterne; $('nLuogo').value = form.luogo;
    $('nFirmatario').value = form.firmatario; $('nFotoPdf').checked = form.fotoNelPdf !== false;
    $('nErrore').textContent = '';
    disegnaFoto(); disegnaPosizione(); disegnaFirme(); infoMotore(); controllaOre();
    mostraCopia(); mostraAltroDisp();
  }

  /* ---------------- lo stesso intervento su due dispositivi (app 1.34) ---------------- */
  // ultima modifica fatta su un altro dispositivo: se lì è già stato concluso senza internet, il rapporto non è ancora arrivato
  function mostraAltroDisp() {
    var box = $('nAltroDisp');
    var s = form && !form.copiaDi && (archivio.bozze || []).filter(function (x) { return x.ID === form.id && x.Stato === 'APERTA'; })[0];
    if (!s || s.DaQui !== false || !s.Dispositivo) { box.hidden = true; return; }
    box.innerHTML = '<b>Ultima modifica fatta su «' + esc(s.Dispositivo) + '»</b>' + (s.Aggiornato ? ' il ' + esc(quandoBreve(s.Aggiornato)) : '') + '.' +
      '<div class="sub">Se l\'hai già concluso lì ma il rapporto non è ancora arrivato, non salvarlo di nuovo qui: apri l\'app su quel dispositivo con internet, così lo manda.</div>';
    box.hidden = false;
  }
  // il rapporto salvato altrove dallo stesso modulo (per confrontarlo con le modifiche rimaste fuori)
  function rapportoDaBozza(id) {
    var i = interventiTutti().filter(function (x) { return x.IDApp === id && !annullato(x); })[0];
    return i ? { commessa: i.Commessa, data: i.Data, matricola: i.Matricola, tipoMotore: i.TipoMotore, tipoMacchina: i.TipoMacchina, rifCliente: i.RifCliente,
      oreMotore: i.OreMotore, cliente: i.Cliente, indirizzoCliente: i.IndirizzoCliente, lavori: i.LavoriEseguiti, noteInterne: i.NoteInterne,
      firmatario: i.Firmatario, nFoto: Number(i.NumFoto) || 0, daServer: true } : null;
  }
  function differenze(a, o) {
    var st = ST(S()), out = [];
    var t = function (x) { return String(x === undefined || x === null ? '' : x).replace(/\s+/g, ' ').trim(); };
    [['data', 'Data'], ['matricola', st.chiave], ['tipoMotore', st.tipo], ['tipoMacchina', 'Tipo macchina'], ['rifCliente', 'Rif. cliente'],
     ['oreMotore', st.mis], ['cliente', 'Cliente'], ['indirizzoCliente', 'Indirizzo'], ['noteInterne', 'Note interne'], ['firmatario', 'Firma per il cliente']
    ].forEach(function (c) {
      if (o.daServer && c[0] === 'data' && String(o.data).slice(0, 10) === String(a.data).slice(0, 10)) return;
      if (t(a[c[0]]).toUpperCase() !== t(o[c[0]]).toUpperCase())
        out.push(c[1] + ': qui «' + (t(a[c[0]]) || 'vuoto') + '», ' + (o.daServer ? 'nel rapporto' : 'nell\'altra') + ' «' + (t(o[c[0]]) || 'vuoto') + '»');
    });
    var righe = function (x) { return String(x || '').split(/\n+/).map(t).filter(Boolean); };
    var ra = righe(a.lavori), rb = righe(o.lavori), ku = function (x) { return x.toUpperCase(); };
    var ub = rb.map(ku), ua = ra.map(ku);
    var soloA = ra.filter(function (x) { return ub.indexOf(ku(x)) < 0; }), soloB = rb.filter(function (x) { return ua.indexOf(ku(x)) < 0; });
    if (soloA.length) out.push('Lavori solo qui: «' + soloA.join(' / ') + '»');
    if (soloB.length) out.push('Lavori solo ' + (o.daServer ? 'nel rapporto' : 'nell\'altra') + ': «' + soloB.join(' / ') + '»');
    var fa = (a.foto || []).length, fo = o.daServer ? o.nFoto : (o.foto || []).length;
    if (fa !== fo) out.push('Foto: ' + fa + ' qui, ' + fo + (o.daServer ? ' nel rapporto' : ' nell\'altra'));
    if (!o.daServer && !!a.firmaCliente !== !!o.firmaCliente) out.push('Firma del cliente: ' + (a.firmaCliente ? 'c\'è qui, non nell\'altra' : 'c\'è nell\'altra, non qui'));
    return out;
  }
  function mostraCopia() {
    var box = $('nCopia');
    if (!form || !form.copiaDi) { box.hidden = true; return; }
    var f = form, conf = f.copiaMotivo === 'conflitto';
    (conf ? idb.get('kv', chiaveBozza(f.copiaDi)) : Promise.resolve(rapportoDaBozza(f.copiaDi))).then(function (o) {
      if (form !== f) return;
      var diff = o ? differenze(f, o) : [];
      box.innerHTML = (conf
        ? '<b>Due versioni dello stesso intervento.</b> Mentre lo cambiavi qui, è stato cambiato anche su ' + (f.copiaDa ? '«' + esc(f.copiaDa) + '»' : 'un altro dispositivo') +
          '. Questa è la versione di questo dispositivo; l\'altra è tra gli «Interventi non finiti».'
        : f.copiaStato === 'ANNULLATA'
          ? '<b>Modifiche rimaste fuori.</b> Questo intervento è stato cancellato su un altro dispositivo, ma qui c\'erano modifiche che lì non si vedevano.'
          : '<b>Modifiche rimaste fuori dal rapporto.</b> Questo intervento è già stato ' + (o ? 'salvato come rapporto ' + esc(numLeg(o.commessa)) : (f.copiaStato === 'SALVATA' ? 'salvato' : 'salvato o cancellato')) +
            ' su un altro dispositivo, ma qui c\'erano modifiche che non sono nel rapporto.') +
        (o ? (diff.length ? '<div class="sub">Differenze:</div><ul class="diff">' + diff.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'
                          : '<div class="sub">Nessuna differenza nei dati principali.</div>')
           : '<div class="sub">' + (conf ? 'L\'altra versione non è su questo dispositivo: con internet compare tra gli «Interventi non finiti».'
                 : f.copiaStato === 'ANNULLATA' ? 'Non c\'è nessun rapporto: l\'intervento originale è stato cancellato.'
                 : 'Il rapporto non è ancora su questo dispositivo: con internet lo trovi nello storico.') + '</div>') +
        (conf && f.copiaSu && f.copiaSu !== sess.dispositivo
          ? '<div class="sub">Questa copia è nata su un altro dispositivo: la scelta si fa lì. Se non serve, cancellala con «Annulla».</div>'
          : conf
          ? '<div class="azioni"><button type="button" data-copia="questa">Tieni questa versione (cancella l\'altra)</button>' +
            '<button type="button" data-copia="altra">Tieni l\'altra versione (cancella questa)</button></div>'
          : '<div class="sub">' + (f.copiaStato === 'ANNULLATA' ? 'Se l\'intervento va fatto, tocca «È un altro intervento: tienilo».'
                                  : 'Se queste modifiche servono, apri il rapporto, tocca «Annulla e rifai questo rapporto» e aggiungile lì. Poi cancella questo modulo.') + '</div>' +
            '<div class="azioni"><button type="button" data-copia="cancella">Cancella queste modifiche</button>' +
            '<button type="button" data-copia="tieni">È un altro intervento: tienilo</button></div>');
      box.hidden = false;
      box.onclick = function (e) {
        var bt = e.target.closest('button'); if (!bt || form !== f) return;
        sceltaCopia(f, bt.dataset.copia, o);
      };
    });
  }
  // annullo di un intervento non finito da mandare a Google, con la versione da cui si è partiti (base, dalla 1.34):
  // se intanto un altro dispositivo aveva mandato modifiche più nuove, Google le tiene da parte e quel dispositivo chiede
  function annulloInCoda(b) {
    return { tipo: 'annullaBozza', dati: { id: b.id, base: b.serverAgg || '' }, creato: new Date().toISOString() };
  }
  function togliBozza(b) {
    // cancella un intervento non finito qui e anche su Google, in UNA operazione (cancellazione e annullo in coda).
    // L'annullo parte sempre, come con il tasto Annulla: se un invio è ancora in viaggio o la risposta si è persa,
    // Google lo rifiuta quando arriva e l'intervento non ricompare (se a Google non c'è, resta solo un segno)
    return txPiu(['kv', 'coda'], function (s) {
      s.kv.delete(chiaveBozza(b.id));
      s.coda.put(annulloInCoda(b));
    });
  }
  function senzaCopia(b) {
    ['copiaDi', 'copiaMotivo', 'copiaDa', 'copiaIl', 'copiaSu', 'copiaStato'].forEach(function (x) { delete b[x]; });
    return b;
  }
  function sceltaCopia(f, cosa, o) {
    var via = function () { clearTimeout(bozzaTimer); bozzaTimer = null; form = null; };
    // se qualcosa non riesce si torna alla pagina iniziale (il modulo non resta a metà): la copia è ancora lì
    var errore = function () {
      toast('Non sono riuscito a completare la scelta: riprova', 6000);
      if (!form) { pila = ['home']; mostra('home'); }
    };
    if (cosa === 'questa') {
      if (!confirm('Tenere questa versione e cancellare l\'altra?')) return;
      // questa versione torna a essere l'intervento originale (stesso codice): si manda partendo dalla versione
      // confrontata, così se intanto l'altro dispositivo l'ha cambiata ancora il server non sovrascrive (nuovo confronto)
      via();
      // prima la copia si salva com'è adesso (con quello che si era appena scritto): se qualcosa non riesce non si perde
      idb.put('kv', f, chiaveBozza(f.id)).then(function () { return idb.get('kv', chiaveBozza(f.copiaDi)); }).then(function (orig) {
        var ok = orig && orig.id === f.copiaDi;
        var n = senzaCopia(Object.assign({}, f, { id: f.copiaDi, agg: new Date().toISOString(), serverAgg: ok ? orig.serverAgg || '' : '' }));
        // se l'originale era a sua volta una copia (copia di una copia), resta una copia da decidere come prima
        if (ok && orig.copiaDi) ['copiaDi', 'copiaMotivo', 'copiaDa', 'copiaIl', 'copiaSu', 'copiaStato'].forEach(function (x) { if (x in orig) n[x] = orig[x]; });
        delete n.caricataAgg; delete n.fotoSig;
        // in UNA operazione: questa versione prende il posto dell'originale, la copia sparisce e il suo annullo va in coda
        // (sempre: se un invio della copia è ancora in viaggio, Google lo rifiuta quando arriva)
        return txPiu(['kv', 'coda'], function (s) {
          s.kv.put(n, chiaveBozza(n.id));
          s.kv.delete(chiaveBozza(f.id));
          s.coda.put(annulloInCoda(f));
        }).catch(function (e) {
          // l'operazione non è riuscita (niente è cambiato): la copia resta, con quello che si era appena scritto
          return idb.put('kv', f, chiaveBozza(f.id)).catch(function () {}).then(function () { throw e; });
        }).then(function () {
          form = n; delete moduliNuovi[f.id];
          if (vistaAttuale() === 'nuovo') mostraForm();
          toast('Tenuta questa versione: l\'altra è stata cancellata', 4000);
          caricaBozze().then(function () { sincronizza(false); });
        });
      }).catch(errore);
    } else if (cosa === 'altra') {
      if (!confirm('Tenere l\'altra versione e cancellare questa?')) return;
      via();
      togliBozza(f).then(function () { return idb.get('kv', chiaveBozza(f.copiaDi)); }).then(function (b) {
        sincronizza(false);
        if (bozzaUtile(b)) { apriBozzaLocale(b); toast('Ora stai lavorando sull\'altra versione', 4000); }
        else { indietro(); apriBozzaServer(f.copiaDi); }
      }).catch(errore);
    } else if (cosa === 'cancella') {
      if (!confirm('Cancellare queste modifiche? ' + (o ? 'Il rapporto ' + numLeg(o.commessa) + ' resta com\'è.' : ''))) return;
      via();
      togliBozza(f).then(function () { sincronizza(false); }).catch(errore);
      indietro();
    } else if (cosa === 'tieni') {
      // è un altro intervento: diventa un modulo normale. Se l'originale è diventato un rapporto, la firma del cliente
      // va rifatta (era per quel rapporto); se l'originale è stato cancellato, questo è l'unico e la firma resta
      var annullato = f.copiaStato === 'ANNULLATA';
      senzaCopia(f);
      var firma = !!f.firmaCliente && !annullato;
      if (firma) f.firmaCliente = '';
      salvaBozza(); mostraForm();
      toast(firma ? 'Ora è un intervento a parte. La firma del cliente va rifatta.' : 'Ora è un intervento a parte.', 6000);
    }
  }
  var bozzaTimer;
  var salvandoId = '';  // intervento che si sta salvando come rapporto in questo momento (app 1.34)
  // ogni intervento non finito sta sul dispositivo con la sua chiave: bozza:<id>
  function chiaveBozza(id) { return 'bozza:' + id; }
  function salvaBozza() {
    clearTimeout(bozzaTimer); bozzaTimer = null;
    if (!form) return;
    form.agg = new Date().toISOString(); if (!form.id) form.id = nuovoId(); if (!form.settore) form.settore = S();
    var f = form;
    bozzaTimer = setTimeout(function () { bozzaTimer = null; idb.put('kv', f, chiaveBozza(f.id)).then(pianificaCaricamento); }, 600);
  }
  // elenco delle bozze sul dispositivo (le vecchie "bozza" e "bozzaT" della versione 1.4 diventano bozza:<id>)
  function bozzeLocali() {
    return idb.chiavi('kv').then(function (ch) {
      var vecchie = ch.filter(function (k) { return k === 'bozza' || k === 'bozzaT'; });
      return Promise.all(vecchie.map(function (k) {
        return idb.get('kv', k).then(function (b) {
          var via = idb.del('kv', k);
          if (!bozzaUtile(b)) return via;
          if (!b.id) b.id = nuovoId();
          if (!b.settore) b.settore = k === 'bozzaT' ? 'T' : 'P';
          return via.then(function () { return idb.put('kv', b, chiaveBozza(b.id)); });
        });
      })).then(function () { return vecchie.length ? idb.chiavi('kv') : ch; });
    }).then(function (ch) {
      return Promise.all(ch.filter(function (k) { return String(k).indexOf('bozza:') === 0; }).map(function (k) { return idb.get('kv', k); }));
    }).then(function (l) { return l.filter(bozzaUtile); });
  }

  /* ---------------- bozze su Google: iniziare sul telefono e finire sul PC ---------------- */
  // la bozza resta sempre anche sul dispositivo; quando c'è campo ne mando una copia a Google
  // (solo per lo stesso tecnico). Le foto si rimandano solo se sono cambiate.
  function nuovoId() {
    return Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(12)), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function bozzaUtile(b) { return !!(b && (b.matricola || b.lavori || (b.foto && b.foto.length))); }
  function firmaFoto(b) { return (b.foto || []).length + ':' + (b.foto || []).map(function (f) { return String(f.d || '').length; }).join(','); }
  var caricaTimer, caricoInCorso = null, riprovaTra = 0, ancoraUnGiro = false;
  function pianificaCaricamento(ms) { clearTimeout(caricaTimer); caricaTimer = setTimeout(caricaBozze, typeof ms === 'number' ? ms : 15000); }
  function caricaBozze() {
    if (!sess || !navigator.onLine) return Promise.resolve();
    // un giro e' gia' in corso: le bozze nate dopo il suo inizio partono con un altro giro subito dopo (dalla 1.37)
    if (caricoInCorso) { ancoraUnGiro = true; return caricoInCorso; }
    clearTimeout(caricaTimer); ancoraUnGiro = false;
    caricoInCorso = bozzeLocali().then(function (l) {
      return l.reduce(function (p, b) { return p.then(function () { return caricaBozza(chiaveBozza(b.id), false); }); }, Promise.resolve());
    })
      .catch(function () { /* senza campo riprovo alla prossima sincronizzazione */ })
      .then(function () {
        caricoInCorso = null;
        // Google ha chiesto di riprovare: il prossimo giro parte da solo (anche se questo giro è durato più di un minuto)
        if (riprovaTra) { var ms = riprovaTra; riprovaTra = 0; ancoraUnGiro = false; pianificaCaricamento(ms); }
        else if (ancoraUnGiro) { ancoraUnGiro = false; pianificaCaricamento(1000); }
      });
    return caricoInCorso;
  }
  function metaBozza(b, agg, sig, serverAgg) { b.caricataAgg = agg; b.fotoSig = sig; b.serverAgg = serverAgg; }
  function caricaBozza(k, conFoto) {
    return idb.get('kv', k).then(function (b) {
      if (!bozzaUtile(b) || !b.id || !b.agg || b.caricataAgg === b.agg || salvandoId === b.id) return;
      var sig = firmaFoto(b), invariate = !conFoto && b.fotoSig === sig;
      var d = Object.assign({}, b);
      delete d.caricataAgg; delete d.fotoSig; delete d.serverAgg;
      if (invariate) d.foto = [];
      // base = versione del server da cui sono partite queste modifiche (dalla 1.34): se intanto un altro dispositivo
      // ha salvato, il server non sovrascrive e risponde "conflitto"
      return api('salvaBozza', { bozza: { id: b.id, settore: b.settore === 'T' ? 'T' : 'P', dati: d, fotoInvariate: invariate, base: b.serverAgg || '' } }, invariate ? 40 : 180).then(function (r) {
        if (r && r.servonoFoto) return caricaBozza(k, true);
        // Google momentaneamente occupato (dalla 1.27): non ha scritto niente, riprovo tra un minuto
        if (r && r.riprova) { riprovaTra = 60000; return; }
        // si sta salvando proprio adesso come rapporto: decide il rapporto (Google segna le modifiche rimaste fuori)
        if (salvandoId === b.id && r && (r.chiusa || r.conflitto)) return;
        // qui c'erano modifiche non ancora arrivate: non si buttano, diventano una copia da confrontare
        if (r && r.chiusa) return dividiBozza(k, b.id, 'chiusa', { stato: r.stato });
        if (r && r.conflitto) return dividiBozza(k, b.id, 'conflitto', { da: r.dispositivo });
        if (!r || !r.ok) return;
        if (form && form.id === b.id) metaBozza(form, b.agg, sig, r.aggiornato);
        segnaBozzaQui(b.id, r.aggiornato);
        // lettura e scrittura in un'operazione sola (dalla 1.37): una modifica salvata in mezzo non si perde
        return tx('kv', 'readwrite', function (st) {
          var g = st.get(k);
          g.onsuccess = function () {
            var cur = g.result;
            if (!cur || cur.id !== b.id) return;
            metaBozza(cur, b.agg, sig, r.aggiornato);
            st.put(cur, k);
          };
        });
      });
    });
  }
  // l'intervento è stato salvato o annullato su un altro dispositivo: qui si toglie, ma se qui ci sono modifiche
  // non ancora arrivate a Google diventano una copia (la decisione si prende dentro dividiBozza, in un'operazione sola)
  function scartaBozzaLocale(k, id, msg, stato) {
    return dividiBozza(k, id, 'chiusa', { stato: stato || '', msg: msg });
  }
  // dopo una divisione per conflitto la versione dell'altro dispositivo non è arrivata: tolgo l'originale di qui
  // (le sue modifiche sono nella copia) solo se è ancora quello segnato come già mandato e non è aperto
  function togliSeGiaInviata(k, id) {
    return tx('kv', 'readwrite', function (st) {
      var g = st.get(k);
      g.onsuccess = function () {
        var cur = g.result;
        if (cur && cur.id === id && cur.caricataAgg === cur.agg && !(form && form.id === id)) st.delete(k);
      };
    });
  }
  // le modifiche fatte qui non possono più andare nella bozza originale: è stata cambiata anche su un altro dispositivo
  // (conflitto) oppure è già stata salvata o annullata altrove (chiusa). Diventano un intervento non finito a parte,
  // con l'elenco delle differenze: niente si perde e il tecnico sceglie quale versione tenere (app 1.34)
  function dividiBozza(k, id, motivo, info) {
    info = info || {};
    var c = null, cur = null, prima = null, aperto = false, scartata = false;
    // controllo e divisione in UNA operazione: due avvisi quasi insieme (invio e sincronizzazione) non fanno due copie,
    // e il modulo aperto passa alla copia nello stesso istante in cui la copia nasce (nessun tasto perso in mezzo)
    return tx('kv', 'readwrite', function (st) {
      var g = st.get(k);
      g.onsuccess = function () {
        cur = g.result;
        if (!cur || cur.id !== id) return;
        aperto = !!(form && form.id === id);
        var base = aperto ? form : cur;
        // tutto quello che c'è qui è già arrivato a Google?
        var inviate = cur.caricataAgg === cur.agg && (!aperto || (!bozzaTimer && form.caricataAgg === form.agg && form.agg === cur.agg));
        // conflitto già diviso (l'originale non ha più niente da mandare): niente seconda copia
        if (motivo === 'conflitto' && inviate) return;
        // chiusa altrove e qui niente di nuovo (e Google non ha tenuto da parte modifiche di qui): si toglie e basta
        if (motivo === 'chiusa' && ((inviate && !info.fuori) || !bozzaUtile(base))) { st.delete(k); scartata = true; return; }
        if (aperto) { clearTimeout(bozzaTimer); bozzaTimer = null; }
        var srv = (archivio.bozze || []).filter(function (x) { return x.ID === id; })[0] || {};
        var ora = new Date().toISOString();
        c = Object.assign({}, base, { id: nuovoId(), agg: ora, copiaDi: id, copiaMotivo: motivo, copiaIl: ora, copiaSu: sess.dispositivo || '',
          copiaDa: motivo === 'conflitto' ? info.da || srv.Dispositivo || '' : '', copiaStato: motivo === 'chiusa' ? info.stato || srv.Stato || '' : '' });
        delete c.caricataAgg; delete c.fotoSig; delete c.serverAgg;
        // la copia entra e l'originale non ha più niente da mandare (chiusa: sparisce). Se l'app si chiude qui,
        // al prossimo giro l'originale si aggiorna da Google e la divisione non si ripete
        st.put(c, chiaveBozza(c.id));
        if (motivo === 'conflitto') st.put(Object.assign({}, cur, { caricataAgg: cur.agg }), k); else st.delete(k);
        if (aperto) { prima = form; form = c; delete moduliNuovi[id]; }
      };
    }).catch(function (e) {
      // la memoria del dispositivo non ha accettato la divisione: il modulo resta quello di prima
      if (c && form === c) { form = prima; salvaBozza(); }
      throw e;
    }).then(function () {
      if (scartata) {
        if (form && form.id === id) { form = null; if (vistaAttuale() === 'nuovo') { pila = ['home']; mostra('home'); } }
        if (info.msg) toast(info.msg, 5000);
        return;
      }
      if (!c) return;
      if (aperto) $('nAltroDisp').hidden = true;
      return Promise.resolve(motivo === 'conflitto' ? scaricaBozza(k, id, false, cur.settore).catch(function () { return togliSeGiaInviata(k, id); }) : null).then(function () {
        pianificaCaricamento();
        if (aperto && form === c) mostraCopia();
        if (vistaAttuale() === 'home') disegnaBozze();
        toast(motivo === 'conflitto'
          ? 'Questo intervento è stato cambiato anche su un altro dispositivo: ora ci sono due versioni tra gli «Interventi non finiti». Aprine una e scegli quale tenere.'
          : 'Questo intervento è già stato salvato o annullato su un altro dispositivo, ma qui c\'erano modifiche che non erano arrivate: le trovi tra gli «Interventi non finiti».', 9000);
      });
    });
  }
  // dopo un invio riuscito: l'ultima modifica sul server ora è di questo dispositivo
  function segnaBozzaQui(id, agg) {
    (archivio.bozze || []).forEach(function (x) { if (x.ID === id) { x.DaQui = true; if (agg) x.Aggiornato = agg; } });
  }
  // il modulo aperto (o la sua copia sul dispositivo) ha modifiche che il server non ha ancora
  function modificheQui(b) {
    var loc = form && form.id === b.id ? form : b;
    return !!(loc.agg && loc.caricataAgg !== loc.agg) || !!(form && form.id === b.id && bozzaTimer);
  }
  // dopo la sincronizzazione: tolgo le bozze già finite altrove e prendo quelle cambiate su un altro dispositivo
  function controllaBozze() {
    var server = {};
    (archivio.bozze || []).forEach(function (x) { server[x.ID] = x; });
    return bozzeLocali().then(function (l) {
      return l.reduce(function (p, b) {
        return p.then(function () {
          var s = server[b.id], k = chiaveBozza(b.id);
          if (!s || salvandoId === b.id) return;
          var qui = modificheQui(b);
          // chiusa altrove: le modifiche di qui non ancora arrivate, o arrivate ma rimaste fuori dal rapporto
          // (Google le ha tenute da parte: l'ultima versione era di questo dispositivo), diventano una copia
          if (s.Stato !== 'APERTA') return dividiBozza(k, b.id, 'chiusa', { stato: s.Stato, fuori: !!(s.ModificheFuori && s.DaQui),
            msg: 'Un intervento non finito è stato salvato o annullato su un altro dispositivo' });
          // le modifiche di qui partono al prossimo invio: se il server ha intanto una versione più nuova, sarà un conflitto
          if (s.Aggiornato > (b.serverAgg || '') && !qui) return scaricaBozza(k, b.id, true, s.Settore);
        });
      }, Promise.resolve());
    }).catch(function () {});
  }
  function scaricaBozza(k, id, soloSeAperta, settoreServer) {
    var esisteva = false;
    return idb.get('kv', k).then(function (p) {
      esisteva = !!(p && p.id === id);
      return api('leggiBozza', { id: id }, 120);
    }).then(function (r) {
      if (salvandoId === id) return null;
      if (!r.ok) { if (r.chiusa) return scartaBozzaLocale(k, id, '', r.stato).then(function () { return null; }); throw new Error(r.errore || 'Bozza non disponibile'); }
      var n = r.bozza; n.id = id; if (!n.agg) n.agg = r.aggiornato; if (!n.settore) n.settore = settoreServer === 'T' ? 'T' : (settoreServer || S());
      metaBozza(n, n.agg, firmaFoto(n), r.aggiornato);
      // il modulo aperto si sostituisce solo se intanto non si è scritto niente (altrimenti al prossimo invio è un conflitto)
      var aperto = !!(form && form.id === id);
      var fermo = aperto && !bozzaTimer && (!form.agg || form.agg === form.caricataAgg);
      if (aperto && !fermo) return form;
      // sul dispositivo si scrive solo se la copia di qui non ha modifiche da mandare e non è stata cancellata
      // intanto (controllo e scrittura insieme); altrimenti resta quella di qui
      var tenuta, ridisegna = false;
      return tx('kv', 'readwrite', function (st) {
        var g = st.get(k);
        g.onsuccess = function () {
          var cur = g.result, c = cur && cur.id === id ? cur : null;
          if (c && c.agg && c.caricataAgg !== c.agg) { tenuta = c; return; }
          if (!c && esisteva) { tenuta = null; return; }
          st.put(n, k);
          // il modulo aperto: ricontrollo adesso che intanto non si sia scritto niente
          var ancoraFermo = !!(form && form.id === id) && !bozzaTimer && (!form.agg || form.agg === form.caricataAgg);
          if (!ancoraFermo) return;
          // il modulo aperto prende la versione nuova e si ridisegna (lo schermo non deve mostrare valori vecchi)
          form = n; ridisegna = vistaAttuale() === 'nuovo';
        };
      }).then(function () {
        if (ridisegna && form === n) { mostraForm(); toast('Bozza aggiornata con le modifiche fatte sull\'altro dispositivo'); }
        return tenuta === undefined ? n : tenuta;
      });
    });
  }
  function apriBozzaServer(id) {
    idb.get('kv', chiaveBozza(id)).then(function (loc) {
      if (bozzaUtile(loc)) return apriBozzaLocale(loc);
      if (!navigator.onLine) { toast('Per aprire un intervento iniziato su un altro dispositivo serve la connessione'); return; }
      toast('Apro l\'intervento...', 8000);
      var srv = (archivio.bozze || []).filter(function (b) { return b.ID === id; })[0];
      return scaricaBozza(chiaveBozza(id), id, false, srv && srv.Settore).then(function (n) {
        if (!n) { toast('Questo intervento è già stato salvato o annullato'); return sincronizza(false); }
        apriBozzaLocale(n);
      });
    }).catch(function (e) { toast(e.name === 'AbortError' ? 'Connessione troppo lenta, riprova' : e.message, 5000); });
  }

  // intervento non finito di un altro tecnico: lo vede chi è supervisore, solo in lettura
  function apriBozzaAltrui(id) {
    if (!navigator.onLine) { toast('Per vedere gli interventi degli altri tecnici serve la connessione'); return; }
    var srv = (archivio.bozze || []).filter(function (b) { return b.ID === id; })[0] || {};
    toast('Apro l\'intervento...', 8000);
    api('leggiBozza', { id: id }, 90).then(function (r) {
      if (!r.ok) { toast(r.chiusa ? 'Questo intervento è già stato salvato o annullato' : (r.errore || 'Intervento non trovato'), 5000); return sincronizza(false); }
      $('toast').hidden = true;
      var b = r.bozza, st = ST(S()), foto = b.foto || [];
      rapportoAperto = null; rapportoLocale = null;
      vai('rapporto');
      $('rStato').classList.remove('annullato'); $('btnAnnullaRifai').hidden = true; $('rAnnullaInfo').hidden = true;
      $('titolo').textContent = 'Non finito';
      $('rTitolo').textContent = 'Intervento non finito di ' + (srv.Tecnico || '');
      $('rStato').textContent = 'Non ancora salvato: lo può completare solo il tecnico che l\'ha iniziato. Ultima modifica: ' +
        (r.aggiornato ? new Date(r.aggiornato).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-') + '.';
      $('rDettaglio').innerHTML = '<dl>' +
        '<dt>Data</dt><dd>' + esc(dataIt(b.data)) + '</dd>' +
        '<dt>Tecnico</dt><dd>' + esc(srv.Tecnico || '') + '</dd>' +
        '<dt>' + st.chiave + '</dt><dd>' + esc(b.matricola) + '</dd>' +
        '<dt>' + st.tipo + '</dt><dd>' + esc(b.tipoMotore) + '</dd>' +
        (S() !== 'T' && (b.tipoMacchina || b.rifCliente) ? '<dt>Macchina</dt><dd>' + esc(testoMacchina(b.tipoMacchina, b.rifCliente)) + '</dd>' : '') +
        '<dt>' + st.mis + '</dt><dd>' + esc(b.oreMotore) + '</dd>' +
        '<dt>Cliente</dt><dd>' + esc(b.cliente) + '<br>' + esc(b.indirizzoCliente) + '</dd>' +
        '<dt>Luogo</dt><dd>' + esc(b.luogo) + '</dd>' +
        '<dt>Lavori</dt><dd>' + esc(b.lavori) + '</dd>' +
        (b.noteInterne ? '<dt>Note interne</dt><dd class="nota-interna">' + esc(b.noteInterne) + '</dd>' : '') +
        '<dt>Firme</dt><dd>Tecnico: ' + (b.firmaTecnico ? 'sì' : 'no') + ' · Cliente: ' + (b.firmaCliente ? 'sì' : 'no') + '</dd>' +
        '<dt>Foto</dt><dd>' + foto.length + '</dd>' +
        '</dl>' +
        '<div class="griglia-foto">' + foto.map(function (f) {
          var d = String(f && f.d || f || '');
          return /^data:image\/(jpeg|png|webp);base64,/.test(d) ? '<div><img src="' + esc(d) + '" alt=""></div>' : '';
        }).join('') + '</div>';
      $('rAzioni').hidden = true; $('rLinkPdf').hidden = true;
    }).catch(function (e) { toast(e.name === 'AbortError' ? 'Connessione troppo lenta, riprova' : e.message, 5000); });
  }

  var CAMPI = { nData: 'data', nMatricola: 'matricola', nTipo: 'tipoMotore', nMacchina: 'tipoMacchina', nRifCliente: 'rifCliente', nOre: 'oreMotore', nCliente: 'cliente', nIndirizzo: 'indirizzoCliente', nLavori: 'lavori', nNote: 'noteInterne', nLuogo: 'luogo', nFirmatario: 'firmatario' };
  Object.keys(CAMPI).forEach(function (id) {
    $(id).addEventListener('input', function () { if (!form) return; form[CAMPI[id]] = this.value; salvaBozza(); });
  });
  $('nFotoPdf').onchange = function () { form.fotoNelPdf = this.checked; salvaBozza(); };
  $('nMatricola').addEventListener('change', function () { applicaMotore(this.value, false); mostraForm(); salvaBozza(); controllaAperti(); });
  $('nOre').addEventListener('input', controllaOre);
  $('nCliente').addEventListener('change', function () {
    var c = clientiTutti().filter(function (x) { return normT(x.RagioneSociale) === normT(form.cliente); })[0];
    if (c) { form.cliente = c.RagioneSociale; if (c.Indirizzo) form.indirizzoCliente = c.Indirizzo; mostraForm(); salvaBozza(); }
    controllaSimili();
  });
  // compila in automatico tipo motore e cliente dal database
  function applicaMotore(matricola, forza) {
    form.matricola = normM(matricola);
    var m = motoriTutti().filter(function (x) { return x.Matricola === form.matricola; })[0];
    // tipo macchina e rif. cliente messi in automatico (e non toccati dal tecnico) cambiano col motore:
    // con un'altra matricola non deve restare la macchina del motore scelto prima
    var prima = form.autoMacchina || {}, auto = {};
    ['tipoMacchina', 'rifCliente'].forEach(function (k) {
      var nuovo = m ? (k === 'tipoMacchina' ? m.TipoMacchina : m.RifCliente) || '' : '';
      if (forza || !form[k] || form[k] === prima[k]) { form[k] = nuovo; auto[k] = nuovo; }
    });
    form.autoMacchina = auto;
    if (!m) return;
    if (forza || !form.tipoMotore) form.tipoMotore = m.TipoMotore || '';
    if (forza || !form.cliente) { form.cliente = m.Cliente || ''; form.indirizzoCliente = m.Indirizzo || ''; }
  }
  function infoMotore() {
    var box = $('nInfoMotore');
    var k = normM(form.matricola);
    var m = k && motoriTutti().filter(function (x) { return x.Matricola === k; })[0];
    var st = ST(S());
    if (!m) { box.hidden = !k; box.textContent = k ? st.Oggetto + ' nuovo: verrà aggiunto al database' : ''; return; }
    var n = interventiTutti().filter(function (i) { return normM(i.Matricola) === k && !annullato(i); }).length;
    var pr = promemoriaTutti().filter(function (p) { return normM(p.Matricola) === k; });
    box.hidden = false;
    box.innerHTML = st.Oggetto + ' conosciuto: ' + n + ' interventi, ultimo il ' + esc(dataIt(m.UltimoIntervento)) + (m.UltimeOre ? ' a ' + esc(m.UltimeOre) + ' ' + st.unita : '') +
      (pr.length ? '<br><b>Promemoria:</b> ' + pr.map(function (p) { return esc(p.Testo) + ' (' + esc(p._motivi || 'senza scadenza') + ')'; }).join('; ') : '');
  }

  // ore motore / km piu' bassi dell'ultima volta: solo un avviso, il rapporto si salva lo stesso
  function numeroMis(v) {
    var t = String(v == null ? '' : v).replace(/\s/g, '');
    if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    t = t.replace(',', '.');
    return t === '' ? NaN : Number(t);
  }
  function controllaOre() {
    var box = $('nAvvisoOre');
    if (!form) { box.hidden = true; return; }
    var k = normM(form.matricola), v = numeroMis(form.oreMotore), st = ST(S());
    if (!k || isNaN(v)) { box.hidden = true; return; }
    var max = NaN, quando = '';
    interventiTutti().forEach(function (i) {
      if (normM(i.Matricola) !== k || i.Commessa === form.commessa || annullato(i) || (form.sostituisce && i.Commessa === form.sostituisce)) return;
      var n = numeroMis(i.OreMotore);
      if (!isNaN(n) && !(n <= max)) { max = n; quando = i.Data; }
    });
    var m = motoriTutti().filter(function (x) { return x.Matricola === k; })[0];
    var nm = m ? numeroMis(m.UltimeOre) : NaN;
    if (!isNaN(nm) && !(nm <= max)) { max = nm; quando = ''; }
    if (isNaN(max) || v >= max) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<b>Attenzione:</b> ' + esc(st.mis.toLowerCase()) + ' non in sequenza. Hai scritto <b>' + esc(form.oreMotore) + '</b>, ma l\'ultima volta erano <b>' + esc(String(max)) + ' ' + esc(st.unita) + '</b>' +
      (quando ? ' (intervento del ' + esc(dataIt(quando)) + ')' : '') + '. Controlla il valore: puoi salvare lo stesso.';
  }

  // foto: ridotte a 1600 px per non riempire il telefono e inviare in fretta
  function aggiungiFoto(files) {
    var lista = Array.prototype.slice.call(files || []);
    var seq = Promise.resolve();
    lista.forEach(function (f) {
      seq = seq.then(function () { return comprimi(f); }).then(function (img) { form.foto.push(img); disegnaFoto(); salvaBozza(); })
        .catch(function () { toast('Foto non leggibile: ' + f.name); });
    });
  }
  function comprimi(file) {
    return new Promise(function (ok, ko) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var max = 1600, w = img.naturalWidth, h = img.naturalHeight, s = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        ok({ d: c.toDataURL('image/jpeg', 0.72), w: c.width, h: c.height });
      };
      img.onerror = function () { URL.revokeObjectURL(url); ko(); };
      img.src = url;
    });
  }
  $('nFotoCam').onchange = function () { aggiungiFoto(this.files); this.value = ''; };
  $('nFotoGal').onchange = function () { aggiungiFoto(this.files); this.value = ''; };
  function disegnaFoto() {
    $('nFoto').innerHTML = form.foto.map(function (f, i) { return '<div><img src="' + f.d + '" alt=""><button data-togli="' + i + '" aria-label="Togli">&times;</button></div>'; }).join('');
  }
  $('nFoto').onclick = function (e) {
    var b = e.target.closest('[data-togli]'); if (!b) return;
    if (confirm('Togliere questa foto?')) { form.foto.splice(Number(b.dataset.togli), 1); disegnaFoto(); salvaBozza(); }
  };

  // posizione GPS (funziona anche senza internet)
  function rilevaPosizione(silenzioso) {
    if (!navigator.geolocation) { if (!silenzioso) toast('Posizione non disponibile su questo dispositivo'); return; }
    $('nPosizione').textContent = 'Rilevo la posizione...';
    navigator.geolocation.getCurrentPosition(function (p) {
      if (!form) return;
      form.lat = p.coords.latitude.toFixed(6); form.lon = p.coords.longitude.toFixed(6); form.precisione = Math.round(p.coords.accuracy);
      disegnaPosizione(); salvaBozza();
    }, function (err) {
      disegnaPosizione();
      if (!silenzioso) toast(err.code === 1 ? 'Permesso posizione negato: attivalo nelle impostazioni del browser' : 'Posizione non trovata, riprova all\'aperto', 5000);
    }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 120000 });
  }
  function disegnaPosizione() {
    $('nPosizione').innerHTML = form && form.lat
      ? 'Posizione: ' + esc(form.lat) + ', ' + esc(form.lon) + ' (±' + esc(form.precisione) + ' m) · <a target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + esc(form.lat) + ',' + esc(form.lon) + '">mappa</a>'
      : 'Posizione non rilevata';
  }
  $('btnPosizione').onclick = function () { rilevaPosizione(false); };

  // firme
  var firmaChi = '';
  var ctxF, disegnando = false, haTratti = false;
  function apriFirma(chi) {
    firmaChi = chi;
    $('fTitolo').textContent = chi === 'salvata' ? 'La tua firma (verrà salvata)' : chi === 'tecnico' ? 'Firma del tecnico' : 'Firma del cliente';
    $('dlgFirma').showModal();
    var c = $('fCanvas'), r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    c.width = r.width * dpr; c.height = r.height * dpr;
    ctxF = c.getContext('2d'); ctxF.scale(dpr, dpr);
    ctxF.lineWidth = 2.4; ctxF.lineCap = 'round'; ctxF.lineJoin = 'round'; ctxF.strokeStyle = '#0b2a6f';
    haTratti = false;
  }
  (function () {
    var c = $('fCanvas');
    function pt(e) { var r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    c.addEventListener('pointerdown', function (e) { disegnando = true; haTratti = true; c.setPointerCapture(e.pointerId); var p = pt(e); ctxF.beginPath(); ctxF.moveTo(p[0], p[1]); ctxF.lineTo(p[0] + 0.1, p[1] + 0.1); ctxF.stroke(); });
    c.addEventListener('pointermove', function (e) { if (!disegnando) return; var p = pt(e); ctxF.lineTo(p[0], p[1]); ctxF.stroke(); });
    ['pointerup', 'pointercancel'].forEach(function (ev) { c.addEventListener(ev, function () { disegnando = false; }); });
  })();
  $('fPulisci').onclick = function () { var c = $('fCanvas'); ctxF.clearRect(0, 0, c.width, c.height); haTratti = false; };
  $('fAnnulla').onclick = function () { $('dlgFirma').close(); };
  $('fOk').onclick = function () {
    var img = '';
    if (haTratti) {
      // firma ridotta e su fondo bianco: PDF leggero
      var src = $('fCanvas'), k = Math.min(1, 700 / src.width), c = document.createElement('canvas');
      c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
      var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height);
      img = c.toDataURL('image/jpeg', 0.85);
    }
    var chi = firmaChi;
    $('dlgFirma').close();
    if (chi === 'salvata') {
      if (!img) { toast('Firma vuota: non salvata'); return; }
      salvaFirmaTecnico(img).then(function () { toast('Firma salvata: verrà messa da sola nei nuovi rapporti, anche sugli altri tuoi dispositivi', 4500); disegnaFirmaSalvata(); });
      return;
    }
    if (!form) return;
    if (chi === 'tecnico') form.firmaTecnico = img; else form.firmaCliente = img;
    disegnaFirme(); salvaBozza();
    // la prima volta che il tecnico firma, chiedo una sola volta se vuole salvarla
    if (chi === 'tecnico' && img && !firmaSalvata && sess && !localStorage.getItem('vp_firma_chiesta_' + sess.sigla)) {
      localStorage.setItem('vp_firma_chiesta_' + sess.sigla, '1');
      if (confirm('Vuoi salvare questa firma? Così viene messa da sola nei prossimi rapporti, anche sugli altri tuoi dispositivi.\n\nPuoi cambiarla o eliminarla quando vuoi da "Impostazioni", in fondo alla pagina iniziale.'))
        salvaFirmaTecnico(img).then(function () { toast('Firma salvata'); });
    }
  };
  $('btnFirmaTec').onclick = function () { apriFirma('tecnico'); };
  $('btnFirmaCli').onclick = function () { apriFirma('cliente'); };
  function disegnaFirme() {
    var ft = imgFirma(form.firmaTecnico), fc = imgFirma(form.firmaCliente);
    $('btnFirmaTec').innerHTML = ft ? '<img src="' + ft + '" alt="firma tecnico">' : 'Tocca per firmare';
    $('btnFirmaCli').innerHTML = fc ? '<img src="' + fc + '" alt="firma cliente">' : 'Tocca per firmare';
  }

  // tasti "Salva e finisci dopo" (in fondo) e "Salva" (in alto), dalla 1.37: l'intervento resta tra i non finiti
  // e si torna indietro come con la freccia. Con la connessione la bozza parte subito verso Google.
  var salvaUscita = 0, salvoOra = false, tocchiFermiFino = 0;
  function salvaEChiudi() {
    if (!form || salvandoId || salvoOra || vistaAttuale() !== 'nuovo') return;
    if (!bozzaUtile(form)) {
      toast('Per salvarlo scrivi almeno ' + (S() === 'T' ? 'la targa' : 'la matricola') + ', i lavori o una foto', 5000);
      return;
    }
    // scrivo sul dispositivo e aspetto che sia scritto davvero, prima di dire "Salvato" e tornare indietro.
    // Anche il modulo appena aperto da un motore (matricola messa dall'app, mai salvato) viene scritto.
    var f = form, modificato = !!bozzaTimer, finito = false;
    clearTimeout(bozzaTimer); bozzaTimer = null;
    if (!f.agg) { f.agg = new Date().toISOString(); modificato = true; }
    if (!f.settore) f.settore = S();
    salvoOra = true;
    var scrittura = idb.get('kv', chiaveBozza(f.id)).then(function (b) {
      if (form !== f) return;
      if (b && b.id === f.id) {
        if (b.agg === f.agg) return;                                   // gia' scritto uguale
        if (!modificato && b.agg && f.agg && b.agg > f.agg) return;    // sul dispositivo c'e' una versione piu' nuova (altra finestra)
      } else if (!modificato && (f.caricataAgg || f.serverAgg)) {
        return;   // tolto intanto da un'altra finestra (salvato o annullato): niente di nuovo qui, non lo rimetto
      }
      return idb.put('kv', f, chiaveBozza(f.id)).then(pianificaCaricamento);
    });
    // se la memoria del dispositivo non risponde (succede su alcuni iPhone), dopo 10 secondi il tasto torna a funzionare
    var guardia = setTimeout(function () {
      if (finito) return; finito = true; salvoOra = false;
      toast('Il dispositivo non risponde e non so se l\'intervento e\' salvato: riprova tra poco.', 9000);
      if (form === f) salvaBozza();
    }, 10000);
    scrittura.then(function () {
      if (finito) return; finito = true; clearTimeout(guardia);
      salvoOra = false;
      if (form !== f || vistaAttuale() !== 'nuovo') return;
      // con la connessione la bozza parte subito verso Google (per riprenderla sull'altro dispositivo)
      if (navigator.onLine) pianificaCaricamento(500);
      toast('Salvato tra gli interventi non finiti: lo riprendi dalla pagina iniziale', 4000);
      // un secondo tocco sullo stesso punto non deve aprire quello che c'e' li' nella pagina iniziale
      tocchiFermiFino = Date.now() + 700;
      salvaUscita = Date.now(); history.back();
    }, function (e) {
      if (finito) return; finito = true; clearTimeout(guardia);
      salvoOra = false;
      toast('Non sono riuscito a salvarlo su questo dispositivo (' + ((e && e.message) || 'errore') + '). Riprova; se la memoria e\' piena, togli qualche foto o salva il PDF.', 9000);
      if (form === f) salvaBozza();
    });
  }
  document.addEventListener('click', function (ev) {
    if (Date.now() < tocchiFermiFino) { ev.stopPropagation(); ev.preventDefault(); }
  }, true);
  $('btnSalvaDopo').onclick = salvaEChiudi;
  $('btnSalvaTesta').onclick = salvaEChiudi;

  $('btnAnnulla').onclick = function () {
    if ((form.lavori || form.foto.length || form.matricola) && !confirm(form.revisione ?
      'Cancellare questa correzione? Il rapporto ' + numLeg(form.sostituisce) + ' resta comunque ANNULLATO.' : 'Cancellare questo intervento non salvato?')) return;
    // se l'intervento può essere già arrivato a Google, lo cancello anche lì
    var annullata = form.id && (form.caricataAgg || bozzaUtile(form)) ? form.id : '', base = form.serverAgg || '';
    clearTimeout(bozzaTimer); bozzaTimer = null;
    var chiave = chiaveBozza(form.id);
    form = null; idb.del('kv', chiave); indietro();
    if (annullata) idb.put('coda', annulloInCoda({ id: annullata, serverAgg: base })).then(function () { sincronizza(false); });
  };

  $('btnSalva').onclick = function () {
    var err = '';
    // copia nata da due versioni dello stesso intervento: prima si sceglie (riquadro in alto), poi si salva
    if (form.copiaDi) {
      $('nErrore').textContent = 'Prima scegli cosa fare di questa copia (riquadro giallo in alto), poi salva.';
      $('nCopia').scrollIntoView({ block: 'center' });
      return;
    }
    form.matricola = normM(form.matricola);
    if (!form.matricola) err = S() === 'T' ? 'Manca la targa' : 'Manca la matricola del motore';
    else if (!form.lavori.trim()) err = 'Descrivi i lavori eseguiti';
    $('nErrore').textContent = err;
    if (err) return;
    // rapporto quasi uguale a uno già fatto sulla stessa matricola/targa: chiedo prima di salvare
    if (!form.revisione) {
      var chiaveDop = form.id + '|' + form.matricola + '|' + form.data + '|' + testoConfronto(form.lavori);
      if (doppioneAccettato !== chiaveDop) {
        var dop = rapportiQuasiUguali(form);
        if (dop.length) { mostraDoppione(dop, chiaveDop); return; }
      }
    }
    $('nDoppione').hidden = true;
    if (!form.firmaCliente && !confirm('Manca la firma del cliente. Salvare lo stesso?')) return;
    var btn = this; btn.disabled = true; btn.textContent = 'Creo il rapporto...';
    var f0 = form;
    // tipo macchina e rif. cliente: una riga sola, senza spazi in più (solo Volvo Penta)
    var corto = function (x, n) { return S() === 'T' ? '' : String(x || '').replace(/\s+/g, ' ').trim().slice(0, n); };
    var r = Object.assign({}, form, {
      commessa: form.revisione || prossimoNumero(), tecnico: sess.sigla, nomeTecnico: sess.nome || sess.sigla, settore: S(),
      creato: new Date().toISOString(), inviato: false,
      tipoMacchina: corto(form.tipoMacchina, 60), rifCliente: corto(form.rifCliente, 40)
    });
    var pref = r.commessa.slice(0, r.commessa.lastIndexOf('-') + 1);
    if (!r.revisione) localStorage.setItem('vp_num_' + pref, String(Math.max(Number(localStorage.getItem('vp_num_' + pref)) || 0, Number(r.commessa.slice(pref.length)) || 0)));
    // finché il rapporto non è salvato, questo intervento non si manda, non si divide e non si aggiorna da Google
    salvandoId = f0.id;
    creaPdf(r).then(function (pdf) {
      r.pdf = pdf;
      var perServer = { settore: r.settore, commessa: r.commessa, data: r.data, matricola: r.matricola, tipoMotore: r.tipoMotore, oreMotore: r.oreMotore,
        tipoMacchina: r.settore === 'T' ? '' : r.tipoMacchina || '', rifCliente: r.settore === 'T' ? '' : r.rifCliente || '',
        cliente: r.cliente, indirizzoCliente: r.indirizzoCliente, lavori: r.lavori, noteInterne: r.noteInterne, firmatario: r.firmatario,
        lat: r.lat, lon: r.lon, precisione: r.precisione, luogo: r.luogo, foto: r.foto.map(function (f) { return f.d; }), pdf: pdf, bozzaId: r.id || '', sostituisce: r.sostituisce || '',
        firmaCliente: !!r.firmaCliente, bozzaBase: f0.serverAgg || '' };
      // da qui il modulo non si scrive più (una modifica arrivata adesso ricreerebbe l'intervento non finito)
      clearTimeout(bozzaTimer); bozzaTimer = null; form = null;
      return salvaRapportoLocale(r, { tipo: 'salvaIntervento', dati: perServer, creato: r.creato }, chiaveBozza(r.id)).catch(function (e) {
        if (!form) form = f0;
        throw e;
      });
    }).then(caricaLocale).then(function () {
      apriRapporto(r.commessa, true);
      sincronizza(false);
    }).catch(function (e) {
      $('nErrore').textContent = 'Errore nel salvataggio: ' + e.message;
    }).finally(function () { salvandoId = ''; btn.disabled = false; btn.textContent = 'Salva e crea rapporto PDF'; });
  };

  // rapporto, invio in coda e cancellazione dell'intervento non finito in UNA sola operazione: o tutto o niente
  // (se il telefono si spegne a metà non resta un rapporto "salvato sul telefono" che non parte mai)
  function salvaRapportoLocale(r, el, chiave) {
    return dbP.then(function (d) {
      return new Promise(function (ok, ko) {
        var t = d.transaction(['rapporti', 'coda', 'kv'], 'readwrite');
        t.objectStore('rapporti').put(r); t.objectStore('coda').put(el); t.objectStore('kv').delete(chiave);
        t.oncomplete = function () { ok(); };
        t.onerror = function () { ko(t.error); };
        t.onabort = function () { ko(t.error || new Error('Memoria del telefono piena?')); };
      });
    });
  }

  /* ---------------- avvisi contro i rapporti doppi (app 1.33) ---------------- */
  // 1) scrivendo una matricola/targa che ha già un intervento non finito: si può aprire quello invece di farne un altro
  var apertiVisti = {};  // modulo -> matricola per cui il tecnico ha scelto "continua con questo nuovo"
  function quandoBreve(iso) {
    var d = iso ? new Date(iso) : null;
    return d && !isNaN(d) ? d.toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  }
  function controllaAperti() {
    var box = $('nAperti');
    if (!form || form.revisione) { box.hidden = true; return; }
    var f = form, k = normM(f.matricola), sez = S();
    if (!k || apertiVisti[f.id] === k) { box.hidden = true; return; }
    bozzeLocali().then(function (loc) {
      // nel frattempo il tecnico può aver già scelto (il tocco sul tasto fa partire anche questo controllo)
      if (form !== f || normM(f.matricola) !== k || apertiVisti[f.id] === k || apriInCorso === f.id) return;
      var qui = {}, righe = [];
      loc.forEach(function (b) {
        qui[b.id] = 1;
        if (b.id === f.id || (b.settore || 'P') !== sez || normM(b.matricola) !== k) return;
        righe.push({ id: b.id, agg: b.agg || '', qui: true, dove: 'su questo dispositivo', lavori: b.lavori || '' });
      });
      (archivio.bozze || []).forEach(function (b) {
        if (b.Stato !== 'APERTA' || b.ID === f.id || qui[b.ID] || (b.Settore || 'P') !== sez || normM(b.Matricola) !== k) return;
        var altrui = b.Tecnico && b.Tecnico !== sess.sigla ? String(b.Tecnico) : '';
        righe.push({ id: b.ID, agg: b.Aggiornato || '', altrui: altrui, dove: altrui ? 'di ' + altrui + ' (lo può finire solo ' + altrui + ')' : 'iniziato su un altro dispositivo', lavori: b.Riassunto || '' });
      });
      if (!righe.length) { box.hidden = true; return; }
      righe.sort(function (a, b) { return String(b.agg).localeCompare(String(a.agg)); });
      var cosa = ST(sez).chiave.toLowerCase();
      box.dataset.form = f.id;
      box.innerHTML = '<b>' + (righe.length === 1 ? 'C\'è già un intervento non finito' : 'Ci sono già ' + righe.length + ' interventi non finiti') + ' su questa ' + esc(cosa) + '.</b>' +
        righe.map(function (r, n) {
          var quando = quandoBreve(r.agg), testo = String(r.lavori || '').replace(/\s+/g, ' ').slice(0, 90);
          return '<div class="sub">' + esc(r.dove) + (quando ? ' · modificato il ' + esc(quando) : '') + (testo ? '<br>' + esc(testo) + (String(r.lavori).length > 90 ? '...' : '') : '') + '</div>' +
            (r.altrui ? '' : '<div class="azioni"><button type="button" data-aperto="' + n + '">Apri quello già iniziato</button></div>');
        }).join('') +
        '<div class="azioni"><button type="button" data-aperto="nuovo">Continua con questo nuovo</button></div>';
      box.onclick = function (e) {
        var b = e.target.closest('button'); if (!b || !form || form.id !== f.id) return;
        if (b.dataset.aperto === 'nuovo') { apertiVisti[f.id] = k; box.hidden = true; return; }
        var r = righe[Number(b.dataset.aperto)];
        if (r && !b.disabled) { box.querySelectorAll('button').forEach(function (x) { x.disabled = true; }); apriInvece(form, r); }
      };
      box.hidden = false;
    }).catch(function () { /* senza elenco non avviso */ });
  }
  // apro l'intervento già iniziato. Il modulo nuovo si butta solo se è stato aperto adesso con "Nuovo intervento"
  // e non c'è niente scritto a mano oltre alla matricola (i dati presi dal motore e la posizione non contano);
  // altrimenti resta tra i non finiti. Se l'altro non si apre, il modulo resta com'è.
  var moduliNuovi = {};  // moduli aperti con "Nuovo intervento" (non ripresi dai non finiti)
  var apriInCorso = '';  // modulo per cui si sta aprendo l'intervento già iniziato
  function moduloVuoto(f) {
    if (!moduliNuovi[f.id]) return false;
    var m = motoriTutti().filter(function (x) { return x.Matricola === normM(f.matricola); })[0] || {};
    var auto = f.autoMacchina || {};
    var aMano = function (v, daMotore) { return !!String(v || '').trim() && normT(v) !== normT(daMotore); };
    return !String(f.lavori || '').trim() && !String(f.noteInterne || '').trim() && !String(f.oreMotore || '').trim() &&
      !String(f.firmatario || '').trim() && !(f.foto || []).length && !f.firmaCliente &&
      !aMano(f.cliente, m.Cliente) && !aMano(f.tipoMotore, m.TipoMotore) &&
      !aMano(f.tipoMacchina, auto.tipoMacchina) && !aMano(f.rifCliente, auto.rifCliente);
  }
  function apriInvece(f0, r) {
    var fid = f0.id, k = normM(f0.matricola), box = $('nAperti');
    var riabilita = function () { box.querySelectorAll('button').forEach(function (x) { x.disabled = false; }); };
    // il modulo è ancora quello di prima? (nel frattempo il tecnico può essere tornato indietro, aver cambiato matricola o salvato)
    var ancora = function () {
      return form && form.id === fid && vistaAttuale() === 'nuovo' && normM(form.matricola) === k && !$('btnSalva').disabled ? form : null;
    };
    clearTimeout(bozzaTimer); bozzaTimer = null;
    apriInCorso = fid;
    // intanto il modulo attuale resta salvato: se l'altro non si apre non si perde niente
    idb.put('kv', f0, chiaveBozza(fid)).then(function () {
      return idb.get('kv', chiaveBozza(r.id));
    }).then(function (loc) {
      if (bozzaUtile(loc)) return loc;
      if (!navigator.onLine) throw new Error('Per aprire l\'intervento iniziato sull\'altro dispositivo serve la connessione');
      toast('Apro l\'intervento...', 8000);
      var srv = (archivio.bozze || []).filter(function (b) { return b.ID === r.id; })[0];
      return scaricaBozza(chiaveBozza(r.id), r.id, false, srv && srv.Settore).then(function (n) {
        if (!n) throw new Error('Quell\'intervento è già stato salvato o annullato');
        return n;
      });
    }).then(function (n) {
      apriInCorso = '';
      var f = ancora();
      if (!f) { $('toast').hidden = true; return; }
      // decido adesso, con quello che il tecnico ha scritto mentre aspettava
      clearTimeout(bozzaTimer); bozzaTimer = null;
      var vuoto = moduloVuoto(f);
      box.hidden = true; box.dataset.form = '';
      form = null;
      if (vuoto) {
        idb.del('kv', chiaveBozza(fid)).then(function () {
          // può essere già arrivato a Google: lo chiudo anche lì (come il tasto Annulla)
          return idb.put('coda', annulloInCoda({ id: fid, serverAgg: f.serverAgg }));
        }).then(function () { sincronizza(false); }).catch(function () {});
      } else {
        f.agg = new Date().toISOString();
        idb.put('kv', f, chiaveBozza(fid)).then(pianificaCaricamento).catch(function () {});
      }
      apriBozzaLocale(n);
      if (!vuoto) toast('Il modulo che stavi scrivendo resta tra gli interventi non finiti', 5000);
    }).catch(function (e) {
      apriInCorso = '';
      riabilita();
      toast(e && e.name === 'AbortError' ? 'Connessione troppo lenta, riprova' : (e && e.message) || 'Non riesco ad aprirlo', 5000);
      if (ancora()) salvaBozza();
    });
  }

  // 2) al salvataggio: un rapporto della stessa matricola/targa, negli ultimi 7 giorni, con i lavori quasi uguali
  var GIORNI_DOPPIONE = 7, SOMIGLIANZA_DOPPIONE = 0.8, TESTO_CORTO_DOPPIONE = 30;
  var doppioneAccettato = '';
  // maiuscole, accenti, punteggiatura e spazi non contano
  function testoConfronto(t) {
    return String(t || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim().slice(0, 3000);
  }
  function giorniTra(a, b) {
    var x = Date.parse(String(a || '').slice(0, 10)), y = Date.parse(String(b || '').slice(0, 10));
    return isNaN(x) || isNaN(y) ? Infinity : Math.abs(x - y) / 86400000;
  }
  function rapportiQuasiUguali(f) {
    var k = normM(f.matricola), t = testoConfronto(f.lavori);
    if (!k || !t) return [];
    return interventiTutti().filter(function (i) {
      if (annullato(i) || normM(i.Matricola) !== k || giorniTra(i.Data, f.data) > GIORNI_DOPPIONE) return false;
      var u = testoConfronto(i.LavoriEseguiti);
      if (!u) return false;
      // fino al 20% di lettere diverse (errori di battitura, una parola cambiata);
      // i testi corti ("Quarto tagliando" / "Quinto tagliando") contano solo se sono proprio uguali
      var lung = Math.max(t.length, u.length);
      var max = lung < TESTO_CORTO_DOPPIONE ? 0 : Math.floor((1 - SOMIGLIANZA_DOPPIONE) * lung);
      return distanzaFascia(t, u, max) <= max;
    });
  }
  // come distanza() ma guarda solo le lettere vicine (al massimo "max" di scarto): stesso risultato fino a max, molto più veloce
  function distanzaFascia(a, b, max) {
    var n = a.length, m = b.length, F = max + 1, i, j;
    if (Math.abs(n - m) > max) return F;
    var prec = new Array(m + 2), cur = new Array(m + 2);
    for (j = 0; j <= m + 1; j++) prec[j] = j <= max && j <= m ? j : F;
    for (i = 1; i <= n; i++) {
      var da = Math.max(1, i - max), a2 = Math.min(m, i + max);
      cur[0] = i <= max ? i : F;
      var minRiga = cur[0];
      cur[da - 1] = da - 1 === 0 ? cur[0] : F;
      for (j = da; j <= a2; j++) {
        var v = Math.min(prec[j] + 1, cur[j - 1] + 1, prec[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1));
        cur[j] = v > F ? F : v;
        if (cur[j] < minRiga) minRiga = cur[j];
      }
      cur[a2 + 1] = F;
      if (minRiga > max) return F;
      var t = prec; prec = cur; cur = t;
    }
    return prec[m] > F ? F : prec[m];
  }
  function mostraDoppione(lista, chiave) {
    var box = $('nDoppione'), cosa = ST(S()).chiave.toLowerCase();
    box.innerHTML = '<b>Sembra un doppione:</b> c\'è già ' + (lista.length === 1 ? 'un rapporto' : lista.length + ' rapporti') + ' sulla stessa ' + esc(cosa) + ' con i lavori quasi uguali.' +
      lista.map(function (i) {
        return '<div class="sub">' + esc(numLeg(i.Commessa)) + ' del ' + esc(dataIt(i.Data)) + (i.Tecnico ? ' · ' + esc(i.Tecnico) : '') + (i._locale && !i._inviato ? ' · da inviare' : '') + '</div>';
      }).join('') +
      '<div class="sub">Se è lo stesso intervento non salvarlo: il rapporto c\'è già. Per cancellare questo modulo tocca «Annulla» qui sotto.</div>' +
      '<div class="azioni"><button type="button" data-dopp="torna">Torna al modulo (non salvare)</button>' +
      '<button type="button" data-dopp="salva">Salva lo stesso</button></div>';
    box.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      box.hidden = true;
      if (b.dataset.dopp === 'salva') { doppioneAccettato = chiave; $('btnSalva').click(); }
      else toast('Non salvato: resta tra gli interventi non finiti', 4000);
    };
    box.hidden = false;
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  /* ---------------- PDF ---------------- */
  var immaginiCache = {};
  function caricaImg(src) {
    if (!src) return Promise.resolve(null);
    if (immaginiCache[src]) return Promise.resolve(immaginiCache[src]);
    return new Promise(function (ok) {
      var img = new Image();
      img.onload = function () { var c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); immaginiCache[src] = { d: c.toDataURL('image/png'), w: c.width, h: c.height }; ok(immaginiCache[src]); };
      img.onerror = function () { ok(null); };
      img.src = src;
    });
  }
  // il PDF usa i caratteri standard (come Windows): emoji e simboli strani diventerebbero segni senza senso,
  // quindi li converto (ł -> l, ✓ -> v, → -> ->) o li tolgo
  var EXTRA_PDF = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
  var SOSTITUZIONI_PDF = { 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i', 'ș': 's', 'Ș': 'S', 'ț': 't', 'Ț': 'T', '✓': 'v', '✔': 'v', '✗': 'x', '✘': 'x',
    '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '≠': '<>', '≈': '~', '′': "'", '″': '"', '‐': '-', '‑': '-', '−': '-', '\u00ad': '', '\u200b': '', '\u2009': ' ', '\u202f': ' ' };
  function testoPdf(t) {
    return String(t == null ? '' : t).replace(/\r\n?/g, '\n').replace(/[^\n\x20-\x7e\xa0-\xff]/g, function (c) {
      if (EXTRA_PDF.indexOf(c) >= 0) return c;
      if (SOSTITUZIONI_PDF[c] !== undefined) return SOSTITUZIONI_PDF[c];
      var base = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return /^[\x20-\x7e\xa0-\xff]$/.test(base) ? base : '';
    });
  }
  function creaPdf(r) {
    var T = r.settore === 'T' ? 'T' : 'P';
    return Promise.all([caricaImg((CFG.AZIENDA || {}).logo), caricaImg((CFG.LOGO_SEZIONE || {})[T])]).then(function (img) {
      var logo = img[0], logoSez = img[1];
      var J = window.jspdf.jsPDF;
      var doc = new J({ unit: 'mm', format: 'a4', compress: true });
      var testoOrig = doc.text.bind(doc), dividiOrig = doc.splitTextToSize.bind(doc);
      doc.text = function (t, x, yy, o) { return testoOrig(Array.isArray(t) ? t.map(testoPdf) : testoPdf(t), x, yy, o); };
      doc.splitTextToSize = function (t, w, o) { return dividiOrig(testoPdf(t), w, o); };
      var M = 15, W = 210, H = 297, y = M, larg = W - 2 * M;
      var st = ST(r.settore);
      var BLU = [22, 48, 82], ARA = [240, 132, 0], GRI = [105, 114, 126], SF = [244, 247, 250], BOR = [212, 220, 230];
      var az = CFG.AZIENDA || { nome: '', righe: [] };
      var rigaSet = (CFG.RIGA_SEZIONE || {})[T];
      function col(c) { doc.setTextColor(c[0], c[1], c[2]); }
      function riempi(c) { doc.setFillColor(c[0], c[1], c[2]); }
      function bordo(c) { doc.setDrawColor(c[0], c[1], c[2]); }
      // dalla 1.37 ogni pagina nuova ripete l'intestazione completa, con "(segue)" nella barra del titolo.
      // Chi chiama rimette carattere e colori dopo il cambio pagina (l'intestazione li cambia).
      function nuovaPagina(spazio) { if (y + spazio > H - 20) { doc.addPage(); y = M; intestazione(false); return true; } return false; }

      // intestazione: logo officina, dati, logo Volvo a destra, poi la barra del titolo con numero e data
      function intestazione(prima) {
        var xT = M, hLogo = 22;
        if (logo) { var lw = hLogo * logo.w / logo.h; doc.addImage(logo.d, 'PNG', M, y, lw, hLogo); xT = M + lw + 5; }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(15); col(BLU); doc.text(az.nome || '', xT, y + 5.5);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); col(GRI);
        var yR = y + 10.5;
        (az.righe || []).forEach(function (t) { doc.text(String(t), xT, yR); yR += 4.2; });
        if (CFG.AUTORIZZAZIONE) { doc.setFont('helvetica', 'bold'); col(ARA); doc.text(String(CFG.AUTORIZZAZIONE), xT, yR); yR += 4.2; }
        if (rigaSet) { doc.setFont('helvetica', 'bold'); col(BLU); doc.text(String(rigaSet), xT, yR); yR += 4.2; }
        if (logoSez) { var sw = T === 'T' ? 44 : 30, sh = sw * logoSez.h / logoSez.w; doc.addImage(logoSez.d, 'PNG', W - M - sw, y + (hLogo - sh) / 2, sw, sh); }
        y = Math.max(y + hLogo, yR - 2) + 4;
        riempi(BLU); doc.rect(M, y, larg, 12, 'F');
        riempi(ARA); doc.rect(M, y + 12, larg, 1.2, 'F');
        doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5);
        doc.text('RAPPORTO DI INTERVENTO' + (prima ? '' : ' (segue)'), M + 4, y + 7.8);
        doc.setFontSize(10.5); doc.text('N. ' + numLeg(r.commessa), W - M - 4, y + 5.3, { align: 'right' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.text('Data: ' + dataIt(r.data), W - M - 4, y + 9.6, { align: 'right' });
        y += 19;
      }
      intestazione(true);
      if (r.sostituisce) {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(9); col(ARA);
        doc.text('Questo rapporto sostituisce il rapporto N. ' + numLeg(r.sostituisce) + ', annullato.', M, y - 1.5);
        y += 4;
      }

      // riquadri con etichetta piccola e valore in grassetto
      function riquadro(x, w, titolo, campi) {
        var testi = campi.map(function (c) { doc.setFont('helvetica', 'bold'); doc.setFontSize(10); return doc.splitTextToSize(String(c[1] || '-'), w - 8); });
        var h = 11;
        campi.forEach(function (c, i) { h += (c[0] ? 3.8 : 0) + testi[i].length * 4.6 + 1.8; });
        return { h: h, disegna: function (hh) {
          riempi(SF); bordo(BOR); doc.setLineWidth(0.25); doc.roundedRect(x, y, w, hh, 2, 2, 'FD');
          doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); col(BLU); doc.text(titolo, x + 4, y + 5.8);
          riempi(ARA); doc.rect(x + 4, y + 7.2, 9, 0.8, 'F');
          var yy = y + 12;
          campi.forEach(function (c, i) {
            if (c[0]) { doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); col(GRI); doc.text(String(c[0]).toUpperCase(), x + 4, yy); yy += 3.8; }
            doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(25); doc.text(testi[i], x + 4, yy); yy += testi[i].length * 4.6 + 1.8;
          });
        } };
      }
      function coppia(a, b) { var hh = Math.max(a.h, b.h); a.disegna(hh); b.disegna(hh); y += hh + 4; }
      var cw = (larg - 5) / 2;
      coppia(riquadro(M, cw, 'CLIENTE', [['Ragione sociale', r.cliente], ['Indirizzo', r.indirizzoCliente]]),
             riquadro(M + cw + 5, cw, st.riquadro, [[st.chiave, r.matricola], [st.tipo, r.tipoMotore], [st.mis, r.oreMotore]]
               .concat(T !== 'T' && r.tipoMacchina ? [['Tipo macchina', r.tipoMacchina]] : [])
               .concat(T !== 'T' && r.rifCliente ? [['Rif. cliente', r.rifCliente]] : [])));
      var luogo = [r.luogo, r.lat ? 'GPS ' + r.lat + ', ' + r.lon : ''].filter(Boolean).join(' - ');
      coppia(riquadro(M, cw, "LUOGO DELL'INTERVENTO", [['', luogo]]),
             riquadro(M + cw + 5, cw, 'TECNICO', [['', r.nomeTecnico + ' (' + r.tecnico + ')']]));
      y += 2;

      // titolo di sezione: barretta arancione + linea
      function sezione(t) {
        nuovaPagina(18);
        riempi(ARA); doc.rect(M, y - 4.2, 1.6, 5.6, 'F');
        doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); col(BLU); doc.text(t, M + 4, y);
        bordo(BOR); doc.setLineWidth(0.3); doc.line(M + 6 + doc.getTextWidth(t), y - 1.4, W - M, y - 1.4);
        y += 6.5;
      }

      sezione('LAVORI ESEGUITI');
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(25);
      doc.splitTextToSize(r.lavori || '-', larg - 4).forEach(function (riga) { if (nuovaPagina(6)) { doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(25); } doc.text(riga, M + 2, y); y += 5.2; });
      y += 5;

      // foto
      if (r.fotoNelPdf !== false && r.foto && r.foto.length) {
        nuovaPagina(80);
        sezione('FOTO');
        var fw0 = (larg - 6) / 2, maxH = 52, colF = 0, rigaH = 0;
        var altezza = function (g) { var hh = fw0 * g.h / g.w; return hh > maxH ? maxH : hh; };
        r.foto.forEach(function (f, i) {
          var w = fw0, h = fw0 * f.h / f.w; if (h > maxH) { h = maxH; w = maxH * f.w / f.h; }
          // a inizio riga controllo lo spazio per la foto piu' alta delle due (dalla 1.37: prima solo per la prima)
          if (colF === 0) nuovaPagina(Math.max(h, r.foto[i + 1] ? altezza(r.foto[i + 1]) : 0) + 4);
          var xf = M + colF * (fw0 + 6) + (fw0 - w) / 2;
          doc.addImage(f.d, 'JPEG', xf, y, w, h);
          bordo(BOR); doc.setLineWidth(0.3); doc.rect(xf, y, w, h);
          rigaH = Math.max(rigaH, h);
          colF++; if (colF === 2) { colF = 0; y += rigaH + 5; rigaH = 0; }
        });
        if (colF) y += rigaH + 5;
      }

      // firme
      nuovaPagina(43); y += 2;
      doc.setFont('helvetica', 'italic'); doc.setFontSize(9); col(GRI);
      var tf = doc.splitTextToSize(CFG.TESTO_FIRMA || '', larg); doc.text(tf, M, y); y += 4.5 * tf.length + 2;
      var fw = (larg - 8) / 2;
      [[M, 'FIRMA DEL TECNICO', r.firmaTecnico, r.nomeTecnico], [M + fw + 8, 'FIRMA DEL CLIENTE', r.firmaCliente, r.firmatario]].forEach(function (f) {
        bordo(BOR); doc.setLineWidth(0.3); doc.roundedRect(f[0], y, fw, 28, 2, 2);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); col(GRI); doc.text(f[1], f[0] + 3, y + 4.5);
        if (f[2]) { var p = doc.getImageProperties(f[2]); var ih = 19, iw = Math.min(fw - 6, ih * p.width / p.height); ih = iw * p.height / p.width; doc.addImage(f[2], f[2].indexOf('image/png') > 0 ? 'PNG' : 'JPEG', f[0] + (fw - iw) / 2, y + 6.5, iw, ih); }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(25); doc.text(String(f[3] || ''), f[0] + 3, y + 33);
      });

      // piè di pagina su ogni pagina
      var tot = doc.getNumberOfPages();
      var piede = [az.nome].concat(az.righe || []).filter(Boolean).join('  ·  ');
      for (var i = 1; i <= tot; i++) {
        doc.setPage(i);
        bordo(BOR); doc.setLineWidth(0.3); doc.line(M, H - 15, W - M, H - 15);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); col(GRI);
        doc.text(piede, M, H - 10.5);
        doc.text('Rapporto ' + numLeg(r.commessa) + ' del ' + dataIt(r.data) + ' - ' + st.chiave + ' ' + r.matricola, M, H - 6.8);
        doc.setFont('helvetica', 'bold'); doc.text('Pagina ' + i + ' di ' + tot, W - M, H - 6.8, { align: 'right' });
      }
      return doc.output('datauristring');
    });
  }
  function pdfFile(r) {
    var b64 = r.pdf.split(',')[1], bin = atob(b64), arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    var nome = ('Rapporto ' + numLeg(r.commessa) + ' - ' + r.matricola).replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, '-') + '.pdf';
    return new File([arr], nome, { type: 'application/pdf' });
  }

  /* ---------------- rapporto: dettaglio, invio, stampa ---------------- */
  var rapportoLocale = null;
  function apriRapporto(commessa, appenaCreato) {
    idb.get('rapporti', commessa).then(function (loc) {
      rapportoLocale = loc || null;
      rapportoAperto = interventiTutti().filter(function (i) { return i.Commessa === commessa; })[0] || (loc && formaServer(loc));
      if (!rapportoAperto) return;
      if (appenaCreato) { pila = ['home']; history.replaceState({}, ''); }
      vai('rapporto');
      disegnaRapporto(appenaCreato);
    });
  }
  function apriRapportoAggiorna(commessa) {
    idb.get('rapporti', commessa).then(function (loc) {
      rapportoLocale = loc || null;
      rapportoAperto = interventiTutti().filter(function (i) { return i.Commessa === commessa; })[0] || rapportoAperto;
      disegnaRapporto(/^Rapporto creato/.test($('rTitolo').textContent));
    });
  }
  function disegnaRapporto(appenaCreato) {
    var i = rapportoAperto, loc = rapportoLocale;
    $('rTitolo').textContent = (appenaCreato ? 'Rapporto creato: ' : 'Intervento ') + numLeg(i.Commessa);
    var inviato = !loc || loc.inviato;
    var st = ST(S());
    var ann = annullato(i) || !!(loc && loc.annullato);
    var nuovo = ann && interventiTutti().filter(function (x) { return x.Sostituisce === i.Commessa; })[0];
    // doppione annullato in automatico (stesso intervento concluso su due dispositivi): non si rifa'
    var auto = ann && doppione(i, loc);
    $('rStato').classList.toggle('annullato', ann);
    $('rStato').textContent = ann ? 'RAPPORTO ANNULLATO' + (i.AnnullatoIl ? ' il ' + dataIt(String(i.AnnullatoIl).slice(0, 10)) + String(i.AnnullatoIl).slice(10) : '') +
        (auto ? ' in automatico' : i.AnnullatoDa ? ' da ' + i.AnnullatoDa : '') +
        (i.MotivoAnnullo ? '. Motivo: ' + i.MotivoAnnullo : auto && loc && loc.doppioneDi ? '. Motivo: doppione del rapporto ' + numLeg(loc.doppioneDi) : '') + '. ' +
        (auto ? 'Non va rifatto.' : nuovo ? 'Il rapporto valido è il ' + numLeg(nuovo.Commessa) + '.' : 'Il rapporto corretto non è ancora stato fatto.')
      : (inviato ? 'Salvato nel database e nella cartella Drive del ' + st.oggetto + '.' : 'Salvato sul telefono. Verrà inviato a Google appena c\'è connessione.' +
          coda.filter(function (c) { return c.tipo === 'salvaIntervento' && c.dati.commessa === i.Commessa && c.errore; }).map(function (c) { return ' Ultimo invio rifiutato: ' + c.errore + '.'; }).join('')) +
        (i.Sostituisce ? ' Sostituisce il rapporto annullato ' + numLeg(i.Sostituisce) + '.' : '');
    var luogo = i.LuogoIntervento || (loc && (loc.luogoServer || loc.luogo)) || '';
    var mappa = i.Lat ? '<a target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + esc(i.Lat) + ',' + esc(i.Lon) + '">apri mappa</a>' : '';
    $('rDettaglio').innerHTML = '<dl>' +
      '<dt>Data</dt><dd>' + esc(dataIt(i.Data)) + '</dd>' +
      '<dt>Tecnico</dt><dd>' + esc(i.Tecnico) + '</dd>' +
      '<dt>' + st.chiave + '</dt><dd><a href="#" data-motore="' + esc(normM(i.Matricola)) + '">' + esc(i.Matricola) + '</a></dd>' +
      '<dt>' + st.tipo + '</dt><dd>' + esc(i.TipoMotore) + '</dd>' +
      (i.TipoMacchina || i.RifCliente ? '<dt>Macchina</dt><dd>' + esc(testoMacchina(i.TipoMacchina, i.RifCliente)) + '</dd>' : '') +
      '<dt>' + st.mis + '</dt><dd>' + esc(i.OreMotore) + '</dd>' +
      '<dt>Cliente</dt><dd>' + esc(i.Cliente) + '<br>' + esc(i.IndirizzoCliente) + '</dd>' +
      '<dt>Luogo</dt><dd>' + esc(luogo) + ' ' + mappa + '</dd>' +
      '<dt>Lavori</dt><dd>' + esc(i.LavoriEseguiti) + '</dd>' +
      (i.NoteInterne ? '<dt>Note interne</dt><dd class="nota-interna">' + esc(i.NoteInterne) + '</dd>' : '') +
      '<dt>Foto</dt><dd>' + esc(i.NumFoto || '0') + (i.LinkFoto ? ' · <a target="_blank" rel="noopener" href="' + esc(i.LinkFoto) + '">vedi su Drive</a>' : '') + '</dd>' +
      '</dl>';
    var haPdf = !!(loc && loc.pdf) && !ann;
    $('rAzioni').hidden = !haPdf;
    var puo = !ann && puoAnnullare(i);
    // annullato ma il rapporto corretto non è stato salvato (es. correzione lasciata a metà): si può rifare
    var rifai = ann && !nuovo && !auto && puoRifare(i);
    $('btnAnnullaRifai').hidden = !puo && !rifai; $('rAnnullaInfo').hidden = !puo;
    $('btnAnnullaRifai').textContent = rifai ? 'Rifai il rapporto corretto' : 'Annulla e rifai questo rapporto';
    if (puo) {
      var d = quandoRegistrato(i);
      $('rAnnullaInfo').textContent = archivio.supervisore ? 'Come responsabile puoi annullarlo in qualsiasi momento.'
        : 'Se hai sbagliato qualcosa puoi annullarlo e rifarlo fino al ' + new Date(d.getTime() + ORE_ANNULLO * 3600000).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '.';
    }
    // il file si prepara subito: al tocco su "Invia" il telefono deve aprire la condivisione senza attese
    pdfPronto = null;
    if (haPdf) setTimeout(function () { if (rapportoLocale === loc) pdfPronto = pdfFile(loc); }, 0);
    var link = i.LinkPDF || (loc && loc.linkPdf);
    $('rLinkPdf').hidden = !link; if (link) $('rLinkPdf').href = link;
  }
  var pdfPronto = null;
  function filePdfAperto() { return pdfPronto && pdfPronto.name.indexOf(numLeg(rapportoLocale.commessa) + ' - ') > 0 ? pdfPronto : pdfFile(rapportoLocale); }
  $('btnCondividi').onclick = function () {
    var f = filePdfAperto();
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      // solo il file: con titolo e testo insieme alcuni telefoni Android rifiutano la condivisione
      navigator.share({ files: [f] }).catch(function (e) {
        if (e.name === 'AbortError') return;
        scarica(f); toast('Il telefono non ha permesso la condivisione: il PDF è stato scaricato, allegalo da WhatsApp o dalla mail', 7000);
      });
    } else {
      scarica(f); toast('PDF scaricato: allegalo alla mail o a WhatsApp Web', 5000);
    }
  };
  function scarica(f) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  $('btnScarica').onclick = function () { scarica(filePdfAperto()); };
  $('btnStampa').onclick = function () {
    var f = filePdfAperto(), url = URL.createObjectURL(f);
    if (/Android/i.test(navigator.userAgent)) {
      // su Android il browser non stampa i PDF: lo scarico e si stampa dal visualizzatore PDF del telefono
      scarica(f); toast('PDF scaricato: aprilo dalla notifica o da "File" e usa Stampa (⋮ > Stampa)', 8000);
      return;
    }
    if (/iPhone|iPad/i.test(navigator.userAgent)) {
      if (navigator.canShare && navigator.canShare({ files: [f] })) { navigator.share({ files: [f] }).catch(function () {}); toast('Scegli "Stampa" dall\'elenco', 5000); }
      else window.open(url, '_blank');
      return;
    }
    var fr = $('frameStampa');
    fr.onload = function () { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { window.open(url, '_blank'); } };
    fr.src = url;
  };

  function puoRifare(i) {
    if (doppione(i, rapportoLocale && rapportoLocale.commessa === i.Commessa ? rapportoLocale : null)) return false;
    return !!sess && (archivio.supervisore || i.Tecnico === sess.sigla || i.AnnullatoDa === sess.sigla);
  }
  function doppione(i, loc) { return (!!i && i.AnnullatoDa === 'AUTOMATICO') || !!(loc && loc.doppioneDi); }
  function prossimaRevisione(c) {
    var base = String(c).replace(/-R\d+$/, ''), max = 0;
    interventiTutti().forEach(function (x) { var m = String(x.Commessa).match(/-R(\d+)$/); if (m && x.Commessa.indexOf(base + '-R') === 0) max = Math.max(max, Number(m[1])); });
    return base + '-R' + (max + 1);
  }
  // apre il modulo del rapporto corretto, già compilato con i dati di quello annullato
  function apriRevisione(i, loc, settore, revisione) {
    salvaSubito();
    var f = formVuoto();
    ['data', 'matricola', 'tipoMotore', 'tipoMacchina', 'rifCliente', 'oreMotore', 'cliente', 'indirizzoCliente', 'lavori', 'noteInterne', 'luogo', 'lat', 'lon', 'precisione', 'firmatario'].forEach(function (k) {
      var v = loc ? loc[k] : { data: i.Data, matricola: i.Matricola, tipoMotore: i.TipoMotore, tipoMacchina: i.TipoMacchina, rifCliente: i.RifCliente, oreMotore: i.OreMotore, cliente: i.Cliente, indirizzoCliente: i.IndirizzoCliente,
        lavori: i.LavoriEseguiti, noteInterne: i.NoteInterne, luogo: i.LuogoIntervento, lat: i.Lat, lon: i.Lon, precisione: i.Precisione, firmatario: i.FirmatarioCliente }[k];
      if (v != null) f[k] = String(v);
    });
    if (loc && loc.foto && loc.foto.length) f.foto = loc.foto.slice();
    if (loc && loc.fotoNelPdf === false) f.fotoNelPdf = false;
    f.settore = settore; f.revisione = revisione; f.sostituisce = i.Commessa;
    form = f; salvaBozza();
    vai('nuovo', true); mostraForm();
  }
  $('btnAnnullaRifai').onclick = function () {
    var i = rapportoAperto, loc = rapportoLocale, settore = S();
    if (i && annullato(i) && puoRifare(i)) { apriRevisione(i, loc, settore, prossimaRevisione(i.Commessa)); return; }
    if (!i || !puoAnnullare(i)) return;
    if (!navigator.onLine) { toast('Per annullare un rapporto serve la connessione'); return; }
    if (!confirm('Annullare il rapporto ' + numLeg(i.Commessa) + '?\n\nNon viene cancellato: resta nell\'archivio segnato ANNULLATO. ' +
      'Subito dopo si apre il rapporto corretto con lo stesso numero (revisione), già compilato: lo controlli, lo fai firmare di nuovo e lo salvi.\n\n' +
      'Se avevi già mandato il PDF al cliente, mandagli poi quello nuovo.')) return;
    var motivo = prompt('Perché lo annulli? (es. ore motore sbagliate, cliente sbagliato)');
    if (motivo === null) return;
    motivo = motivo.trim();
    if (motivo.length < 3) { toast('Scrivi il motivo dell\'annullamento', 4000); return; }
    var btn = this; btn.disabled = true; btn.textContent = 'Annullo...';
    api('annullaIntervento', { commessa: i.Commessa, settore: settore, motivo: motivo }, 60).then(function (r) {
      if (!r.ok) throw new Error(r.errore || 'Annullamento non riuscito');
      // segno subito l'annullamento anche nei dati sul telefono (la sincronizzazione poi porta quelli del server)
      ((archivio[settore] || {}).interventi || []).concat(dati.interventi).forEach(function (x) { if (x.Commessa === i.Commessa) x.Stato = 'ANNULLATO'; });
      var segna = loc ? idb.put('rapporti', Object.assign({}, loc, { annullato: true })) : Promise.resolve();
      return segna.then(function () {
        apriRevisione(i, loc, settore, r.revisione);
        toast('Rapporto ' + numLeg(i.Commessa) + ' annullato: ora correggi e salva il ' + numLeg(r.revisione), 6000);
        sincronizza(false).then(function () {
          // ore/km del motore ricalcolati dal server senza il rapporto annullato
          if (form && form.revisione === r.revisione && vistaAttuale() === 'nuovo') { infoMotore(); controllaOre(); }
        });
      });
    }).catch(function (e) {
      toast('Non annullato: ' + (e.name === 'AbortError' ? 'connessione troppo lenta, riprova' : e.message), 6000);
    }).finally(function () { btn.disabled = false; if (rapportoAperto) disegnaRapporto(false); });
  };

  /* ---------------- storico ---------------- */
  $('sCerca').addEventListener('input', function () { disegnaStorico(); });
  function contiene(testo, q) { return !q || normT(testo).indexOf(q) >= 0 || String(testo).toLowerCase().indexOf(q.toLowerCase()) >= 0; }
  function disegnaStorico() {
    document.querySelectorAll('.schede-tab button').forEach(function (b) { b.classList.toggle('attivo', b.dataset.tab === tabStorico); });
    var q = $('sCerca').value.trim(), qn = normT(q), html = '';
    if (tabStorico === 'motori') {
      var mot = motoriTutti().filter(function (m) { return !q || contiene(m.Matricola, qn) || contiene(m.TipoMotore, qn) || contiene(m.TipoMacchina || '', qn) || contiene(m.RifCliente || '', qn) || contiene(m.Cliente, qn); });
      html = mot.map(function (m) {
        return '<button class="voce" data-motore="' + esc(m.Matricola) + '"><b>' + esc(m.Matricola) + '</b> ' + esc(m.TipoMotore || '') +
          '<div class="sub">' + esc([m.Cliente || '', testoMacchina(m.TipoMacchina, m.RifCliente)].filter(Boolean).join(' · ')) + (m.UltimeOre ? ' · ' + esc(m.UltimeOre) + ' ' + ST(S()).unita : '') + (m.UltimoIntervento ? ' · ultimo ' + esc(dataIt(m.UltimoIntervento)) : '') + '</div></button>';
      }).join('');
    } else if (tabStorico === 'interventi') {
      html = interventiTutti().filter(function (i) {
        return !q || [i.Commessa, i.Matricola, i.TipoMotore, i.TipoMacchina, i.RifCliente, i.Cliente, i.LavoriEseguiti, i.NoteInterne, i.Tecnico, i.Data, dataIt(i.Data)].some(function (x) { return String(x || '').toLowerCase().indexOf(q.toLowerCase()) >= 0 || (qn && normT(x).indexOf(qn) >= 0); });
      }).slice(0, 200).map(htmlIntervento).join('');
    } else {
      var mot2 = motoriTutti();
      html = clientiTutti().filter(function (c) { return contiene(c.RagioneSociale, qn) || contiene(c.Indirizzo, qn); }).map(function (c) {
        var n = mot2.filter(function (m) { return normT(m.Cliente) === normT(c.RagioneSociale); }).length;
        return '<button class="voce" data-cliente="' + esc(c.RagioneSociale) + '"><b>' + esc(c.RagioneSociale) + '</b><div class="sub">' + esc(c.Indirizzo || '') + ' · ' + n + ' ' + ST(S()).pluraleMin + '</div></button>';
      }).join('');
    }
    $('sLista').innerHTML = html || '<p class="vuoto">Nessun risultato</p>';
  }

  /* ---------------- scheda motore ---------------- */
  function disegnaMotore() {
    var k = normM(motoreAperto);
    var m = motoriTutti().filter(function (x) { return x.Matricola === k; })[0] || { Matricola: k };
    var st = ST(S());
    $('titolo').textContent = st.Oggetto + ' ' + k;
    $('mDati').innerHTML = '<dl><dt>' + st.chiave + '</dt><dd><b>' + esc(m.Matricola) + '</b></dd><dt>' + st.tipo + '</dt><dd>' + esc(m.TipoMotore || '') + '</dd>' +
      (m.TipoMacchina ? '<dt>Tipo macchina</dt><dd>' + esc(m.TipoMacchina) + '</dd>' : '') +
      (m.RifCliente ? '<dt>Rif. cliente</dt><dd>' + esc(m.RifCliente) + '</dd>' : '') +
      '<dt>Cliente</dt><dd>' + esc(m.Cliente || '') + '<br>' + esc(m.Indirizzo || '') + '</dd><dt>' + st.ultime + '</dt><dd>' + esc(m.UltimeOre || '-') + '</dd>' +
      '<dt>Ultimo intervento</dt><dd>' + esc(dataIt(m.UltimoIntervento)) + '</dd>' +
      (m.CartellaLink ? '<dt>Cartella</dt><dd><a target="_blank" rel="noopener" href="' + esc(m.CartellaLink) + '">Apri cartella Drive</a></dd>' : '') + '</dl>';
    var pr = promemoriaTutti().filter(function (p) { return normM(p.Matricola) === k; });
    $('mProm').innerHTML = pr.length ? pr.map(htmlPromemoria).join('') : '<p class="vuoto">Nessun promemoria</p>';
    var st = interventiTutti().filter(function (i) { return normM(i.Matricola) === k; });
    $('mStorico').innerHTML = st.length ? st.map(function (i) {
      return htmlIntervento(i).replace('</button>', (i.NoteInterne ? '<div class="nota-interna">' + esc(i.NoteInterne) + '</div>' : '') + '</button>');
    }).join('') : '<p class="vuoto">Nessun intervento</p>';
  }
  $('btnNuovoSuMotore').onclick = function () { apriNuovo(motoreAperto); };
  $('btnPromSuMotore').onclick = function () { vai('promemoria'); $('pMatricola').value = motoreAperto; $('pTesto').focus(); };

  /* ---------------- promemoria ---------------- */
  function disegnaPromemoria() {
    var l = promemoriaTutti();
    $('pLista').innerHTML = l.length ? l.map(htmlPromemoria).join('') : '<p class="vuoto">Nessun promemoria aperto</p>';
  }
  $('btnSalvaProm').onclick = function () {
    var p = { id: (S() === 'T' ? 'PT' : 'P') + Date.now() + sess.sigla, settore: S(), matricola: normM($('pMatricola').value), testo: $('pTesto').value.trim(), scadenzaData: $('pData').value, scadenzaOre: $('pOre').value };
    $('pErrore').textContent = '';
    if (!p.testo) { $('pErrore').textContent = 'Scrivi cosa ricordare'; return; }
    idb.put('coda', { tipo: 'salvaPromemoria', dati: p, creato: new Date().toISOString() }).then(caricaLocale).then(function () {
      $('pMatricola').value = ''; $('pTesto').value = ''; $('pData').value = ''; $('pOre').value = '';
      toast('Promemoria aggiunto'); aggiornaStato(); aggiornaVista(); sincronizza(false);
    });
  };
  function chiudiPromemoria(id) {
    if (!confirm('Segnare il promemoria come fatto?')) return;
    var inCoda = coda.filter(function (c) { return c.tipo === 'salvaPromemoria' && c.dati.id === id; })[0];
    var op = inCoda ? idb.del('coda', inCoda.id) : idb.put('coda', { tipo: 'chiudiPromemoria', dati: { id: id, settore: S() }, creato: new Date().toISOString() });
    op.then(caricaLocale).then(function () { aggiornaStato(); aggiornaVista(); sincronizza(false); });
  }

  /* ---------------- impostazioni: firma salvata e sblocco con impronta ---------------- */
  // La firma del tecnico sta sul dispositivo (chiave firma:<sigla>) e una copia va nella cartella privata
  // "Firme tecnici" su Drive: così arriva da sola su tutti i dispositivi dello stesso tecnico.
  // { img, quando, agg = versione arrivata da Google, daInviare = true | 'elimina' finché Google non l'ha ricevuta }
  var firmaSalvata = null;
  function imgFirma(s) { return /^data:image\/(jpeg|png);base64,[A-Za-z0-9+\/]+=*$/.test(String(s || '')) ? s : ''; }
  function ricaricaFirma() {
    if (!sess) return Promise.resolve();
    return idb.get('kv', 'firma:' + sess.sigla).then(function (r) { firmaSalvata = r && imgFirma(r.img) ? r : null; }).catch(function () {});
  }
  function salvaFirmaTecnico(img) {
    if (!sess || !sess.sigla) return Promise.resolve();
    var ora = new Date().toISOString();
    var rec = imgFirma(img) ? { img: img, quando: ora, daInviare: true } : { img: '', quando: ora, daInviare: 'elimina' };
    firmaSalvata = rec.img ? rec : null;
    return idb.put('kv', rec, 'firma:' + sess.sigla).then(function () {
      // la mando subito; senza campo parte alla prossima sincronizzazione
      if (navigator.onLine) inviaFirma().then(ricaricaFirma).then(function () { if (vistaAttuale() === 'impostazioni') disegnaFirmaSalvata(); });
    });
  }
  var firmaInVolo = null;  // un invio alla volta: se Google e' lento non ne partono altri uguali
  function inviaFirma() {
    if (!sess) return Promise.resolve();
    if (firmaInVolo) return firmaInVolo;
    var sigla = sess.sigla, k = 'firma:' + sigla;
    firmaInVolo = idb.get('kv', k).then(function (loc) {
      if (!loc || !(loc.daInviare || (imgFirma(loc.img) && !loc.agg))) return;
      var elimina = loc.daInviare === 'elimina';
      return api('salvaFirma', { img: elimina ? '' : loc.img }, 60).then(function (r) {
        if (!r || !r.ok) return;  // si riprova alla prossima sincronizzazione
        return idb.get('kv', k).then(function (cur) {
          // se intanto è stata cambiata di nuovo, parte al prossimo giro
          if (!sess || sess.sigla !== sigla || !cur || cur.quando !== loc.quando) return;
          return elimina ? idb.del('kv', k) : idb.put('kv', { img: cur.img, quando: cur.quando, agg: r.agg }, k);
        });
      });
    }).catch(function () { /* senza campo: riprovo dopo */ }).then(function () { firmaInVolo = null; });
    return firmaInVolo;
  }
  // firma arrivata da Google con la sincronizzazione (cambiata o eliminata su un altro dispositivo, o dall'ufficio)
  function riceviFirma(f) {
    if (!f || !sess) return Promise.resolve();
    var k = 'firma:' + sess.sigla;
    return idb.get('kv', k).then(function (loc) {
      if (loc && (loc.daInviare || (imgFirma(loc.img) && !loc.agg))) return;  // vince la modifica fatta qui, non ancora inviata
      if (!f.agg) { if (loc) return idb.del('kv', k); return; }
      if (loc && loc.agg === f.agg) return;
      if (!imgFirma(f.img)) return;
      return idb.put('kv', { img: f.img, quando: f.agg, agg: f.agg }, k);
    }).catch(function () {});
  }
  /* ---------------- impostazioni: dispositivo, versione, sezione all'avvio ---------------- */
  function disegnaImpostazioni() {
    if (!sess) return;
    $('iChi').textContent = 'Tecnico: ' + (sess.nome || sess.sigla) + ' (' + sess.sigla + ')';
    $('iVersione').textContent = 'App versione ' + VERSIONE + (dati.aggiornato ? ' · dati aggiornati il ' + new Date(dati.aggiornato).toLocaleString('it-IT') : '');
    disegnaAgg();
    var pref = localStorage.getItem('vp_pref') || '';
    document.querySelectorAll('input[name="iPref"]').forEach(function (r) { r.checked = r.value === pref; });
  }
  document.querySelectorAll('input[name="iPref"]').forEach(function (r) {
    r.onchange = function () {
      if (!r.checked) return;
      if (r.value) localStorage.setItem('vp_pref', r.value); else localStorage.removeItem('vp_pref');
      toast(r.value ? 'All\'avvio si apre ' + ST(r.value).nome : 'All\'avvio l\'app chiede quale sezione aprire');
    };
  });

  function disegnaFirmaSalvata() {
    if (!sess) return;
    var f = firmaSalvata && imgFirma(firmaSalvata.img), daInviare = f && (firmaSalvata.daInviare || !firmaSalvata.agg);
    $('iFirma').innerHTML = f ? '<img src="' + f + '" alt="firma salvata"><small>Salvata il ' + esc(new Date(firmaSalvata.quando).toLocaleDateString('it-IT')) +
      (daInviare ? ' · arriverà sugli altri tuoi dispositivi appena c\'è connessione' : '') + '</small>'
      : '<p class="vuoto">Nessuna firma salvata: nei rapporti firmi ogni volta.</p>';
    $('btnFirmaSalva').textContent = f ? 'Cambia la firma' : 'Disegna la firma';
    $('btnFirmaElimina').hidden = !f; $('btnFirmaSalva').style.gridColumn = f ? '' : '1 / -1';
  }
  $('btnFirmaSalva').onclick = function () { apriFirma('salvata'); };
  $('btnFirmaElimina').onclick = function () {
    if (!confirm('Eliminare la firma salvata?\n\nViene tolta anche dagli altri tuoi dispositivi. Nei prossimi rapporti dovrai firmare ogni volta. I rapporti già fatti o già iniziati non cambiano.')) return;
    salvaFirmaTecnico('').then(function () { toast('Firma eliminata'); disegnaFirmaSalvata(); });
  };

  // Sblocco con impronta / volto / Windows Hello (WebAuthn). È una comodità al posto del PIN:
  // l'impronta non arriva mai all'app, la controlla il dispositivo, che risponde con una firma digitale.
  // Funziona con le impronte o il volto registrati nel dispositivo e, dove il dispositivo lo permette,
  // anche con il suo codice di sblocco. Il PIN dell'app funziona sempre.
  var bioPronto = 0;  // dopo il PIN giusto, per 2 minuti il tasto chiede subito l'impronta
  function nomeBio() {
    var ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'Face ID / Touch ID';
    if (/Windows/.test(ua)) return 'Windows Hello';
    if (/Macintosh/.test(ua)) return 'Touch ID';
    return 'impronta';
  }
  function conBio() { var n = nomeBio(); return n === 'impronta' ? 'l\'impronta' : n; }
  function bioDisponibile() {
    if (!window.PublicKeyCredential || !PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable || !crypto.subtle || !window.isSecureContext) return Promise.resolve(false);
    return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(function () { return false; });
  }
  // il browser sa creare la chiave anche quando il dispositivo dice "non disponibile" (si puo' provare)
  function bioProvabile() {
    return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create && crypto.subtle && window.isSecureContext);
  }
  var bioSoloProva = false;  // il dispositivo dice "non pronto" ma si puo' provare (iPhone)
  var AIUTO_BIO_IOS = 'Su iPhone controlla Impostazioni > Generali > Riempimento automatico e password: deve essere acceso il riempimento automatico di password e passkey, con «Password».';
  function bioAttivo() {
    try {
      var b = JSON.parse(localStorage.getItem('vp_bio') || 'null');
      return b && b.id && sess && sess.chiave && b.sigla === sess.sigla && b.dispositivo === sess.dispositivo ? b : null;
    } catch (e) { return null; }
  }
  function b64u(buf) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function daB64u(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); }
  // firma ECDSA in formato DER (30 .. 02 len r 02 len s) -> r||s da 32+32 byte, come la vuole WebCrypto
  function derARaw(der) {
    if (der[0] !== 0x30) throw new Error('firma non valida');
    var i = 2 + (der[1] & 0x80 ? der[1] & 0x7f : 0), out = new Uint8Array(64);
    for (var n = 0; n < 2; n++) {
      if (der[i] !== 0x02) throw new Error('firma non valida');
      var len = der[i + 1], v = der.slice(i + 2, i + 2 + len);
      if (!len || v.length !== len) throw new Error('firma non valida');
      while (v.length > 32 && v[0] === 0) v = v.slice(1);
      if (v.length > 32) throw new Error('firma non valida');
      out.set(v, n * 32 + 32 - v.length);
      i += 2 + len;
    }
    return out;
  }
  function attivaBio() {
    return navigator.credentials.create({ publicKey: {
      rp: { name: 'Interventi esterni Gasparato' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: (sess.sigla + ' ' + (sess.nome || '')).trim().slice(0, 60), displayName: (sess.nome || sess.sigla) + ' - Interventi Gasparato' },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged', requireResidentKey: false },
      attestation: 'none', timeout: 120000
    } }).then(function (c) {
      if (!c || !c.rawId) throw new Error('nessuna chiave');
      var r = c.response, pk = '', alg = 0;
      try {
        alg = r.getPublicKeyAlgorithm ? r.getPublicKeyAlgorithm() : 0;
        var k = r.getPublicKey ? r.getPublicKey() : null;
        if (k && (alg === -7 || alg === -257)) pk = b64u(k);
      } catch (e) { pk = ''; }
      var b = { sigla: sess.sigla, dispositivo: sess.dispositivo, id: b64u(c.rawId), pk: pk, alg: pk ? alg : 0, creato: new Date().toISOString() };
      localStorage.setItem('vp_bio', JSON.stringify(b));
      return b;
    });
  }
  function verificaBio() {
    var b = bioAttivo();
    if (!b) return Promise.reject(new Error('non attivo'));
    var sfida = crypto.getRandomValues(new Uint8Array(32));
    return navigator.credentials.get({ publicKey: {
      challenge: sfida, rpId: location.hostname, userVerification: 'required', timeout: 120000,
      allowCredentials: [{ type: 'public-key', id: daB64u(b.id), transports: ['internal'] }]
    } }).then(function (c) {
      if (!c || b64u(c.rawId) !== b.id) throw new Error('chiave diversa');
      var r = c.response, ad = new Uint8Array(r.authenticatorData), cd = JSON.parse(new TextDecoder().decode(r.clientDataJSON));
      if (cd.type !== 'webauthn.get' || cd.challenge !== b64u(sfida) || cd.origin !== location.origin) throw new Error('risposta non valida');
      if (ad.length < 37 || (ad[32] & 0x05) !== 0x05) throw new Error('impronta non verificata');  // presenza + verifica dell'utente
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(location.hostname)).then(function (h) {
        if (b64u(h) !== b64u(ad.slice(0, 32))) throw new Error('sito diverso');
        if (!b.pk) return true;
        return crypto.subtle.digest('SHA-256', r.clientDataJSON).then(function (hc) {
          var firmati = new Uint8Array(ad.length + 32); firmati.set(ad); firmati.set(new Uint8Array(hc), ad.length);
          var rsa = b.alg === -257;
          return crypto.subtle.importKey('spki', daB64u(b.pk), rsa ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } : { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']).then(function (k) {
            return crypto.subtle.verify(rsa ? { name: 'RSASSA-PKCS1-v1_5' } : { name: 'ECDSA', hash: 'SHA-256' }, k, rsa ? r.signature : derARaw(new Uint8Array(r.signature)), firmati);
          });
        });
      }).then(function (ok) { if (!ok) throw new Error('firma non valida'); return true; });
    });
  }
  // chiede al gestore delle passkey (Google, Apple, Windows) di togliere la chiave non più usata
  function dimenticaChiaveBio(b) {
    try {
      if (b && b.id && window.PublicKeyCredential && PublicKeyCredential.signalUnknownCredential)
        PublicKeyCredential.signalUnknownCredential({ rpId: location.hostname, credentialId: b.id }).catch(function () {});
    } catch (e) { /* non supportato: pazienza */ }
  }
  function disegnaBio() {
    var nome = nomeBio(), b = bioAttivo();
    $('iBioTitolo').textContent = 'Sblocco con ' + nome;
    $('iErrore').textContent = ''; $('iBioPin').hidden = true; $('iPin').value = ''; pinBioOk = '';
    $('iBioNota').textContent = 'Da sapere: funziona con le impronte (o il volto) registrate nel dispositivo e, se il dispositivo lo permette, anche con il suo codice di sblocco. ' +
      'Chi conosce il codice di sblocco del dispositivo può quindi aprire anche l\'app: non darlo ad altri. Il PIN dell\'app funziona sempre.';
    if (b) {
      $('iBioStato').innerHTML = '<b>Attivo</b> su questo dispositivo dal ' + esc(new Date(b.creato).toLocaleDateString('it-IT')) + '. Quando l\'app si blocca puoi aprirla con ' + esc(nome) + ' oppure col PIN.';
      $('btnBio').hidden = false; $('btnBio').classList.remove('primario'); $('btnBio').textContent = 'Disattiva sblocco con ' + nome;
      return;
    }
    $('btnBio').hidden = true; $('btnBio').classList.add('primario');
    $('iBioStato').textContent = 'Controllo se questo dispositivo lo permette...';
    bioDisponibile().then(function (si) {
      if (bioAttivo() || vistaAttuale() !== 'impostazioni' || !$('iBioPin').hidden) return;
      bioSoloProva = !si;
      if (!si && !(IOS && bioProvabile())) { $('iBioStato').textContent = 'Su questo dispositivo o con questo browser non è disponibile: continua a usare il PIN.'; $('iBioNota').textContent = ''; return; }
      if (!si) {
        // l'iPhone (da iOS 26.2) dice "disponibile" solo se e' acceso il salvataggio delle passkey: si puo' provare lo stesso
        $('iBioStato').textContent = 'Il dispositivo dice che lo sblocco con ' + nome + ' non è pronto.' + (IOS ? ' ' + AIUTO_BIO_IOS : '') +
          ' Puoi provare lo stesso: se non funziona, continua a usare il PIN.';
        $('btnBio').hidden = false; $('btnBio').classList.remove('primario');
        $('btnBio').textContent = 'Prova comunque ad attivare ' + nome;
        return;
      }
      $('iBioStato').textContent = 'Non attivo. Se lo attivi, quando l\'app si blocca puoi aprirla con ' + nome + ' invece di scrivere il PIN.';
      $('btnBio').hidden = false;
      $('btnBio').textContent = 'Attiva sblocco con ' + nome;
    });
  }
  // attiva l'impronta: va chiamata direttamente dentro un tocco (l'iPhone lo pretende)
  function attivaBioOra(btn) {
    $('iErrore').textContent = '';
    if (btn) btn.disabled = true;
    return attivaBio().then(function () {
      bioPronto = 0; pinBioOk = '';
      toast('Sblocco con ' + nomeBio() + ' attivato', 4000);
      if (vistaAttuale() === 'impostazioni') disegnaBio();
      return true;
    }).catch(function (e) {
      if (vistaAttuale() === 'impostazioni') {
        $('iBioPin').hidden = true; $('btnBio').hidden = false;
        $('btnBio').textContent = bioSoloProva ? 'Prova comunque ad attivare ' + nomeBio() : bioPronto > Date.now() ? 'Tocca qui e conferma con ' + nomeBio() : 'Attiva sblocco con ' + nomeBio();
        $('iErrore').textContent = (e && e.name === 'NotAllowedError' ? 'Annullato o tempo scaduto: tocca di nuovo il tasto per riprovare.'
          : 'Non è stato possibile attivarlo su questo dispositivo (' + (e && (e.name || e.message) || 'errore') + '). Continua a usare il PIN.') +
          (IOS && !bioSoloProva ? ' Se la richiesta del ' + nomeBio() + ' non compare: ' + AIUTO_BIO_IOS.replace(/^Su iPhone c/, 'c') : '');
      }
      return false;
    }).finally(function () { if (btn) btn.disabled = false; });
  }
  // Primo accesso (attivazione o primo sblocco col PIN): se il dispositivo ha impronta / Face ID / Windows Hello
  // propone una volta sola di usarla. Con "No, grazie" non lo chiede piu' (resta nelle Impostazioni).
  function proponiBio() {
    if (!sess || bioAttivo() || localStorage.getItem('vp_bio_chiesto_' + sess.sigla)) return;
    bioDisponibile().then(function (si) {
      if (!si || !sess || bloccata || bioAttivo() || $('dlgBio').open || !$('aggObbl').hidden) return;
      var nome = nomeBio();
      $('dbTitolo').textContent = 'Vuoi entrare con ' + (nome === 'impronta' ? 'l\'impronta' : nome) + '?';
      $('dbTesto').textContent = 'Questo dispositivo ha lo sblocco con ' + nome + '. Se lo attivi, quando l\'app si blocca la apri con ' + (nome === 'impronta' ? 'l\'impronta' : nome) +
        ' invece di scrivere il PIN. Il PIN funziona sempre. Te lo chiedo solo questa volta: puoi cambiarlo quando vuoi dalle Impostazioni (ingranaggio in alto).';
      $('dlgBio').showModal();
    });
  }
  var bioSenzaRisposta = false;  // chiuso dal blocco automatico: non conta come risposta
  $('dlgBio').addEventListener('close', function () {
    if (bioSenzaRisposta) { bioSenzaRisposta = false; return; }
    if (sess) localStorage.setItem('vp_bio_chiesto_' + sess.sigla, '1');
  });
  $('dbSi').onclick = function () {
    var btn = this;
    // dentro il tocco: subito la richiesta dell'impronta
    var p = attivaBio();
    btn.disabled = true;
    p.then(function () {
      bioPronto = 0;
      toast('Sblocco con ' + nomeBio() + ' attivato. Lo trovi nelle Impostazioni (ingranaggio in alto).', 5000);
    }).catch(function () {
      toast('Non attivato. Puoi farlo quando vuoi dalle Impostazioni (ingranaggio in alto).', 5000);
    }).finally(function () { btn.disabled = false; if ($('dlgBio').open) $('dlgBio').close(); });
  };
  $('dbNo').onclick = function () {
    $('dlgBio').close();
    toast('Va bene. Se cambi idea lo trovi nelle Impostazioni (ingranaggio in alto).', 4000);
  };
  $('btnBio').onclick = function () {
    $('iErrore').textContent = '';
    var b = bioAttivo();
    if (b) {
      if (!confirm('Disattivare lo sblocco con ' + nomeBio() + '? Per aprire l\'app servirà di nuovo il PIN.')) return;
      localStorage.removeItem('vp_bio'); dimenticaChiaveBio(b);
      toast('Sblocco con ' + nomeBio() + ' disattivato'); disegnaBio();
      return;
    }
    // PIN appena scritto (sblocco, attivazione o qui sotto): l'impronta si chiede subito, con questo tocco
    if (bioPronto > Date.now()) { attivaBioOra(this); return; }
    // altrimenti prima il PIN dell'app, per essere sicuri che sia il tecnico
    $('btnBio').hidden = true; $('iBioPin').hidden = false; $('iPin').value = ''; pinBioOk = '';
    $('btnBioPin').textContent = 'Attiva con ' + nomeBio(); $('iPin').focus();
  };
  // il PIN si controlla gia' mentre si scrive (senza dire niente): cosi' al tocco su "Attiva" l'impronta
  // parte subito, dentro il tocco. Un PIN sbagliato conta come errore solo quando si tocca il tasto.
  var pinBioOk = '', timerPinBio = null;
  $('iPin').addEventListener('input', function () {
    clearTimeout(timerPinBio); pinBioOk = '';
    var pin = $('iPin').value.trim();
    if (!pin || !sess) return;
    timerPinBio = setTimeout(function () {
      if (!sess) return;
      hashPinLocale(pin, sess.pinSale).then(function (h) { if (sess && h === sess.pinHash && $('iPin').value.trim() === pin) pinBioOk = pin; }).catch(function () {});
    }, 150);
  });
  function controllaPinBio() {
    var pin = $('iPin').value.trim();
    if (!pin || !sess) return;
    clearTimeout(timerPinBio);
    $('iErrore').textContent = '';
    if (pinBioOk && pinBioOk === pin) {
      // PIN gia' controllato: impronta subito, dentro il tocco
      localStorage.removeItem('vp_errpin'); bioPronto = Date.now() + 120000; $('iPin').value = '';
      attivaBioOra($('btnBioPin'));
      return;
    }
    $('btnBioPin').disabled = true;
    hashPinLocale(pin, sess.pinSale).then(function (h) {
      if (!sess) return;
      if (h === sess.pinHash) {
        localStorage.removeItem('vp_errpin'); bioPronto = Date.now() + 120000; $('iPin').value = '';
        // il controllo ha richiesto un attimo: su Android e PC l'impronta parte lo stesso,
        // sull'iPhone se serve compare "Tocca qui e conferma"
        attivaBioOra(null);
        return;
      }
      // i PIN sbagliati contano come nella schermata di blocco
      var n = Number(localStorage.getItem('vp_errpin') || 0) + 1;
      localStorage.setItem('vp_errpin', String(n));
      if (n >= MAX_ERR_PIN) { cancellaTutto('Troppi PIN sbagliati: per sicurezza i dati sono stati cancellati da questo dispositivo. Chiedi un nuovo codice all\'ufficio.', CONSERVA_DOPO_PIN); return; }
      $('iPin').value = '';
      $('iErrore').textContent = 'PIN sbagliato. Tentativi rimasti: ' + (MAX_ERR_PIN - n) + (MAX_ERR_PIN - n <= 3 ? ' (poi i dati vengono cancellati)' : '');
    }).finally(function () { $('btnBioPin').disabled = false; });
  }
  // "Esci": torna subito alla pagina di accesso (PIN o impronta), anche dopo aver chiuso e riaperto l'app.
  // Non disattiva il dispositivo e non cancella niente: i dati restano qui, protetti dal PIN.
  function esci() {
    if (!sess || !sess.pinHash || bloccata) return;
    localStorage.setItem('vp_attivita', '0');
    blocca(true);
  }
  $('btnBloccaOra').onclick = esci;
  $('btnLogout').onclick = esci;
  $('btnBioPin').onclick = controllaPinBio;
  $('iPin').addEventListener('keydown', function (e) { if (e.key === 'Enter') controllaPinBio(); });

  /* ---------------- aggiornamenti dell'app ---------------- */
  // L'app si apre subito dalla copia sul dispositivo e in sottofondo controlla se c'e' una versione nuova.
  // - normale: compare la striscia "E' pronta una nuova versione" (si aggiorna quando si vuole;
  //   se non si tocca, parte da sola alla prossima apertura)
  // - obbligatoria (importante o di sicurezza): nel file versione.json la "minima" e' piu' alta di questa
  //   versione, oppure Google rifiuta questa versione. L'app resta bloccata finche' non si e' aggiornata.
  var regSW = null, swNuovo = null, aggiornando = false, ultimoControlloAgg = 0, timerObbl = null, timerAgg = null, vuoleAgg = false;
  // dalla 1.35: subito dopo una pubblicazione GitHub puo' dare per qualche minuto i file vecchi e lo scaricamento si ferma;
  // allora riprovo da solo dopo 3 minuti (al massimo 5 volte di fila)
  var riprovaAggN = 0, timerRiprovaAgg = null, versioneSito = '';
  function riprovaAgg() {
    if (timerRiprovaAgg || riprovaAggN >= 5 || swNuovo) return;
    riprovaAggN++;
    timerRiprovaAgg = setTimeout(function () { timerRiprovaAgg = null; controllaAggiornamenti(true); }, 180000);
  }
  function confrontaVersioni(a, b) {
    var x = String(a || '0').split('.'), y = String(b || '0').split('.');
    for (var i = 0; i < Math.max(x.length, y.length); i++) {
      var d = (Number(x[i]) || 0) - (Number(y[i]) || 0);
      if (d) return d < 0 ? -1 : 1;
    }
    return 0;
  }
  function segnaMinima(m) {
    m = String(m || '');
    if (!/^\d{1,3}(\.\d{1,3}){0,3}$/.test(m)) return;
    if (confrontaVersioni(VERSIONE, m) < 0) localStorage.setItem('vp_minima', m); else localStorage.removeItem('vp_minima');
  }
  function obbligatorio() {
    var m = localStorage.getItem('vp_minima');
    return !!m && confrontaVersioni(VERSIONE, m) < 0;
  }
  function controllaAggiornamenti(subito) {
    if (obbligatorio()) mostraObbligatorio();
    if (!navigator.onLine || (!subito && Date.now() - ultimoControlloAgg < 60000)) return Promise.resolve();
    ultimoControlloAgg = Date.now();
    var sw = regSW ? regSW.update().catch(function () {}) : Promise.resolve();
    var info = fetch('versione.json?t=' + Date.now(), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (v) {
        if (v && v.versione) versioneSito = String(v.versione);
        if (v && v.minima) { segnaMinima(v.minima); if (obbligatorio()) mostraObbligatorio(); }
      })
      .catch(function () {});
    return Promise.all([sw, info]).then(function () {
      // il sito dice che c'e' una versione piu' nuova, ma non si sta scaricando niente: riprovo tra poco
      if (versioneSito && confrontaVersioni(VERSIONE, versioneSito) < 0 && !swNuovo && !(regSW && (regSW.installing || regSW.waiting))) riprovaAgg();
    });
  }
  // chiede alla versione scaricata che numero e'
  function versioneDiSW(w) {
    return new Promise(function (ok) {
      var canale = new MessageChannel(), t = setTimeout(function () { ok(''); }, 3000);
      canale.port1.onmessage = function (e) { clearTimeout(t); ok(e.data && e.data.versione || ''); };
      try { w.postMessage({ tipo: 'versione' }, [canale.port2]); } catch (err) { clearTimeout(t); ok(''); }
    });
  }
  function nuovoSW(w, avvio) {
    versioneDiSW(w).then(function (v) {
      // l'avviso di prima era per una versione che nel frattempo e' stata sostituita
      // (GitHub, subito dopo una pubblicazione, puo' dare per qualche minuto i file vecchi): lo tolgo
      if (swNuovo && swNuovo !== w && swNuovo.state === 'redundant') { swNuovo = null; nascondiBanner(); }
      // e' la stessa versione che sta gia' girando: la attivo senza riaprire
      if (v && v === VERSIONE) { w.postMessage({ tipo: 'attiva' }); disegnaAgg(); return; }
      // una versione PIU' VECCHIA (copia vecchia di GitHub): non la propongo, e tra un minuto riscarico quella giusta
      if (v && confrontaVersioni(v, VERSIONE) < 0) { setTimeout(function () { controllaAggiornamenti(true); }, 60000); disegnaAgg(); return; }
      swNuovo = w; riprovaAggN = 0; clearTimeout(timerRiprovaAgg); timerRiprovaAgg = null;
      if (avvio || obbligatorio() || vuoleAgg) applicaAggiornamento();
      else { $('aggBanner').hidden = false; document.body.classList.add('con-banner'); }
      disegnaAgg();
    });
  }
  function nascondiBanner() {
    $('aggBanner').hidden = true; document.body.classList.remove('con-banner');
    $('btnAggBanner').disabled = false; $('btnAggBanner').textContent = 'Aggiorna';
  }
  // la versione nuova davvero pronta: gia' scaricata, in attesa, e controllata che sia piu' nuova di questa
  function inAttesa() {
    return swNuovo && swNuovo.state === 'installed' ? swNuovo : null;
  }
  // barra di avanzamento dell'aggiornamento
  function passoAgg(perc, testo) {
    // la barra va solo avanti
    if (!$('aggCorso').hidden) perc = Math.max(perc, Number($('aggBarra').value) || 0);
    $('aggCorso').hidden = false; $('btnAggChiudi').hidden = true;
    $('aggBarra').value = perc; $('aggPerc').textContent = perc + '%'; $('aggPasso').textContent = testo;
  }
  function applicaAggiornamento() {
    var w = inAttesa();
    if (!w || aggiornando) return;
    aggiornando = true; vuoleAgg = false; clearTimeout(timerAgg);
    passoAgg(25, 'Salvo il lavoro in corso…');
    // l'intervento che si sta scrivendo resta salvato tra quelli non finiti
    Promise.resolve(salvaSubito()).catch(function () {}).then(function () {
      passoAgg(60, 'Avvio la versione nuova…');
      w.postMessage({ tipo: 'attiva' });
      // se dopo 12 secondi l'app non si e' riaperta, la riapro io
      timerAgg = setTimeout(aggNonRiuscito, 12000);
    });
  }
  function aggNonRiuscito() {
    clearTimeout(timerAgg);
    // primo tentativo andato a vuoto: riapro l'app, all'apertura la versione nuova parte da sola
    if (!sessionStorage.getItem('vp_aggRiprova')) {
      sessionStorage.setItem('vp_aggRiprova', '1');
      passoAgg(80, 'Riapro l\'app…'); ricarica(); return;
    }
    // secondo tentativo: non insisto, si lavora con la versione di adesso
    sessionStorage.removeItem('vp_aggRiprova');
    aggiornando = false; vuoleAgg = false;
    $('aggPasso').textContent = 'Non sono riuscito ad aggiornare adesso. Puoi continuare a lavorare: riprovo da solo alla prossima apertura dell\'app.';
    $('btnAggChiudi').hidden = false;
  }
  $('btnAggChiudi').onclick = function () { $('aggCorso').hidden = true; nascondiBanner(); disegnaAgg(); };
  function mostraObbligatorio() {
    $('aggObbl').hidden = false;
    $('btnAggRiprova').hidden = true;
    $('aggObblTesto').textContent = navigator.onLine ? 'Sto scaricando la nuova versione dell\'app: si riapre da sola tra pochi secondi.'
      : 'Collegati a internet: l\'app scarica la nuova versione e si riapre da sola.';
    // la versione in attesa parte solo dopo aver controllato che sia piu' nuova (mai tornare indietro)
    if (!swNuovo && regSW && regSW.waiting) nuovoSW(regSW.waiting, true);
    if (inAttesa()) { applicaAggiornamento(); return; }
    clearTimeout(timerObbl);
    timerObbl = setTimeout(function () {
      $('btnAggRiprova').hidden = false;
      $('aggObblTesto').textContent = 'La nuova versione non è ancora arrivata. Controlla la connessione e tocca Riprova.';
    }, 30000);
  }
  $('btnAggRiprova').onclick = function () { ricarica(); };
  $('btnAggBanner').onclick = function () {
    if (vistaAttuale() === 'nuovo' && form && !confirm('Aggiornare adesso? L\'intervento che stai scrivendo resta salvato tra quelli non finiti nella pagina iniziale.')) return;
    $('btnAggBanner').disabled = true; $('btnAggBanner').textContent = 'Aggiorno...';
    if (inAttesa()) { applicaAggiornamento(); return; }
    // l'avviso era rimasto, ma la versione nuova non e' piu' pronta: la riscarico e parte appena arriva
    if (!navigator.onLine) { nascondiBanner(); swNuovo = null; disegnaAgg(); toast('Senza connessione non posso aggiornare: riprovo quando torna internet', 4000); return; }
    vuoleAgg = true; swNuovo = null;
    passoAgg(10, 'Scarico la versione nuova…');
    controllaAggiornamenti(true);
    clearTimeout(timerAgg); timerAgg = setTimeout(aggNonRiuscito, 30000);
  };
  function disegnaAgg() {
    if (!$('iAgg')) return;
    if (swNuovo && swNuovo.state === 'redundant') swNuovo = null;
    $('iAgg').textContent = swNuovo ? 'È pronta una nuova versione dell\'app.' : regSW ? 'Hai l\'ultima versione controllata.' : '';
    $('btnAggCerca').textContent = swNuovo ? 'Aggiorna adesso' : 'Cerca aggiornamenti';
    $('btnAggCerca').classList.toggle('primario', !!swNuovo);
  }
  $('btnAggCerca').onclick = function () {
    if (swNuovo) { $('btnAggBanner').onclick(); return; }
    if (!navigator.onLine) { toast('Senza connessione non posso controllare'); return; }
    var b = this; b.disabled = true; b.textContent = 'Controllo...';
    controllaAggiornamenti(true).then(function () {
      // se c'e' una versione nuova la sta scaricando: aspetto un attimo che finisca
      return new Promise(function (ok) { setTimeout(ok, regSW && (regSW.installing || regSW.waiting) ? 4000 : 300); });
    }).then(function () {
      b.disabled = false; disegnaAgg();
      if (!swNuovo) toast(regSW && regSW.installing ? 'Sto scaricando la nuova versione...' : 'Hai già l\'ultima versione (' + VERSIONE + ')');
    });
  };
  function avviaAggiornamenti() {
    if (obbligatorio()) mostraObbligatorio();
    if (!('serviceWorker' in navigator)) { controllaAggiornamenti(true); return; }
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!aggiornando) return;
      clearTimeout(timerAgg); passoAgg(100, 'Fatto, riapro l\'app…'); ricarica();
    });
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      regSW = reg;
      // una versione nuova gia' scaricata l'ultima volta: all'apertura si attiva subito
      if (reg.waiting && navigator.serviceWorker.controller) nuovoSW(reg.waiting, true);
      reg.addEventListener('updatefound', function () {
        var w = reg.installing;
        if (!w) return;
        w.addEventListener('statechange', function () {
          if (w.state === 'installed' && navigator.serviceWorker.controller) nuovoSW(w);
          // scaricamento non riuscito (es. GitHub da' ancora i file vecchi): riprovo da solo tra qualche minuto
          else if (w.state === 'redundant' && !reg.installing && !reg.waiting) riprovaAgg();
        });
      });
      controllaAggiornamenti(true);
    }).catch(function () { controllaAggiornamenti(true); });
  }

  /* ---------------- avvio ---------------- */
  $('btnIndietro').onclick = function () { history.back(); };
  $('statoRete').onclick = function () { sincronizza(true); };
  window.addEventListener('online', function () { aggiornaStato(); sincronizza(false); });
  window.addEventListener('offline', aggiornaStato);
  setInterval(function () { if (coda.some(function (c) { return !c.errore; })) sincronizza(false); }, 120000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { sincronizza(false); controllaAggiornamenti(); } else Promise.resolve(salvaSubito()).then(caricaBozze); });
  // PC: la finestra resta visibile dietro le altre e non si "riapre": sincronizzo quando torna in primo piano (al massimo una volta al minuto)
  window.addEventListener('focus', function () { if (sess && !document.hidden && Date.now() - ultimaSincro > 60000) sincronizza(false); });
  window.addEventListener('online', function () { controllaAggiornamenti(true); });
  // dalla 1.35: l'app resta aperta per ore (soprattutto sul PC) e non si "riapre": cerco gli aggiornamenti
  // anche ogni 30 minuti mentre si vede e quando la finestra torna in primo piano (al massimo una volta al minuto)
  setInterval(function () { if (!document.hidden) controllaAggiornamenti(); }, 30 * 60000);
  window.addEventListener('focus', function () { if (!document.hidden) controllaAggiornamenti(); });
  // l'app si e' appena aggiornata? (prima volta con la 1.28: se c'era gia' un accesso, veniva da una versione precedente)
  var verVista = localStorage.getItem('vp_verVista');
  var avvisoVersione = (verVista ? confrontaVersioni(verVista, VERSIONE) < 0 : !!localStorage.getItem('vp_sess')) ? 'App aggiornata alla versione ' + VERSIONE : '';
  localStorage.setItem('vp_verVista', VERSIONE);
  if (avvisoVersione) sessionStorage.removeItem('vp_aggRiprova');
  else if (sessionStorage.getItem('vp_aggRiprova')) {
    // riaperta da sola dopo un aggiornamento che non partiva: riprovo appena la versione nuova e' pronta
    vuoleAgg = true; passoAgg(85, 'Riprovo l\'aggiornamento…');
    timerAgg = setTimeout(aggNonRiuscito, 30000);
  }
  avviaAggiornamenti();
  // PC: chi chiude la finestra prima che i rapporti siano partiti riceve l'avviso del browser
  // (cosi' non li ritrova "non finiti" su un altro dispositivo). Non scatta quando l'app si riapre da sola per aggiornarsi.
  window.addEventListener('beforeunload', function (e) {
    if (ricaricoIo || !sess) return;
    if (!coda.some(function (c) { return c.tipo === 'salvaIntervento' && !c.errore; })) return;
    e.preventDefault(); e.returnValue = '';
  });
  window.addEventListener('pagehide', function () {
    // la pagina si sta ricaricando mentre si scrive: copia veloce di quello che non e' ancora salvato
    if (bozzaTimer && form && vistaAttuale() === 'nuovo') { try { sessionStorage.setItem('vp_bozzaUscita', JSON.stringify(form)); } catch (e) { /* troppo grande (foto) */ } }
    salvaSubito();
  });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

  caricaLocale().then(function () {
    if (sess && !sess.chiave) { localStorage.removeItem('vp_sess'); sess = null; }
    if (sess) { avviaSezione(); aggiornaStato(); controllaBlocco(); sincronizza(false); if (avvisoVersione && !bloccata) { toast(avvisoVersione, 5000); avvisoVersione = ''; } }
    else { pila = ['login']; mostra('login'); aggiornaStato(); }
  });
})();
