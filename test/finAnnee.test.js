// Lot E : assistant de fin d'année (src/main/finAnnee.js) et aide intégrée (renderer/aide.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const fa = require('../src/main/finAnnee');

/** Fausse base : décrit une année ; toute requête non prévue fait échouer le test. */
function fausseBase({ periodes, treizieme = null, nbTreizieme = 0, versements = [], cdd = [], nonVerifies = 0, sauvegarde = null, janvier = false }) {
  return { async query(sql, p) {
    if (/FROM paie\.PeriodePaie p WHERE p\.Annee = @a ORDER BY p\.Mois/.test(sql)) { assert.equal(p.a, 2026); return periodes; }
    if (/TreiziemeActif/.test(sql)) return treizieme ? [{ TreiziemeActif: 1, TreiziemeMois: treizieme, TreiziemeMode: 'RUBRIQUES', TreiziemeMontant: null, TreiziemeRubriques: 'SALBASE', TreiziemeProrata: 0 }] : [{ TreiziemeActif: 0 }];
    if (/r\.Code = N'TREIZIEME' AND p\.Annee = @a/.test(sql)) return [{ n: nbTreizieme }];
    if (/FROM paie\.VersementFiscal WHERE Annee = @a/.test(sql)) return versements.map((Mois) => ({ Mois }));
    if (/EcheanceContrat <= @fin/.test(sql)) { assert.equal(p.fin, '2026-12-31'); return cdd; }
    if (/ParametreLegal WHERE Verifie=0/.test(sql)) return [{ n: nonVerifies }];
    if (/FROM paie\.ParametreApp WHERE Cle=@k/.test(sql)) return sauvegarde && p.k === 'SAUVEGARDE_DERNIERE' ? [{ Valeur: JSON.stringify(sauvegarde) }] : [];
    if (/WHERE Annee = @a AND Mois = 1/.test(sql)) { assert.equal(p.a, 2027); return janvier ? [{ Id: 99, Cloturee: 0 }] : []; }
    throw new Error('Requête inattendue : ' + sql.slice(0, 80));
  } };
}
const douze = (f) => Array.from({ length: 12 }, (_, i) => f(i + 1));
const etape = (b, code) => b.etapes.find((e) => e.code === code);
const MAINTENANT = new Date('2027-01-05T10:00:00Z');

test("fin d'année : exercice incomplet, chaque étape dit ce qui manque", async () => {
  const periodes = douze((m) => ({ Mois: m, Cloturee: m <= 10 ? 1 : 0, Nb: m <= 11 ? 25 : 0 }));
  const b = await fa.bilan(fausseBase({ periodes, treizieme: 12, nbTreizieme: 0, versements: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    cdd: [{ Matricule: 'C01', Nom: 'NDIAYE', Prenom: 'Awa', EcheanceContrat: new Date('2026-11-30') }], nonVerifies: 2 }), 2026, MAINTENANT);
  const p = etape(b, 'PERIODES');
  assert.equal(p.statut, 'afaire');
  assert.equal(p.message, '10 mois sur 12 clôturés.');
  assert.deepEqual(p.details, ['Ouverts mais non calculés : décembre.', 'Calculés, à valider et clôturer : novembre.']);
  assert.equal(etape(b, 'TREIZIEME').statut, 'afaire');
  assert.match(etape(b, 'TREIZIEME').message, /recalculez la paie de décembre/);
  assert.equal(etape(b, 'VERSEMENTS').statut, 'afaire');
  assert.deepEqual(etape(b, 'VERSEMENTS').details, ['Mois à compléter : novembre, décembre (Déclarations › État 1024 › Versements et quittances).']);
  assert.equal(etape(b, 'CONTRATS').statut, 'attention');
  assert.deepEqual(etape(b, 'CONTRATS').details, ['C01 NDIAYE Awa — échéance 30/11/2026']);
  assert.equal(etape(b, 'PARAMETRES').statut, 'attention');
  assert.match(etape(b, 'PARAMETRES').message, /^2 paramètre\(s\).*loi de finances 2027/);
  assert.equal(etape(b, 'SAUVEGARDE').statut, 'afaire');
  assert.equal(etape(b, 'OUVERTURE').statut, 'info');
  assert.equal(b.termine, false);
  assert.equal(b.afaire, 4);
  assert.equal(b.attention, 2);
});

test("fin d'année : exercice terminé", async () => {
  const b = await fa.bilan(fausseBase({ periodes: douze((m) => ({ Mois: m, Cloturee: 1, Nb: 25 })), treizieme: 12, nbTreizieme: 25,
    versements: douze((m) => m), sauvegarde: { date: '2027-01-05T08:00:00Z' }, janvier: true }), 2026, MAINTENANT);
  assert.equal(b.termine, true);
  assert.equal(b.afaire, 0);
  assert.equal(b.attention, 0);
  assert.equal(etape(b, 'TREIZIEME').message, 'Versé à 25 salarié(s).');
  assert.equal(etape(b, 'SAUVEGARDE').statut, 'ok');
  assert.equal(etape(b, 'OUVERTURE').statut, 'ok');
  assert.deepEqual(b.etapes.map((e) => e.code), ['PERIODES', 'TREIZIEME', 'VERSEMENTS', 'CONTRATS', 'PROVISION', 'PARAMETRES', 'SAUVEGARDE', 'OUVERTURE']);
});

test("fin d'année : mois jamais ouverts, 13ème non activé, sauvegarde ancienne", async () => {
  const b = await fa.bilan(fausseBase({ periodes: [{ Mois: 1, Cloturee: 1, Nb: 3 }], versements: douze((m) => m), sauvegarde: { date: '2026-12-20T08:00:00Z' } }), 2026, MAINTENANT);
  assert.deepEqual(etape(b, 'PERIODES').details, ['Jamais ouverts : février, mars, avril, mai, juin, juillet, août, septembre, octobre, novembre, décembre.']);
  assert.equal(etape(b, 'TREIZIEME').statut, 'info');
  assert.equal(etape(b, 'SAUVEGARDE').statut, 'afaire');
  await assert.rejects(fa.bilan(fausseBase({ periodes: [] }), 'abc'), /Année invalide/);
});

test("aide intégrée : fiches complètes, une fiche par page du menu, pas de doublon", () => {
  const ctx = {};
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, '..', 'renderer', 'aide.js'), 'utf8')}\nthis.AIDE = AIDE;`, ctx);
  const ids = ctx.AIDE.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const f of ctx.AIDE) { assert.ok(f.titre && f.html.trim().length > 80, f.id); assert.ok(Array.isArray(f.pages), f.id); }
  const app = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  const nav = [...app.slice(app.indexOf('const NAV = ['), app.indexOf('const PAGES =')).matchAll(/\['([a-z]+)', '/g)].map((m) => m[1]);
  for (const page of nav.filter((p) => p !== 'aide')) assert.ok(ctx.AIDE.some((f) => f.pages.includes(page)), `pas de fiche d'aide pour la page ${page}`);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8'), /<script src="aide\.js"><\/script>\s*<script src="app\.js">/);
});
