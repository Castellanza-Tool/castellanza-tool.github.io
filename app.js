(function () {
  'use strict';
  var CENTRO = [45.6105, 8.8975]; // Castellanza
  var COLORI = { in_corso: '#dc2626', programmato: '#64748b', concluso: '#15803d' };
  var ETICHETTE_STATO = { in_corso: 'Cantiere in corso', programmato: 'Lavori in programma', concluso: 'Lavori conclusi' };
  var ETICHETTE_TIPO = { viabilita: 'Viabilità', avviso: 'Avviso', urgente: 'Urgente', concluso: 'Concluso' };
  var REFRESH_MS = 60000;
  var FILE_DATI = 'dati.json';
  var VERSIONE = '20261221a'; // deve coincidere con settings.versioneApp in dati.json e con ?v= in index.html

  var map = L.map('map', { scrollWheelZoom: true }).setView(CENTRO, 15);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; contributori OpenStreetMap'
  }).addTo(map);
  var livello = L.layerGroup().addTo(map);
  var legendaMappa = L.control({ position: 'bottomleft' });
  legendaMappa.onAdd = function () { var div = L.DomUtil.create('div', 'legenda-mappa'); L.DomEvent.disableClickPropagation(div); return div; };
  legendaMappa.addTo(map);
  var linee = {};
  var ultimaVersione = null;
  var datiCorrenti = null;
  var primoFit = true;

  var finto = document.createElement('div');
  function $(id) { return document.getElementById(id) || finto; } // un elemento mancante non blocca la pagina
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function paragrafi(t) {
    return esc(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>').split(/\n{2,}/).map(function (p) {
      var righe = p.split('\n');
      if (righe.every(function (r) { return /^- /.test(r); })) return '<ul class="elenco">' + righe.map(function (r) { return '<li>' + r.slice(2) + '</li>'; }).join('') + '</ul>'; // righe che iniziano con "- " = elenco puntato
      return '<p>' + p.replace(/\n/g, '<br>') + '</p>';
    }).join(''); // **testo** = neretto
  }
  function fmtData(iso, conOra) {
    var d = new Date(iso);
    var opt = { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' };
    if (conOra) { opt.hour = '2-digit'; opt.minute = '2-digit'; }
    return d.toLocaleString('it-IT', opt);
  }

  function card(a, tratti, evidenza) {
    var t = tratti.filter(function (x) { return x.id === a.trattoId; })[0];
    var cls = 'card' + (a.tipo === 'urgente' ? ' urgente' : (evidenza ? ' hl' : ''));
    return '<article class="' + cls + '" id="agg-' + esc(a.id) + '">' +
      '<div class="meta"><span class="tag ' + esc(a.tipo) + '">' + esc(ETICHETTE_TIPO[a.tipo] || a.tipo) + '</span>' +
      '<time datetime="' + esc(a.data) + '">' + esc(fmtData(a.data, true)) + '</time>' +
      (t ? '<button type="button" class="link-tratto" data-tratto="' + esc(t.id) + '">' + esc(t.nome) + '</button>' : '') +
      '</div><h3>' + esc(a.titolo) + '</h3>' + paragrafi(a.testo) + '</article>';
  }

  function oggiRoma() {
    var p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    return p; // YYYY-MM-DD
  }
  function attivo(x, oggi) {
    if ((x.sospesoDal || x.sospesoAl) && (!x.sospesoDal || oggi >= x.sospesoDal) && (!x.sospesoAl || oggi <= x.sospesoAl)) return false;
    return (!x.dal || oggi >= x.dal) && (!x.al || oggi <= x.al);
  }
  var giornoMostrato = null;
  var lineeSpostate = [];
  function spostaLinea(coords, px) {
    var pts = coords.map(function (c) { return map.latLngToLayerPoint(c); });
    return pts.map(function (p, i) {
      var a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      var dx = b.x - a.x, dy = b.y - a.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      return map.layerPointToLatLng(L.point(p.x - dy / len * px, p.y + dx / len * px));
    });
  }
  function aggiornaSpostate() {
    lineeSpostate.forEach(function (s) { s.layer.setLatLngs(spostaLinea(s.coords, s.px)); });
  }
  map.on('zoomend', aggiornaSpostate);
  // frecce del senso di marcia consentito lungo un tratto
  var SVG_FRECCIA = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 12h13M11 6l7 6-7 6" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 12h13M11 6l7 6-7 6" fill="none" stroke="#111827" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function disegnaFrecce(coords, inversa) {
    var c = inversa ? coords.slice().reverse() : coords;
    var lun = [0];
    for (var i = 1; i < c.length; i++) lun.push(lun[i - 1] + map.distance(c[i - 1], c[i]));
    var tot = lun[lun.length - 1];
    [0.3, 0.7].forEach(function (f) {
      var obiettivo = tot * f, k = 1;
      while (k < c.length - 1 && lun[k] < obiettivo) k++;
      var a = c[k - 1], b = c[k], q = (obiettivo - lun[k - 1]) / ((lun[k] - lun[k - 1]) || 1);
      var pos = [a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q];
      var pa = map.project(a, 18), pb = map.project(b, 18);
      var ang = Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180 / Math.PI;
      L.marker(pos, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'freccia-marcia', iconSize: [22, 22], iconAnchor: [11, 11],
        html: '<div style="transform:rotate(' + ang.toFixed(1) + 'deg);width:22px;height:22px">' + SVG_FRECCIA + '</div>' }) }).addTo(livello);
    });
  }
  function render(dOrig) {
    var oggi = oggiRoma(); giornoMostrato = oggi;
    var d = Object.assign({}, dOrig);
    d.tratti = (dOrig.tratti || []).filter(function (t) { return attivo(t, oggi); }).map(function (t) {
      if ((t.inCorsoDal || t.inCorsoAl) && attivo({ dal: t.inCorsoDal, al: t.inCorsoAl }, oggi)) return Object.assign({}, t, { stato: 'in_corso' });
      return t;
    });
    d.percorsi = (dOrig.percorsi || []).filter(function (p) { return attivo(p, oggi); });
    d.settings = Object.assign({}, dOrig.settings);
    var sit = (d.settings.situazioni || []).filter(function (x) { return attivo(x, oggi); })[0];
    if (sit) d.settings.situazioneOggi = sit.testo;
    if (sit && typeof sit.introduzione === 'string') d.settings.introduzione = sit.introduzione; // una fase può sostituire o nascondere ("") l'introduzione
    d.aggiornamenti = (dOrig.aggiornamenti || []).map(function (a) {
      return (a.evidenzaAl && oggi > a.evidenzaAl) ? Object.assign({}, a, { inEvidenza: false }) : a;
    });
    datiCorrenti = d;
    var s = d.settings || {};
    $('titolo').textContent = s.titolo || '';
    $('stamp').textContent = 'Ultimo aggiornamento: ' + fmtData(d.aggiornatoIl, true);
    document.title = (s.titolo || 'Cantieri') + ' – Comune di Castellanza';

    if (s.introduzione) { $('presentazione').hidden = false; $('presTesto').innerHTML = paragrafi(s.introduzione); }
    else { $('presentazione').hidden = true; }
    if (s.situazioneOggi) { $('oggi').hidden = false; $('oggiTesto').innerHTML = paragrafi(s.situazioneOggi); }
    else { $('oggi').hidden = true; }
    var tpl = s.riquadroTpl && attivo(s.riquadroTpl, oggi) ? s.riquadroTpl : null;
    if (tpl && tpl.testo) { $('tpl').hidden = false; $('tplTitolo').textContent = tpl.titolo || 'Trasporto pubblico'; $('tplTesto').innerHTML = paragrafi(tpl.testo); }
    else { $('tpl').hidden = true; }

    // Mappa
    livello.clearLayers(); linee = {};
    var bounds = [];
    var sopra = { programmato: 0, concluso: 1, in_corso: 2 };
    var tratti = d.tratti.slice().sort(function (a, b) { return sopra[a.stato] - sopra[b.stato]; });
    // 1) tracciato completo tratteggiato sotto a tutto
    tratti.forEach(function (t) {
      if (!t.coords || t.coords.length < 2 || t.stato !== 'programmato') return;
      L.polyline(t.coords, { color: COLORI.programmato, weight: 5, opacity: .9, dashArray: '8 8', interactive: false }).addTo(livello);
    });
    // 2) tratti conclusi e in corso sopra il tratteggio
    tratti.forEach(function (t) {
      if (!t.coords || !t.coords.length) return;
      var popup = '<strong>' + esc(t.nome) + '</strong><br>' + esc(ETICHETTE_STATO[t.stato]) + (t.note ? '<br>' + esc(t.note) : '');
      var colore = COLORI[t.stato] || COLORI.programmato;
      var pl;
      if (t.coords.length === 1) {
        pl = L.circleMarker(t.coords[0], { radius: 12, color: '#fff', weight: 3, fillColor: colore, fillOpacity: 1 });
      } else if (t.stato === 'programmato') {
        pl = L.polyline(t.coords, { color: colore, weight: 14, opacity: 0 }); // area cliccabile sul tratteggio
      } else {
        pl = L.polyline(t.coords, { color: colore, weight: t.spessore || 8, opacity: .95 });
        if (t.frecce === 'avanti' || t.frecce === 'indietro') disegnaFrecce(t.coords, t.frecce === 'indietro');
      }
      pl.bindPopup(popup).addTo(livello); linee[t.id] = pl;
      bounds = bounds.concat(t.coords);
    });
    // 3) percorsi alternativi consigliati, sotto al cantiere
    var percorsi = d.percorsi || [];
    lineeSpostate = [];
    percorsi.forEach(function (p) {
      var tutte = p.linee || [p.coords];
      var off = p.offsetLinee || [];
      var normali = [], spostate = [];
      tutte.forEach(function (l, i) { if (off[i]) spostate.push({ coords: l, px: off[i] }); else normali.push(l); });
      var pl = L.polyline(normali, { color: p.colore, weight: 5, opacity: .8 })
        .bindPopup('<strong>' + esc(p.titolo) + '</strong>');
      pl.addTo(livello); pl.bringToBack(); linee['perc-' + p.id] = pl;
      spostate.forEach(function (s) {
        var ls = L.polyline(s.coords, { color: p.colore, weight: 3.5, opacity: 1 }).bindPopup('<strong>' + esc(p.titolo) + '</strong>');
        ls.addTo(livello);
        lineeSpostate.push({ layer: ls, coords: s.coords, px: s.px });
      });
      (p.linee || [p.coords]).forEach(function (l) { bounds = bounds.concat(l); });
    });
    // 4) segnaposti con etichetta sempre visibile
    var stretta = $('map').clientWidth < 500;
    (d.segnaposti || []).filter(function (sp) { return attivo(sp, oggi); }).forEach(function (sp) {
      if (!sp.coords) return;
      if (sp.numero) {
        L.marker(sp.coords, { keyboard: false, icon: L.divIcon({ className: 'fermata-numero', iconSize: [24, 24], iconAnchor: [12, 12],
          html: '<span>' + esc(String(sp.numero)) + '</span>' }) })
          .bindTooltip(esc(sp.testo || ''), { direction: 'top', offset: [0, -12], className: 'etichetta-segnaposto' })
          .addTo(livello);
        bounds.push(sp.coords);
        return;
      }
      L.marker(sp.coords, { keyboard: false })
        .bindTooltip(esc(sp.testo || ''), { permanent: true, direction: (stretta && sp.direzioneTelefono) || sp.direzione || 'right', offset: (stretta && sp.spostamentoTelefono) || sp.spostamento || [14, -20], className: 'etichetta-segnaposto' })
        .addTo(livello);
      bounds.push(sp.coords);
    });
    var pulsanti = [];
    percorsi.forEach(function (p) {
      (p.indicazioni || []).forEach(function (dir) {
        if (dir.mappa && /^https:\/\/www\.google\.com\/maps\//.test(dir.mappa)) {
          pulsanti.push('<a class="btn-maps" style="background:' + esc(p.colore) + '" href="' + esc(dir.mappa) + '" target="_blank" rel="noopener">' + esc(dir.titolo) + '</a>');
        }
      });
    });
    $('percorsi').innerHTML = pulsanti.length ? '<h2>Percorsi alternativi: apriteli in Google Maps</h2><div class="pulsanti">' + pulsanti.join('') + '</div>' : '';
    // legenda dentro la mappa
    var voci = [];
    var conFrecce = d.tratti.some(function (t) { return t.frecce === 'avanti' || t.frecce === 'indietro'; });
    if (d.tratti.some(function (t) { return t.stato === 'programmato'; })) voci.push('<div><span class="lg tratteggio"></span>Tracciato completo dei lavori</div>');
    var inCorso = d.tratti.filter(function (t) { return t.stato === 'in_corso'; });
    if (inCorso.length) voci.push('<div><span class="lg" style="background:' + COLORI.in_corso + '"></span>' + esc(inCorso[0].legenda || 'Cantiere in corso') + '</div>');
    if (conFrecce) voci.push('<div><span class="lg-freccia">' + SVG_FRECCIA + '</span>Senso di marcia consentito</div>');
    if (d.tratti.some(function (t) { return t.stato === 'concluso'; })) voci.push('<div><span class="lg" style="background:' + COLORI.concluso + '"></span>Lavori conclusi</div>');
    percorsi.forEach(function (p) { voci.push('<div><span class="lg" style="background:' + esc(p.colore) + '"></span>' + esc(p.etichetta || 'Percorso alternativo consigliato') + '</div>'); });
    if (d.legendaFermate && (d.segnaposti || []).some(function (sp) { return sp.numero && attivo(sp, oggi); })) voci.push('<div><span class="fermata-numero lg-fermata"><span>1</span></span>' + esc(d.legendaFermate) + '</div>');
    legendaMappa.getContainer().innerHTML = voci.join('');
    var conLinee = bounds.length > 0;
    $('map').style.display = conLinee ? '' : 'none';
    if (conLinee) map.invalidateSize();
    $('notaMappa').textContent = conLinee ? (s.notaMappa || '') : '';
    if (primoFit && bounds.length) { map.fitBounds(bounds, { padding: [24, 24] }); primoFit = false; }
    aggiornaSpostate();

    $('contatti').innerHTML = s.contatti ? paragrafi(s.contatti) : '';
    inviaAltezza();
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-tratto]'); if (!b) return;
    var id = b.getAttribute('data-tratto');
    if (linee[id]) {
      if (linee[id].getBounds) map.fitBounds(linee[id].getBounds(), { padding: [30, 30], maxZoom: 17 });
      else map.setView(linee[id].getLatLng(), 17);
      linee[id].openPopup();
      $('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  // Altezza automatica dell'iframe nel sito del Comune
  function inviaAltezza() {
    if (window.parent === window) return;
    var h = document.documentElement.scrollHeight;
    window.parent.postMessage({ tipo: 'cantiere-live-altezza', altezza: h }, '*');
  }
  window.addEventListener('resize', inviaAltezza);

  function carica() {
    fetch(FILE_DATI + '?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw { attesa: true }; return r.json(); }).then(function (d) {
      // se il programma è stato aggiornato, la pagina si ricarica da sola con il programma nuovo (una volta sola)
      var vNuova = d.settings && d.settings.versioneApp;
      if (vNuova && vNuova !== VERSIONE && location.search.indexOf('v=' + vNuova) === -1) {
        location.replace(location.pathname + '?v=' + encodeURIComponent(vNuova) + location.hash);
        return;
      }
      if (d.aggiornatoIl === ultimaVersione && oggiRoma() === giornoMostrato) return;
      ultimaVersione = d.aggiornatoIl;
      try { render(d); mostrato = true; }
      catch (err) { ultimaVersione = null; avviso('Non riusciamo a mostrare gli aggiornamenti. Ricaricate la pagina tra qualche istante.'); return; }
      if (location.hash && primoCaricamento) {
        var el = document.querySelector(location.hash);
        if (el) el.scrollIntoView();
      }
      primoCaricamento = false;
    }).catch(function (e) {
      if (e && e.attesa && FILE_DATI !== 'dati.json') {
        $('stamp').textContent = 'Anteprima in preparazione: la pagina si aggiorna da sola appena è pronta (di solito due-quattro minuti).';
        setTimeout(carica, 15000);
        return;
      }
      avviso(mostrato ? 'Connessione assente: i dati potrebbero non essere aggiornati' : 'Non riusciamo a caricare gli aggiornamenti. Controllate la connessione e ricaricate la pagina.');
    });
  }
  var primoCaricamento = true;
  var mostrato = false;
  function avviso(t) { var el = $('stamp'); el.textContent = t; }
  // se dopo 12 secondi non è comparso nulla, lo diciamo invece di lasciare "Caricamento…"
  setTimeout(function () {
    if (!mostrato && FILE_DATI === 'dati.json') avviso('Il caricamento sta richiedendo più del previsto. Ricaricate la pagina.');
  }, 12000);
  carica();
  setInterval(carica, REFRESH_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) carica(); });
})();
