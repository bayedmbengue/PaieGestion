'use strict';
/**
 * Lecture de tableaux importés : classeur Excel (.xlsx, première feuille) ou fichier CSV (séparateur ; , ou tabulation).
 * Aucun module externe : le .xlsx est une archive ZIP de fichiers XML, lue avec zlib (fourni par Node.js).
 */
const zlib = require('zlib');

const MAX_OCTETS = 3 * 1024 * 1024;   // en base64 la requête reste sous la limite de 5 Mo du lanceur web
const MAX_LIGNES = 5000;

/** Fichiers d'une archive ZIP : Map nom → Buffer décompressé (méthodes « stockée » et « deflate »). */
function lireZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Fichier Excel illisible (archive incomplète). Enregistrez-le de nouveau au format .xlsx ou .csv.");
  const n = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('Fichier Excel illisible (répertoire de l\'archive).');
    const methode = buf.readUInt16LE(off + 10);
    const taille = buf.readUInt32LE(off + 20);
    const lnom = buf.readUInt16LE(off + 28); const lext = buf.readUInt16LE(off + 30); const lcom = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const nom = buf.slice(off + 46, off + 46 + lnom).toString('utf8');
    off += 46 + lnom + lext + lcom;
    if (!/^(xl\/|\[Content_Types\])/.test(nom)) continue;
    const debut = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const brut = buf.slice(debut, debut + taille);
    if (methode === 0) files.set(nom, brut);
    else if (methode === 8) files.set(nom, zlib.inflateRawSync(brut, { maxOutputLength: 64 * 1024 * 1024 }));
  }
  return files;
}

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decoder = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return XML_ENT[e.toLowerCase()];
});
/** Texte d'un élément <si> ou <is> : concaténation de ses <t>. */
const texteRiche = (xml) => [...String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decoder(m[1])).join('');
const colIndex = (ref) => { let n = 0; for (const c of ref.replace(/\d+/g, '')) n = n * 26 + (c.charCodeAt(0) - 64); return n - 1; };

/** Première feuille d'un classeur .xlsx : tableau de lignes (tableaux de valeurs : texte, nombre ou booléen). */
function lireXlsx(buf) {
  const f = lireZip(buf);
  const txt = (nom) => (f.has(nom) ? f.get(nom).toString('utf8') : null);
  let feuille = 'xl/worksheets/sheet1.xml';
  const wb = txt('xl/workbook.xml'); const rels = txt('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const premiere = wb.match(/<sheet\b[^>]*\br:id="([^"]+)"/);
    if (premiere) {
      const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${premiere[1]}"`));
      const cible = rel && (rel.match(/Target="([^"]+)"/) || [])[1];
      if (cible) feuille = cible.startsWith('/') ? cible.slice(1) : `xl/${cible.replace(/^\.\//, '')}`;
    }
  }
  const xml = txt(feuille);
  if (!xml) throw new Error('Classeur sans feuille de calcul lisible.');
  const partages = (txt('xl/sharedStrings.xml') || '').match(/<si>[\s\S]*?<\/si>/g) || [];
  const chaines = partages.map(texteRiche);
  const lignes = [];
  for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const r = Number((row[1].match(/\br="(\d+)"/) || [])[1]) - 1;
    const vals = [];
    for (const c of row[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]; const corps = c[2] || '';
      const ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1];
      const t = (attrs.match(/\bt="([a-zA-Z]+)"/) || [])[1] || 'n';
      const v = (corps.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let val = null;
      if (t === 's') val = v != null ? chaines[Number(v)] : null;
      else if (t === 'inlineStr') val = texteRiche((corps.match(/<is>([\s\S]*?)<\/is>/) || [])[1] || '');
      else if (t === 'str' || t === 'e') val = v != null ? decoder(v) : null;
      else if (t === 'b') val = v === '1';
      else val = v != null && v !== '' ? Number(v) : null;
      vals[ref ? colIndex(ref) : vals.length] = val;
    }
    lignes[Number.isFinite(r) && r >= 0 ? r : lignes.length] = Array.from(vals, (x) => (x === undefined ? null : x));
    if (lignes.length > MAX_LIGNES + 1) throw new Error(`Fichier trop long : ${MAX_LIGNES} lignes au plus.`);
  }
  return Array.from(lignes, (l) => l || []);
}

/** Fichier CSV (UTF-8, éventuellement avec BOM) : séparateur détecté sur la première ligne, guillemets gérés. */
function lireCsv(buf) {
  let s = buf.toString('utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const premiere = s.split(/\r?\n/, 1)[0] || '';
  const sep = [';', '\t', ','].map((c) => [c, premiere.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const lignes = []; let ligne = []; let cell = ''; let guill = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (guill) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') guill = false; else cell += c;
    } else if (c === '"') guill = true;
    else if (c === sep) { ligne.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      ligne.push(cell); lignes.push(ligne); ligne = []; cell = '';
      if (lignes.length > MAX_LIGNES + 1) throw new Error(`Fichier trop long : ${MAX_LIGNES} lignes au plus.`);
    } else cell += c;
  }
  if (cell !== '' || ligne.length) { ligne.push(cell); lignes.push(ligne); }
  return lignes.map((l) => l.map((x) => (x.trim() === '' ? null : x.trim())));
}

/** Clé de colonne normalisée : minuscules, sans accents ni ponctuation (« N° de compte » → « ndecompte »). */
const cle = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Lit un fichier importé et renvoie { colonnes, lignes } : `lignes` = objets indexés par la clé normalisée de l'en-tête,
 * avec `_ligne` = numéro de ligne dans le fichier. Les lignes entièrement vides sont ignorées.
 */
function lireTableau(nomFichier, base64) {
  const buf = Buffer.from(String(base64 || ''), 'base64');
  if (!buf.length) throw new Error('Fichier vide.');
  if (buf.length > MAX_OCTETS) throw new Error('Fichier trop volumineux (3 Mo au plus).');
  const nom = String(nomFichier || '').toLowerCase();
  let rows;
  if (nom.endsWith('.xlsx') || (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50)) rows = lireXlsx(buf);
  else if (nom.endsWith('.xls')) throw new Error("Ancien format Excel (.xls) non pris en charge : dans Excel, « Enregistrer sous » au format .xlsx ou .csv.");
  else rows = lireCsv(buf);
  const iEntete = rows.findIndex((r) => r && r.some((v) => v != null && String(v).trim() !== ''));
  if (iEntete < 0) throw new Error('Le fichier ne contient aucune donnée.');
  const colonnes = rows[iEntete].map((h) => (h == null ? '' : String(h).trim()));
  const cles = colonnes.map(cle);
  const lignes = [];
  for (let i = iEntete + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    if (!r.some((v) => v != null && String(v).trim() !== '')) continue;
    const o = { _ligne: i + 1 };
    cles.forEach((k, j) => { if (k) o[k] = r[j] == null ? null : r[j]; });
    lignes.push(o);
  }
  return { colonnes, lignes };
}

// ── Conversions des cellules
/** Date : AAAA-MM-JJ, JJ/MM/AAAA, JJ-MM-AAAA ou numéro de série Excel. Renvoie AAAA-MM-JJ ou null ; lève une erreur si illisible. */
function enDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v))) {
    const n = Number(v);
    if (n > 20000 && n < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let a; let mo; let j;
  if (m) [a, mo, j] = [m[1], m[2], m[3]];
  else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [j, mo, a] = [m[1], m[2], m[3]];
  else throw new Error(`date illisible « ${s} » (attendu JJ/MM/AAAA)`);
  const iso = `${a}-${String(mo).padStart(2, '0')}-${String(j).padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) throw new Error(`date inexistante « ${s} »`);
  return iso;
}
/** Nombre : accepte « 350 000 », « 350000,50 », « 1.234,5 ». */
function enNombre(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/[\s  ]/g, '').replace(/fcfa$/i, '');
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`nombre illisible « ${v} »`);
  return n;
}
/** Oui / non : oui, o, x, 1, vrai, true, cadre… */
function enBool(v) {
  if (v == null || v === '') return false;
  if (typeof v === 'boolean') return v;
  return /^(oui|o|x|1|vrai|true|yes|y)$/i.test(String(v).trim());
}

/** Fichier modèle CSV (séparateur ;, UTF-8 avec BOM : s'ouvre directement dans Excel). */
function modeleCsv(entetes, exemples = []) {
  const cell = (v) => (/[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return '﻿' + [entetes, ...exemples].map((l) => l.map(cell).join(';')).join('\r\n') + '\r\n';
}

module.exports = { lireZip, lireXlsx, lireCsv, lireTableau, cle, enDate, enNombre, enBool, modeleCsv, MAX_LIGNES };
