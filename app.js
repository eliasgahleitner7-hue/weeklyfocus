'use strict';

/* ---------- Datum & Zeit ---------- */

const TAGE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

// ?jetzt=2026-12-01T09:00 simuliert einen Zeitpunkt, um Ansichten zu prüfen.
const simuliert = new Date(new URLSearchParams(location.search).get('jetzt') || NaN);
const jetzt = () => (isNaN(simuliert) ? new Date() : new Date(simuliert));

const zwei = n => String(n).padStart(2, '0');
const toKey = d => `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
const fromKey = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
const plusTage = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const wochentag = d => (d.getDay() + 6) % 7; // Mo = 0
const montagVon = d => plusTage(d, -wochentag(d));
const minuten = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

function kalenderwoche(d) {
  const donnerstag = plusTage(d, 3 - wochentag(d));
  const ersterMontag = montagVon(new Date(donnerstag.getFullYear(), 0, 4));
  return 1 + Math.round((montagVon(donnerstag) - ersterMontag) / 6048e5);
}

function dauer(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return [h && `${h} Std`, m && `${m} Min`].filter(Boolean).join(' ') || '0 Min';
}

/* ---------- Datenquelle ---------- */

// Eine Quelle kennt nur zwei Dinge: lese() → { text, version } und
// schreibe(text, version). Alles andere läuft über loadPlan() und savePlan();
// ein Notion-Adapter wäre einfach eine weitere Quelle.
const SPEICHER = { zugang: 'wochenfokus.zugang', lokal: 'wochenfokus.plan', kopie: 'wochenfokus.kopie' };

function gemerkt(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function merke(key, wert) {
  try { localStorage.setItem(key, JSON.stringify(wert)); }
  catch { throw new Error('Der Browser lässt hier kein Speichern zu (privater Modus?).'); }
}
function vergiss(key) { try { localStorage.removeItem(key); } catch { /* nichts gespeichert */ } }

class QuellenFehler extends Error {
  constructor(text, art) { super(text); this.art = art; }
}

const inBase64 = text => {
  let bin = '';
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return btoa(bin);
};
const ausBase64 = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));

async function github(zugang, pfad, optionen = {}) {
  let antwort;
  try {
    antwort = await fetch(`https://api.github.com/repos/${zugang.repo}${pfad}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      ...optionen,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${zugang.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch { throw new QuellenFehler('Keine Verbindung zu GitHub.', 'offline'); }
  if (antwort.ok) return antwort.json();
  switch (antwort.status) {
    case 401: throw new QuellenFehler('Der GitHub-Schlüssel ist ungültig oder abgelaufen.', 'schluessel');
    case 403: case 429: throw new QuellenFehler('GitHub verweigert den Zugriff. Darf der Schlüssel „Contents“ lesen und schreiben?', 'schluessel');
    case 404: throw new QuellenFehler('Auf GitHub nicht gefunden.', 'fehlt');
    case 409: case 422: throw new QuellenFehler('Der Plan wurde gleichzeitig woanders geändert. Bitte nochmal sichern.', 'konflikt');
    default: throw new QuellenFehler(`GitHub antwortet mit Fehler ${antwort.status}.`, 'offline');
  }
}

const githubQuelle = zugang => ({
  async lese() {
    const datei = await github(zugang, '/contents/plan.json');
    return { text: ausBase64(datei.content), version: datei.sha };
  },
  async schreibe(text, version) {
    await github(zugang, '/contents/plan.json', {
      method: 'PUT',
      body: JSON.stringify({ message: 'Plan aktualisiert', content: inBase64(text), sha: version }),
    });
  },
});

// Ohne Verbindung: Änderungen bleiben auf diesem Gerät, Start mit plan.json.
const lokaleQuelle = {
  async lese() {
    const text = gemerkt(SPEICHER.lokal);
    if (text) return { text };
    const antwort = await fetch('plan.json', { cache: 'no-cache' });
    if (!antwort.ok) throw new Error(`plan.json nicht erreichbar (${antwort.status}).`);
    return { text: await antwort.text() };
  },
  async schreibe(text) { merke(SPEICHER.lokal, text); },
};

const zugangsdaten = () => gemerkt(SPEICHER.zugang);
const quelle = () => (zugangsdaten() ? githubQuelle(zugangsdaten()) : lokaleQuelle);

function parsePlan(text) {
  let roh;
  try { roh = JSON.parse(text); }
  catch (e) { throw new Error(`plan.json ist kein gültiges JSON: ${e.message}`); }
  if (!roh || typeof roh !== 'object' || Array.isArray(roh)) throw new Error('plan.json muss ein Objekt enthalten.');
  return roh;
}

function kopieSichern(text) {
  const zugang = zugangsdaten();
  if (!zugang) return;
  try { merke(SPEICHER.kopie, { repo: zugang.repo, text, zeit: Date.now() }); } catch { /* nur Komfort */ }
}

// Zuletzt geladener Stand, für schnellen Start und offline.
function planAusKopie(grund = null) {
  const zugang = zugangsdaten(), kopie = gemerkt(SPEICHER.kopie);
  if (!zugang || kopie?.repo !== zugang.repo) return null;
  try { return { ...pruefePlan(parsePlan(kopie.text)), veraltet: { zeit: kopie.zeit, grund } }; } catch { return null; }
}

async function loadPlan() {
  let text;
  try { ({ text } = await quelle().lese()); }
  catch (e) {
    const plan = planAusKopie(e.message);
    if (plan) return plan;
    throw e;
  }
  const plan = pruefePlan(parsePlan(text));
  kopieSichern(text);
  return plan;
}

// Wendet eine Änderung immer auf den neuesten Stand an, damit PC und Handy
// sich nicht überschreiben. Änderungen laufen nacheinander.
let warteschlange = Promise.resolve();
function savePlan(aendere) {
  const lauf = warteschlange.then(async () => {
    const q = quelle();
    for (let versuch = 1; ; versuch++) {
      const { text, version } = await q.lese();
      const roh = parsePlan(text);
      aendere(roh);
      const neu = `${JSON.stringify(roh, null, 2)}\n`;
      const plan = pruefePlan(roh);
      try { await q.schreibe(neu, version); }
      catch (e) {
        if (e.art === 'konflikt' && versuch < 3) continue;
        throw e;
      }
      kopieSichern(neu);
      return plan;
    }
  });
  warteschlange = lauf.catch(() => {});
  return lauf;
}

const leererPlan = categories => ({ weeks: [], tagesrahmen: { von: '07:00', bis: '23:00' }, categories, recurring: [], exceptions: [], bloecke: [] });

/* ---------- Prüfung ---------- */

// Fehlerhafte Einträge werden übersprungen und gemeldet, der Rest läuft weiter.
function pruefePlan(roh) {
  const warnungen = [];
  const istDatum = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && toKey(fromKey(s)) === s;
  const istZeit = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  const spanne = x => !istZeit(x.von) || !istZeit(x.bis) ? 'Zeiten brauchen das Format "08:30"'
    : minuten(x.bis) <= minuten(x.von) ? '"bis" muss nach "von" liegen' : null;
  const liste = (name, pruefe) => {
    const werte = roh[name] ?? [];
    if (!Array.isArray(werte)) { warnungen.push(`${name}: muss eine Liste sein`); return []; }
    return werte.filter((x, i) => {
      const fehler = x && typeof x === 'object' ? pruefe(x) : 'kein gültiger Eintrag';
      if (fehler) warnungen.push(`${name} „${x?.id || x?.block || i + 1}“: ${fehler}`);
      return !fehler;
    });
  };

  const ids = new Set();
  const blockFehler = b => {
    if (!b.id) return '"id" fehlt';
    if (ids.has(b.id)) return '"id" ist doppelt vergeben';
    if (!b.titel) return '"titel" fehlt';
    if (!categories.some(c => c.id === b.kategorie)) return `Kategorie „${b.kategorie}“ gibt es nicht`;
    return spanne(b);
  };

  const categories = liste('categories', c => (c.id && c.label && c.farbe ? null : 'braucht id, label und farbe'));
  const recurring = liste('recurring', b => {
    const fehler = blockFehler(b)
      || (Array.isArray(b.tage) && b.tage.length && b.tage.every(t => TAGE.includes(t)) ? null : `"tage" erlaubt nur ${TAGE.join(', ')}`);
    if (!fehler) ids.add(b.id);
    return fehler;
  });
  const exceptions = liste('exceptions', x => {
    if (!istDatum(x.datum)) return '"datum" braucht das Format "2026-12-01"';
    if (x.typ === 'zusaetzlich') {
      const fehler = blockFehler(x);
      if (!fehler) ids.add(x.id);
      return fehler;
    }
    if (x.typ !== 'entfaellt' && x.typ !== 'verschoben') return `Typ „${x.typ}“ gibt es nicht`;
    const tag = TAGE[wochentag(fromKey(x.datum))];
    const block = recurring.find(b => b.id === x.block);
    if (!block) return 'diesen Block gibt es in recurring nicht';
    if (!block.tage.includes(tag)) return `findet am ${x.datum} (${tag}) gar nicht statt`;
    if (x.typ === 'entfaellt') return null;
    if (!x.neu) return '"neu" fehlt';
    if (x.neu.datum !== undefined && !istDatum(x.neu.datum)) return '"neu.datum" ist ungültig';
    return spanne({ von: x.neu.von ?? block.von, bis: x.neu.bis ?? block.bis });
  });

  const bloecke = liste('bloecke', b => {
    const fehler = blockFehler(b) || (istDatum(b.datum) ? null : '"datum" braucht das Format "2026-12-01"');
    if (!fehler) ids.add(b.id);
    return fehler;
  });
  const weeks = liste('weeks', w => (istDatum(w.von) && istDatum(w.bis) && w.fokus ? null : 'braucht von, bis (Datum) und fokus'))
    .map(w => {
      const ziele = Array.isArray(w.ziele) ? w.ziele : [];
      const kw = kalenderwoche(fromKey(w.von));
      if (ziele.length > 3) warnungen.push(`weeks, KW ${kw}: nur die ersten 3 Ziele werden angezeigt`);
      if (w.kw !== kw) warnungen.push(`weeks: ${w.von} liegt in KW ${kw}, nicht ${w.kw}`);
      return { ...w, ziele: ziele.slice(0, 3) };
    });

  let tagesrahmen = roh.tagesrahmen ?? { von: '07:00', bis: '23:00' };
  if (spanne(tagesrahmen)) {
    warnungen.push(`tagesrahmen: ${spanne(tagesrahmen)}`);
    tagesrahmen = { von: '07:00', bis: '23:00' };
  }
  return { weeks, tagesrahmen, categories, recurring, exceptions, bloecke, warnungen, beispiel: roh.beispiel === true };
}

/* ---------- Logik: recurring + exceptions + bloecke → Woche ---------- */

function buildWeek(plan, montag) {
  const tage = TAGE.map((kurz, i) => {
    const datum = plusTage(montag, i);
    return { key: toKey(datum), kurz, datum, bloecke: [] };
  });
  // Auch Blöcke aus anderen Wochen betrachten, die hierher verschoben wurden.
  const daten = new Set([...tage.map(t => t.key), ...plan.exceptions.map(x => x.datum)]);
  const instanzen = [];
  for (const key of daten) {
    const kurz = TAGE[wochentag(fromKey(key))];
    for (const { tage: an, ...block } of plan.recurring) {
      if (!an.includes(kurz)) continue;
      const ausnahmen = plan.exceptions.filter(x => x.datum === key && x.block === block.id);
      if (ausnahmen.some(x => x.typ === 'entfaellt')) continue;
      const neu = ausnahmen.find(x => x.typ === 'verschoben')?.neu;
      // key bleibt am ursprünglichen Datum: stabile ID fürs spätere Abhaken.
      instanzen.push({ datum: key, ...block, ...neu, key: `${key}:${block.id}`, herkunft: 'recurring', original: key, verschoben: Boolean(neu) });
    }
  }
  for (const x of plan.exceptions) {
    if (x.typ === 'zusaetzlich') instanzen.push({ ...x, key: `${x.datum}:${x.id}`, herkunft: 'exceptions', verschoben: false });
  }
  for (const b of plan.bloecke) instanzen.push({ ...b, key: b.id, herkunft: 'bloecke', verschoben: false });
  for (const b of instanzen) {
    tage.find(t => t.key === b.datum)?.bloecke.push({
      ...b,
      start: minuten(b.von),
      ende: minuten(b.bis),
      kategorie: plan.categories.find(c => c.id === b.kategorie),
    });
  }
  for (const t of tage) t.bloecke.sort((a, b) => a.start - b.start || a.ende - b.ende);
  return tage;
}

const tagVon = (plan, key) => buildWeek(plan, montagVon(fromKey(key))).find(t => t.key === key);

/* ---------- Änderungen am Plan (reine Funktionen auf den Rohdaten) ---------- */

const neueId = () => `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function entferneBlock(roh, b) {
  if (b.herkunft === 'bloecke') {
    roh.bloecke = (roh.bloecke ?? []).filter(x => x.id !== b.id);
  } else if (b.herkunft === 'exceptions') {
    roh.exceptions = (roh.exceptions ?? []).filter(x => !(x.typ === 'zusaetzlich' && x.id === b.id));
  } else {
    // Wiederkehrend: nur an diesem einen Tag entfernen.
    roh.exceptions = (roh.exceptions ?? []).filter(x => !(x.block === b.id && x.datum === b.original));
    roh.exceptions.push({ datum: b.original, typ: 'entfaellt', block: b.id });
  }
}

function setzeBlock(roh, alt, neu) {
  if (alt) entferneBlock(roh, alt);
  roh.bloecke = [...(roh.bloecke ?? []).filter(x => x.id !== neu.id), neu]
    .sort((a, b) => `${a.datum}${a.von}`.localeCompare(`${b.datum}${b.von}`));
}

function kopiereBloecke(roh, vorlagen, datum) {
  const gleich = (a, b) => ['kategorie', 'von', 'bis', 'titel'].every(f => a[f] === b[f]);
  const vorhanden = tagVon(pruefePlan(roh), datum).bloecke.map(b => ({ ...b, kategorie: b.kategorie.id }));
  for (const { id, kategorie, von, bis, titel } of vorlagen) {
    const neu = { id, datum, kategorie, von, bis, titel };
    if (!vorhanden.some(b => gleich(b, neu))) setzeBlock(roh, null, neu);
  }
}

function setzeFokus(roh, montag, fokus, ziele) {
  const von = toKey(montag);
  roh.weeks = (roh.weeks ?? []).filter(w => !(von >= w.von && von <= w.bis));
  if (fokus) roh.weeks.push({ kw: kalenderwoche(montag), von, bis: toKey(plusTage(montag, 6)), fokus, ziele });
  roh.weeks.sort((a, b) => a.von.localeCompare(b.von));
}

// Zustand je Block: 'vorbei' | 'jetzt' | 'naechster' | 'spaeter'
function blockStatus(tag, zeit) {
  const heute = toKey(zeit);
  const min = zeit.getHours() * 60 + zeit.getMinutes();
  const status = tag.bloecke.map(b =>
    tag.key < heute || (tag.key === heute && b.ende <= min) ? 'vorbei'
      : tag.key === heute && b.start <= min ? 'jetzt' : 'spaeter');
  if (tag.key === heute && !status.includes('jetzt')) {
    const i = status.indexOf('spaeter');
    if (i >= 0) status[i] = 'naechster';
  }
  return status;
}

// Überlappende Blöcke nebeneinander: liefert je Block { spur, spuren }.
function spurenVerteilen(bloecke) {
  const ergebnis = [];
  let gruppe = [], enden = [], gruppenEnde = -1;
  const abschliessen = () => { for (const p of gruppe) p.spuren = enden.length; gruppe = []; enden = []; };
  for (const b of bloecke) { // nach Start sortiert
    if (b.start >= gruppenEnde) abschliessen();
    let spur = enden.findIndex(ende => ende <= b.start);
    if (spur < 0) spur = enden.length;
    enden[spur] = b.ende;
    gruppenEnde = Math.max(gruppenEnde, b.ende);
    const platz = { spur, spuren: 1 };
    gruppe.push(platz);
    ergebnis.push(platz);
  }
  abschliessen();
  return ergebnis;
}

// Tagesrahmen in vollen Stunden; wächst, wenn ein Block darüber hinausragt.
function achse(plan, woche) {
  const alle = woche.flatMap(t => t.bloecke);
  const von = Math.min(minuten(plan.tagesrahmen.von), ...alle.map(b => b.start));
  const bis = Math.max(minuten(plan.tagesrahmen.bis), ...alle.map(b => b.ende));
  return { von: Math.floor(von / 60), bis: Math.ceil(bis / 60) };
}

/* ---------- Darstellung ---------- */

function el(tag, props = {}, ...kinder) {
  const node = document.createElement(tag);
  for (const [name, wert] of Object.entries(props)) {
    if (name === 'class') node.className = wert;
    else if (name === 'farbe') node.style.setProperty('--farbe', wert);
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), wert);
    else if (wert !== undefined && wert !== false) node.setAttribute(name, wert);
  }
  node.append(...kinder.filter(k => k !== null && k !== undefined && k !== false));
  return node;
}

const breit = matchMedia('(min-width: 768px)');
const app = document.getElementById('app');
const state = { plan: null, tag: null, zieleOffen: false, fehler: null, lauf: 0 }; // tag null = heute

const langesDatum = d => d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
const wocheVon = (plan, montag) => plan.weeks.find(w => toKey(montag) >= w.von && toKey(montag) <= w.bis);

function zeige(key) {
  state.tag = key === toKey(jetzt()) ? null : key;
  render(true);
  scrollTo(0, 0);
}
const blaettern = wochen => zeige(toKey(plusTage(state.tag ? fromKey(state.tag) : jetzt(), wochen * 7)));
const zuHeute = () => zeige(toKey(jetzt()));

function renderNavigation(woche) {
  const heute = toKey(jetzt());
  const diese = woche.some(t => t.key === heute);
  return el('div', { class: 'navigation' },
    el('button', { type: 'button', 'data-id': 'zurueck', 'aria-label': 'Vorherige Woche', onclick: () => blaettern(-1) }, '‹'),
    el('button', { type: 'button', 'data-id': 'heute', onclick: zuHeute }, diese && !state.tag ? 'Diese Woche' : 'Zu heute'),
    el('button', { type: 'button', 'data-id': 'vor', 'aria-label': 'Nächste Woche', onclick: () => blaettern(1) }, '›'));
}

function renderFokus(plan, montag) {
  const label = el('span', { class: 'kw' }, `KW ${kalenderwoche(montag)}`);
  const woche = wocheVon(plan, montag);
  if (!woche) {
    return el('button', { type: 'button', class: 'fokus leer', 'data-id': 'fokus', onclick: () => fokusDialog(montag) }, label, 'Fokus der Woche festlegen');
  }
  return el('details', { class: 'fokus', open: state.zieleOffen ? '' : false },
    el('summary', {}, label, el('span', {}, woche.fokus)),
    el('ul', { class: 'ziele' }, ...woche.ziele.map(z => el('li', {}, z))),
    el('button', { type: 'button', class: 'leise', 'data-id': 'fokus', onclick: () => fokusDialog(montag) }, 'Fokus bearbeiten'));
}

function renderWarnungen(plan) {
  const zeilen = [...(state.fehler ? [state.fehler] : []), ...plan.warnungen];
  return zeilen.length > 0 && el('div', { class: 'hinweis', role: 'status' },
    el('strong', {}, 'Bitte Plan prüfen'), ...zeilen.map(w => el('p', {}, w)));
}

function renderStatus(plan) {
  const zugang = zugangsdaten();
  const uhr = ms => new Date(ms).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  const text = !zugang ? (plan.beispiel ? 'Beispielwoche zum Ausprobieren.' : 'Nur auf diesem Gerät gespeichert.')
    : plan.veraltet ? `${plan.veraltet.grund ?? 'Wird aktualisiert …'} Stand ${uhr(plan.veraltet.zeit)}.`
      : 'Mit GitHub verbunden.';
  return el('footer', { class: 'fuss' }, el('span', { role: 'status' }, text),
    plan.beispiel && !zugang && el('button', { type: 'button', class: 'leise', 'data-id': 'leer', onclick: leerBeginnen }, 'Leer beginnen'),
    el('button', { type: 'button', class: 'leise', 'data-id': 'zugang', onclick: zugangDialog }, zugang ? 'Verbindung' : 'Mit GitHub verbinden'));
}

function renderBlock(b, status, min) {
  const meta = [b.kategorie.label !== b.titel && b.kategorie.label, dauer(b.ende - b.start), b.verschoben && 'verschoben'].filter(Boolean).join(' · ');
  const badge = status === 'jetzt' ? `Jetzt, noch ${dauer(b.ende - min)}`
    : status === 'naechster' ? `Als Nächstes, in ${dauer(b.start - min)}` : null;
  const balken = status === 'jetzt' && el('span', { class: 'verlauf', 'aria-hidden': 'true' }, el('i'));
  if (balken) balken.firstChild.style.width = `${(min - b.start) / (b.ende - b.start) * 100}%`;
  return el('li', {}, el('button', { type: 'button', class: `block ${status}`, farbe: b.kategorie.farbe, 'data-id': b.key, onclick: () => blockDialog({ block: b }) },
    el('span', { class: 'zeit' }, b.von, el('span', {}, `– ${b.bis}`)),
    el('span', { class: 'titel' }, b.titel),
    el('span', { class: 'meta' }, meta),
    badge && el('span', { class: 'badge' }, badge),
    balken));
}

function renderDay(plan, woche, tag, zeit, animieren) {
  const heute = toKey(zeit);
  const min = zeit.getHours() * 60 + zeit.getMinutes();
  const status = blockStatus(tag, zeit);
  const datum = langesDatum(tag.datum);
  const [name, rest] = datum.split(', ');
  const istHeute = tag.key === heute;
  const morgen = toKey(plusTage(zeit, 1));
  const titel = istHeute ? 'Heute' : tag.key === morgen ? 'Morgen' : name;
  const alleVorbei = istHeute && status.length > 0 && status.every(s => s === 'vorbei');

  const inhalt = el('section', { class: animieren ? 'einblenden' : '' },
    el('header', { class: 'tag-titel' }, el('div', {},
      el('h1', {}, titel),
      el('p', {}, name === titel ? rest : datum)),
      el('button', { type: 'button', class: 'plus', 'data-id': 'plus', 'aria-label': 'Block hinzufügen', onclick: () => blockDialog({ datum: tag.key }) }, '+')),
    tag.bloecke.length
      ? el('ul', { class: 'bloecke' }, ...tag.bloecke.map((b, i) => renderBlock(b, status[i], min)))
      : el('div', { class: 'frei' }, el('p', {}, 'Noch nichts geplant.'),
        el('button', { type: 'button', class: 'knopf', 'data-id': 'kopieren', onclick: () => kopierDialog(tag.key) }, 'Von anderem Tag übernehmen')),
    alleVorbei && el('div', { class: 'frei' }, el('p', {}, 'Keine weiteren Blöcke heute.'),
      el('button', { type: 'button', class: 'knopf', 'data-id': 'morgen', onclick: () => zeige(morgen) }, 'Morgen planen')),
    renderStatus(plan));

  const leiste = el('nav', { class: 'wochenleiste', 'aria-label': 'Wochentage' }, renderNavigation(woche), el('div', { class: 'tage' },
    ...woche.map(t => el('button', {
      type: 'button',
      'data-id': `tag-${t.key}`,
      'aria-pressed': String(t === tag),
      'aria-current': t.key === heute ? 'date' : undefined,
      'aria-label': langesDatum(t.datum),
      onclick: () => zeige(t.key),
    },
    el('small', {}, t.kurz),
    el('b', {}, String(t.datum.getDate())),
    el('span', { class: 'punkte' },
      ...[...new Set(t.bloecke.map(b => b.kategorie.farbe))].slice(0, 4).map(farbe => el('i', { farbe })))))));

  return el('main', { class: 'tagesansicht' },
    renderFokus(plan, woche[0].datum),
    renderWarnungen(plan),
    inhalt, leiste);
}

function renderWeek(plan, woche, zeit) {
  const montag = woche[0].datum, heute = toKey(zeit);
  const min = zeit.getHours() * 60 + zeit.getMinutes();
  const { von, bis } = achse(plan, woche);
  const gesamt = (bis - von) * 60;
  const pos = m => `${(m - von * 60) / gesamt * 100}%`;
  const eintrag = wocheVon(plan, montag);
  const kurzDatum = d => d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long' });

  const kopf = el('header', { class: 'woche-kopf' },
    el('div', { class: 'woche-oben' },
      el('p', { class: 'woche-zeile' }, `KW ${kalenderwoche(montag)} · ${kurzDatum(montag)} bis ${kurzDatum(woche[6].datum)}`),
      renderNavigation(woche)),
    el('h1', {}, el('button', { type: 'button', class: eintrag ? 'headline' : 'headline leer', 'data-id': 'fokus', title: 'Fokus bearbeiten', onclick: () => fokusDialog(montag) },
      eintrag ? eintrag.fokus : 'Fokus der Woche festlegen')),
    eintrag && eintrag.ziele.length > 0 && el('ul', { class: 'woche-ziele' }, ...eintrag.ziele.map(z => el('li', {}, z))));

  const stunden = el('div', { class: 'stunden', 'aria-hidden': 'true' },
    ...Array.from({ length: bis - von + 1 }, (_, i) => {
      const span = el('span', {}, `${zwei(von + i)}:00`);
      span.style.top = pos((von + i) * 60);
      return span;
    }));

  const spalten = woche.map(t => {
    const istHeute = t.key === heute;
    const status = blockStatus(t, zeit);
    const plaetze = spurenVerteilen(t.bloecke);
    const bloecke = t.bloecke.map((b, i) => {
      const { spur, spuren } = plaetze[i];
      const laenge = b.ende - b.start;
      const feld = el('button', {
        type: 'button',
        onclick: () => blockDialog({ block: b }),
        class: `feld ${status[i]}${laenge < 45 ? ' mini' : laenge < 75 ? ' kurz' : ''}`,
        farbe: b.kategorie.farbe,
        'data-id': b.key,
        title: `${b.titel}, ${b.von} – ${b.bis}, ${b.kategorie.label}${b.verschoben ? ', verschoben' : ''}`,
      }, el('b', {}, b.titel), el('span', {}, b.von, el('i', {}, ` – ${b.bis}`)));
      feld.style.top = pos(b.start);
      feld.style.height = `${(b.ende - b.start) / gesamt * 100}%`;
      feld.style.left = `${spur / spuren * 100}%`;
      feld.style.width = `${100 / spuren}%`;
      return el('li', {}, feld);
    });
    const linie = istHeute && min >= von * 60 && min <= bis * 60 && el('div', { class: 'jetztlinie', 'aria-hidden': 'true' });
    if (linie) linie.style.top = pos(min);
    return el('section', { class: `spalte${istHeute ? ' heute' : ''}`, 'aria-current': istHeute ? 'date' : undefined },
      el('h2', {}, el('button', {
        type: 'button', 'data-id': `neu-${t.key}`, title: 'Block hinzufügen',
        'aria-label': `${langesDatum(t.datum)}: Block hinzufügen`,
        onclick: () => blockDialog({ datum: t.key }),
      }, el('small', {}, t.kurz), el('b', {}, String(t.datum.getDate())), el('span', { class: 'mehr', 'aria-hidden': 'true' }, '+'))),
      el('div', {
        class: 'flaeche',
        onclick: e => {
          if (e.target.closest('.feld')) return;
          const box = e.currentTarget.getBoundingClientRect();
          const m = von * 60 + (e.clientY - box.top) / box.height * gesamt;
          blockDialog({ datum: t.key, start: Math.floor(m / 30) * 30 });
        },
      }, linie, el('ul', {}, ...bloecke)));
  });

  const raster = el('div', { class: 'raster' }, stunden, ...spalten);
  raster.style.setProperty('--stunden', bis - von);
  const legende = el('ul', { class: 'legende' }, ...plan.categories.map(c => el('li', { farbe: c.farbe }, c.label)));
  return el('main', { class: 'wochenansicht' }, kopf, renderWarnungen(plan), raster,
    el('div', { class: 'unten' }, legende, renderStatus(plan)));
}

/* ---------- Dialoge ---------- */

function dialog({ titel, knopf, inhalt, sichern }) {
  const fehler = el('p', { class: 'dlg-fehler', role: 'alert' });
  const ok = knopf ? el('button', { type: 'submit', class: 'dlg-ok' }, knopf) : el('span');
  const form = el('form', { novalidate: '', onsubmit: e => { e.preventDefault(); if (sichern) tue(sichern); } },
    el('header', {}, el('button', { type: 'button', onclick: () => fenster.close() }, 'Abbrechen'), el('h2', { id: 'dlg-titel' }, titel), ok),
    el('div', { class: 'dlg-inhalt' }, fehler));
  const fenster = el('dialog', { 'aria-labelledby': 'dlg-titel' }, form);
  // Führt eine Aktion aus; bei Fehlern bleibt alles Eingegebene stehen.
  const tue = async aktion => {
    if (form.inert) return;
    form.inert = true;
    fehler.textContent = '';
    if (knopf) ok.textContent = 'Moment …';
    try { await aktion(); fenster.close(); }
    catch (e) { fehler.textContent = e.message; }
    finally { form.inert = false; if (knopf) ok.textContent = knopf; }
    if (fehler.textContent) fehler.scrollIntoView({ block: 'nearest' });
  };
  form.lastChild.append(...inhalt({ tue, schliessen: () => fenster.close() }).filter(Boolean));
  fenster.addEventListener('close', () => fenster.remove());
  document.body.append(fenster);
  fenster.showModal();
  return fenster;
}

const feldMit = (label, eingabe) => el('label', { class: 'eingabe' }, el('span', {}, label), eingabe);

async function speichern(aendere) {
  state.lauf++; // laufende Ladevorgänge verwerfen
  const plan = await savePlan(aendere);
  state.lauf++;
  state.plan = plan;
  state.fehler = null;
  render();
}

async function leerBeginnen() {
  try {
    await speichern(roh => {
      const { categories } = roh;
      for (const k of Object.keys(roh)) delete roh[k];
      Object.assign(roh, leererPlan(categories));
    });
  } catch (e) { state.fehler = e.message; render(); }
}

// Zuletzt benutzte Blöcke als schnelle Vorlagen.
function vorlagen(plan) {
  const gesehen = new Set();
  return [...plan.bloecke].sort((a, b) => b.datum.localeCompare(a.datum)).concat(plan.recurring).filter(b => {
    const k = [b.kategorie, b.titel, b.von, b.bis].join('|');
    return !gesehen.has(k) && gesehen.add(k);
  }).slice(0, 6);
}

function blockDialog({ block = null, datum = block.datum, start }) {
  const plan = state.plan;
  if (!plan.categories.length) return;
  const hhmm = m => `${zwei(Math.floor(m / 60))}:${zwei(m % 60)}`;
  const ende = Math.max(0, ...tagVon(plan, datum).bloecke.map(b => b.ende));
  const von0 = block ? block.start : Math.min(start ?? (ende || Math.max(minuten(plan.tagesrahmen.von), 480)), 22 * 60 + 59);
  const id = block && block.herkunft !== 'recurring' ? block.id : neueId();

  const titel = el('input', { type: 'text', name: 'titel', maxlength: '80', autocomplete: 'off', enterkeyhint: 'done', placeholder: 'z. B. Gym' });
  const tag = el('input', { type: 'date', name: 'datum', required: '' });
  const von = el('input', { type: 'time', name: 'von', required: '' });
  const bis = el('input', { type: 'time', name: 'bis', required: '' });
  titel.value = block?.titel ?? '';
  tag.value = datum;
  von.value = hhmm(von0);
  bis.value = block?.bis ?? hhmm(Math.min(von0 + 60, 23 * 60 + 59));

  // Beim Verschieben des Beginns bleibt die Dauer erhalten.
  let alterStart = von.value;
  von.addEventListener('change', () => {
    if (von.value && bis.value && alterStart) {
      const laenge = minuten(bis.value) - minuten(alterStart);
      if (laenge > 0) bis.value = hhmm(Math.min(minuten(von.value) + laenge, 23 * 60 + 59));
    }
    alterStart = von.value || alterStart;
  });

  const gewaehlt = block?.kategorie.id ?? plan.categories[0].id;
  const radios = plan.categories.map(c => {
    const radio = el('input', { type: 'radio', name: 'kategorie', value: c.id });
    radio.checked = c.id === gewaehlt;
    return radio;
  });
  const kategorien = el('fieldset', { class: 'kategorien' }, el('legend', {}, 'Kategorie'),
    ...plan.categories.map((c, i) => el('label', { farbe: c.farbe }, radios[i], el('span', {}, c.label))));

  const schnell = block ? [] : vorlagen(plan).map(v => el('button', {
    type: 'button',
    farbe: plan.categories.find(c => c.id === v.kategorie).farbe,
    onclick: () => {
      titel.value = v.titel; von.value = alterStart = v.von; bis.value = v.bis;
      for (const x of radios) x.checked = x.value === v.kategorie;
    },
  }, el('b', {}, v.titel), ` ${v.von} – ${v.bis}`));

  dialog({
    titel: block ? 'Block bearbeiten' : 'Neuer Block',
    knopf: 'Sichern',
    sichern: async () => {
      if (!tag.value) throw new Error('Bitte einen Tag wählen.');
      if (!von.value || !bis.value) throw new Error('Bitte Beginn und Ende angeben.');
      if (minuten(bis.value) <= minuten(von.value)) throw new Error('Das Ende muss nach dem Beginn liegen.');
      const kategorie = radios.find(x => x.checked).value;
      const neu = {
        id, datum: tag.value, kategorie, von: von.value.slice(0, 5), bis: bis.value.slice(0, 5),
        titel: titel.value.trim() || plan.categories.find(c => c.id === kategorie).label,
      };
      await speichern(roh => setzeBlock(roh, block, neu));
    },
    inhalt: ({ tue, schliessen }) => {
      let sicher = false;
      return [
        block?.herkunft === 'recurring' && el('p', { class: 'dlg-text' }, 'Wiederkehrender Block. Änderungen gelten nur für diesen Tag.'),
        schnell.length > 0 && el('div', { class: 'vorlagen', role: 'group', 'aria-label': 'Zuletzt benutzt' }, ...schnell),
        kategorien,
        feldMit('Titel', titel),
        feldMit('Tag', tag),
        el('div', { class: 'zwei' }, feldMit('Von', von), feldMit('Bis', bis)),
        !block && el('button', { type: 'button', class: 'knopf', onclick: () => { schliessen(); kopierDialog(tag.value || datum); } }, 'Von anderem Tag übernehmen'),
        block && el('button', {
          type: 'button', class: 'knopf loeschen',
          onclick: e => {
            if (!sicher) { sicher = true; e.currentTarget.textContent = 'Wirklich löschen?'; return; }
            tue(() => speichern(roh => entferneBlock(roh, block)));
          },
        }, 'Block löschen'),
      ];
    },
  });
}

function kopierDialog(ziel) {
  const abstaende = [...Array.from({ length: 14 }, (_, i) => -1 - i), ...Array.from({ length: 7 }, (_, i) => i + 1)];
  const tage = abstaende.map(n => tagVon(state.plan, toKey(plusTage(fromKey(ziel), n)))).filter(t => t.bloecke.length);
  dialog({
    titel: 'Tag übernehmen',
    inhalt: ({ tue }) => [
      el('p', { class: 'dlg-text' }, tage.length
        ? `Blöcke nach ${langesDatum(fromKey(ziel))} kopieren. Vorhandene bleiben stehen.`
        : 'In der Nähe gibt es noch keinen Tag mit Blöcken.'),
      ...tage.map(t => {
        const kopien = t.bloecke.map(b => ({ id: neueId(), kategorie: b.kategorie.id, von: b.von, bis: b.bis, titel: b.titel }));
        return el('button', { type: 'button', class: 'zeile', onclick: () => tue(() => speichern(roh => kopiereBloecke(roh, kopien, ziel))) },
          el('b', {}, langesDatum(t.datum)), el('span', {}, t.bloecke.map(b => `${b.titel} ${b.von}`).join(', ')));
      }),
    ],
  });
}

function fokusDialog(montag) {
  const woche = wocheVon(state.plan, montag);
  const fokus = el('textarea', { rows: '2', maxlength: '140', placeholder: 'Worum geht es diese Woche?' });
  fokus.value = woche?.fokus ?? '';
  const ziele = [0, 1, 2].map(i => {
    const feld = el('input', { type: 'text', maxlength: '80', autocomplete: 'off' });
    feld.value = woche?.ziele[i] ?? '';
    return feld;
  });
  dialog({
    titel: `Fokus KW ${kalenderwoche(montag)}`,
    knopf: 'Sichern',
    sichern: async () => {
      const text = fokus.value.replace(/\s+/g, ' ').trim();
      const liste = ziele.map(z => z.value.trim()).filter(Boolean);
      if (!text && liste.length) throw new Error('Bitte auch einen Fokus in einem Satz angeben.');
      await speichern(roh => setzeFokus(roh, montag, text, liste));
    },
    inhalt: () => [feldMit('Fokus in einem Satz', fokus), ...ziele.map((z, i) => feldMit(`Ziel ${i + 1}`, z))],
  });
}

async function verbinde(zugang) {
  let repo;
  try { repo = await github(zugang, ''); }
  catch (e) {
    if (e.art === 'fehlt') throw new Error('Repo nicht gefunden. Stimmt der Name, und ist der Schlüssel dafür freigegeben?');
    throw e;
  }
  if (!repo.private) throw new Error('Dieses Repo ist öffentlich. Bitte ein privates verwenden, damit dein Plan privat bleibt.');
  const q = githubQuelle(zugang);
  try { parsePlan((await q.lese()).text); }
  catch (e) {
    if (e.art !== 'fehlt') throw e;
    // Erstes Gerät: eigenen Plan hochladen, die Beispielwoche nicht.
    const lokal = parsePlan((await lokaleQuelle.lese()).text);
    await q.schreibe(`${JSON.stringify(lokal.beispiel ? leererPlan(lokal.categories) : lokal, null, 2)}\n`);
  }
  merke(SPEICHER.zugang, zugang);
  await neuLaden();
}

async function neuLaden() {
  const lauf = ++state.lauf;
  const plan = await loadPlan();
  if (lauf !== state.lauf) return;
  state.plan = plan;
  state.fehler = null;
  render();
}

function zugangDialog() {
  const zugang = zugangsdaten();
  const repo = el('input', { type: 'text', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', autocomplete: 'off', placeholder: 'benutzername/wochenfokus-daten' });
  const token = el('input', { type: 'password', autocomplete: 'off', placeholder: zugang ? 'unverändert lassen oder ersetzen' : 'github_pat_…' });
  repo.value = zugang?.repo ?? '';
  dialog({
    titel: 'GitHub',
    knopf: 'Verbinden',
    sichern: async () => {
      const name = repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');
      const geheim = token.value.trim() || (name === zugang?.repo ? zugang.token : '');
      if (!/^[\w-]+\/[\w.-]+$/.test(name)) throw new Error('Das Repo braucht die Form benutzername/wochenfokus-daten.');
      if (!/^[\w-]+$/.test(geheim)) throw new Error('Bitte den GitHub-Schlüssel einfügen.');
      await verbinde({ repo: name, token: geheim });
    },
    inhalt: ({ tue }) => [
      el('p', { class: 'dlg-text' }, 'Dein Plan liegt in deinem privaten Repo. Der Schlüssel bleibt nur in diesem Browser gespeichert.'),
      feldMit('Privates Repo', repo),
      feldMit('Schlüssel', token),
      zugang && el('button', {
        type: 'button', class: 'knopf loeschen',
        onclick: () => tue(async () => {
          vergiss(SPEICHER.zugang);
          vergiss(SPEICHER.kopie);
          await neuLaden();
        }),
      }, 'Auf diesem Gerät trennen'),
    ],
  });
}

/* ---------- Ablauf ---------- */

function render(animieren = false) {
  if (!state.plan) return;
  const zeit = jetzt();
  const woche = buildWeek(state.plan, montagVon(state.tag ? fromKey(state.tag) : zeit));
  const tag = woche.find(t => t.key === (state.tag ?? toKey(zeit)));
  state.zieleOffen = app.querySelector('details')?.open ?? state.zieleOffen;
  const aktiv = document.activeElement;
  const fokusId = app.contains(aktiv) ? aktiv.dataset.id : null;
  const fokusZiele = aktiv?.tagName === 'SUMMARY';
  app.replaceChildren(breit.matches
    ? renderWeek(state.plan, woche, zeit)
    : renderDay(state.plan, woche, tag, zeit, animieren));
  if (fokusId) app.querySelector(`[data-id="${CSS.escape(fokusId)}"]`)?.focus({ preventScroll: true });
  if (fokusZiele) app.querySelector('summary')?.focus({ preventScroll: true });
}

async function laden() {
  try { await neuLaden(); }
  catch (e) {
    console.error(e);
    state.fehler = e.message;
    // Ein bereits geladener Plan bleibt stehen.
    if (state.plan) render();
    else app.replaceChildren(
      el('p', { class: 'status', role: 'alert' }, e.message),
      el('p', { class: 'status-aktion' }, el('button', { type: 'button', class: 'knopf', onclick: zugangDialog }, 'Verbindung prüfen')));
  }
}

// Sofort den letzten Stand zeigen, dann aktualisieren.
state.plan = planAusKopie();
render();
laden();
breit.addEventListener('change', () => render());
setInterval(() => { if (!document.hidden) render(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); laden(); } });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
