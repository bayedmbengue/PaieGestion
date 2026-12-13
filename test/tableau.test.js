'use strict';
// Montants des rubriques par agent : lecture, modifications datées avec historique, import du tableau Excel/CSV.
const test = require('node:test');
const assert = require('node:assert/strict');
const tab = require('../src/main/tableauRubriques');
const importation = require('../src/main/importation');

const RUBS = [
  { Id: 4, Code: 'PRIME_LOG', Libelle: 'Indemnité de logement', Type: 'GAIN', ModeCalcul: 'FIXE', Actif: true, EstSysteme: false },
  { Id: 3, Code: 'PRIME_TRANS', Libelle: 'Indemnité de transport', Type: 'GAIN', ModeCalcul: 'FIXE', Actif: true, EstSysteme: false },
  { Id: 9, Code: 'MUTUELLE', Libelle: 'Mutuelle', Type: 'RETENUE', ModeCalcul: 'POURCENTAGE', Actif: true, EstSysteme: false },
  { Id: 51, Code: 'HS_15', Libelle: 'Heures sup.', Type: 'GAIN', ModeCalcul: 'HEURES', Actif: true, EstSysteme: false },
  { Id: 10, Code: 'PRET', Libelle: 'Prêt', Type: 'RETENUE', ModeCalcul: 'FIXE', Echelonne: true, Actif: true, EstSysteme: false },
];

/** Base en mémoire : la table EmployeRubrique est réellement tenue à jour. */
function base(affectations = []) {
  let seq = 100;
  const er = affectations.map((a) => ({ Actif: 1, DateFin: null, Commentaire: null, Taux: null, Montant: null, ...a }));
  const db = {
    er,
    async query(sql, p = {}) {
      if (/FROM paie\.Rubrique WHERE Actif = 1 AND Type IN/.test(sql)) return RUBS.filter((r) => r.ModeCalcul !== undefined);
      if (/FROM paie\.Rubrique WHERE Id = @id/.test(sql)) return [RUBS.find((r) => r.Id === p.id)];
      if (/FROM paie\.Employe e/.test(sql)) return [{ Id: 7, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa' }, { Id: 8, Matricule: 'M2', Nom: 'FALL', Prenom: 'Modou' }];
      if (/FROM paie\.PeriodePaie/.test(sql)) return [{ Id: 1, Annee: 2027, Mois: 1, Cloturee: false }];
      if (/FROM paie\.Entreprise/.test(sql)) return [];
      if (/FROM paie\.EmployeRubrique WHERE Actif = 1 AND DateDebut <= CAST\(@f AS DATE\)/.test(sql)) {
        return er.filter((a) => a.Actif && a.DateDebut <= p.f && (!a.DateFin || a.DateFin >= p.d)).sort((a, b) => (a.DateDebut < b.DateDebut ? -1 : 1));
      }
      if (/WHERE EmployeId = @e AND RubriqueId = @r AND Actif = 1 AND \(DateFin IS NULL OR DateFin >= CAST\(@d AS DATE\)\)/.test(sql)) {
        return er.filter((a) => a.EmployeId === p.e && a.RubriqueId === p.r && a.Actif && (!a.DateFin || a.DateFin >= p.d)).sort((a, b) => (a.DateDebut < b.DateDebut ? -1 : 1)).map((a) => ({ ...a }));
      }
      if (/SELECT TOP 1 Id FROM paie\.EmployeRubrique/.test(sql)) {
        return er.filter((a) => a.EmployeId === p.e && a.RubriqueId === p.r && a.Actif && a.DateDebut <= (p.fin || '9999-12-31') && (a.DateFin || '9999-12-31') >= p.debut && (p.id == null || a.Id !== p.id)).slice(0, 1);
      }
      if (/INSERT INTO paie\.EmployeRubrique/.test(sql)) { er.push({ Id: ++seq, EmployeId: p.e, RubriqueId: p.r, Montant: p.m, Taux: p.t, DateDebut: p.debut, DateFin: p.fin, Actif: 1, Commentaire: p.c }); return []; }
      if (/UPDATE paie\.EmployeRubrique\s+SET EmployeId/.test(sql)) { Object.assign(er.find((a) => a.Id === p.id), { Montant: p.m, Taux: p.t, DateDebut: p.debut, DateFin: p.fin }); return []; }
      if (/SELECT DateDebut FROM paie\.EmployeRubrique WHERE Id/.test(sql)) return [er.find((a) => a.Id === p.id)];
      if (/UPDATE paie\.EmployeRubrique SET DateFin = @(fin|f)/.test(sql)) { er.find((a) => a.Id === p.id).DateFin = p.fin !== undefined ? p.fin : p.f; return []; }
      if (/DELETE FROM paie\.EmployeRubrique/.test(sql)) { er.splice(er.findIndex((a) => a.Id === p.id), 1); return []; }
      if (/INSERT INTO paie\.JournalAudit/.test(sql)) return [];
      throw new Error('Requête inattendue : ' + sql.slice(0, 90));
    },
    // transaction : en cas d'erreur, la table revient à son état d'avant
    async tx(fn) {
      const avant = er.map((a) => ({ ...a }));
      try { return await fn((t, x) => db.query(t, x)); } catch (e) { er.splice(0, er.length, ...avant); throw e; }
    },
  };
  return db;
}

test('tableau : lecture des montants en vigueur, rubriques en heures et prêts exclues', async () => {
  const db = base([{ Id: 1, EmployeId: 7, RubriqueId: 4, Montant: 100000, DateDebut: '2026-01-01' }, { Id: 2, EmployeId: 8, RubriqueId: 9, Taux: 2.5, DateDebut: '2026-01-01' }]);
  const t = await tab.lire(db);
  assert.equal(t.date, '2027-01-01');   // 1er jour de la période ouverte
  assert.deepEqual(t.rubriques.map((r) => r.Code), ['PRIME_LOG', 'PRIME_TRANS', 'MUTUELLE']);
  assert.deepEqual(t.valeurs, { 7: { 4: 100000 }, 8: { 9: 2.5 } });
});

test("tableau : modification datée — l'ancien montant est clôturé la veille, l'historique est gardé", async () => {
  const db = base([{ Id: 1, EmployeId: 7, RubriqueId: 4, Montant: 100000, DateDebut: '2026-01-01', Commentaire: 'accord 2026' }]);
  const r = await tab.appliquer(db, { dateEffet: '2027-01-01', changements: [
    { EmployeId: 7, RubriqueId: 4, valeur: 120000 },   // modifié
    { EmployeId: 8, RubriqueId: 3, valeur: 26000 },    // nouveau
    { EmployeId: 8, RubriqueId: 9, valeur: 2 },        // nouveau taux
    { EmployeId: 7, RubriqueId: 3, valeur: null },     // rien à retirer
  ] }, null);
  assert.deepEqual([r.crees, r.modifies, r.retires, r.inchanges, r.erreurs.length], [2, 1, 0, 1, 0]);
  const log = db.er.filter((a) => a.EmployeId === 7 && a.RubriqueId === 4);
  assert.deepEqual(log.map((a) => [a.Montant, a.DateDebut, a.DateFin]), [[100000, '2026-01-01', '2026-12-31'], [120000, '2027-01-01', null]]);
  assert.equal(log[1].Commentaire, 'accord 2026');
  assert.equal(db.er.find((a) => a.RubriqueId === 9).Taux, 2);
  assert.deepEqual((await tab.lire(db, '2026-06-01')).valeurs[7], { 4: 100000 });   // le passé ne change pas
});

test('tableau : retrait (clôture ou suppression), correction sur place, valeurs refusées', async () => {
  const db = base([
    { Id: 1, EmployeId: 7, RubriqueId: 4, Montant: 100000, DateDebut: '2026-01-01' },
    { Id: 2, EmployeId: 7, RubriqueId: 3, Montant: 20000, DateDebut: '2027-01-01' },
    { Id: 3, EmployeId: 8, RubriqueId: 4, Montant: 50000, DateDebut: '2027-01-01' },
  ]);
  const r = await tab.appliquer(db, { dateEffet: '2027-01-01', changements: [
    { EmployeId: 7, RubriqueId: 4, valeur: 0 },        // commencée avant : clôturée au 31/12/2026
    { EmployeId: 7, RubriqueId: 3, valeur: null },     // commencée à la date d'effet : supprimée
    { EmployeId: 8, RubriqueId: 4, valeur: 55000 },    // commencée à la date d'effet : corrigée sur place
    { EmployeId: 8, RubriqueId: 9, valeur: 150 },      // taux > 100
    { EmployeId: 8, RubriqueId: 51, valeur: 5 },       // rubrique en heures : hors tableau
    { EmployeId: 8, RubriqueId: 3, valeur: -5 },
  ] }, null);
  assert.deepEqual([r.crees, r.modifies, r.retires], [0, 1, 2]);
  assert.equal(r.erreurs.length, 3);
  assert.equal(db.er.find((a) => a.Id === 1).DateFin, '2026-12-31');
  assert.equal(db.er.find((a) => a.Id === 2), undefined);
  assert.deepEqual(db.er.filter((a) => a.EmployeId === 8 && a.RubriqueId === 4).map((a) => [a.Montant, a.DateDebut, a.DateFin]), [[55000, '2027-01-01', null]]);
});

test("tableau : une affectation qui commence après la date d'effet (même mois ou plus tard) est remplacée, sans erreur", async () => {
  // cas réel : transport saisi au 08/01 à la main, import au 01/01 → « Une affectation active existe déjà… »
  const db = base([{ Id: 1, EmployeId: 7, RubriqueId: 3, Montant: 26000, DateDebut: '2027-01-08' },
    { Id: 2, EmployeId: 7, RubriqueId: 4, Montant: 100000, DateDebut: '2026-01-01' },
    { Id: 3, EmployeId: 7, RubriqueId: 4, Montant: 90000, DateDebut: '2027-03-01' }]);
  const t = await tab.lire(db);
  assert.equal(t.valeurs[7][3], 26000);   // visible dans le tableau du mois
  const r = await tab.appliquer(db, { dateEffet: '2027-01-01', changements: [
    { EmployeId: 7, RubriqueId: 3, valeur: 26000 },    // déjà la valeur du mois : inchangé
    { EmployeId: 7, RubriqueId: 3, valeur: 30000 },    // remplace celle du 08/01
    { EmployeId: 7, RubriqueId: 4, valeur: 120000 },   // remplace aussi celle prévue au 01/03
  ] }, null);
  assert.deepEqual([r.inchanges, r.modifies, r.erreurs], [1, 2, []]);
  const ligne = (rid) => db.er.filter((a) => a.EmployeId === 7 && a.RubriqueId === rid).map((a) => [a.Montant, a.DateDebut, a.DateFin]);
  assert.deepEqual(ligne(3), [[30000, '2027-01-01', null]]);
  assert.deepEqual(ligne(4), [[100000, '2026-01-01', '2026-12-31'], [120000, '2027-01-01', null]]);
});

test("tableau : une modification refusée ne laisse aucune trace (transaction)", async () => {
  const db = base([{ Id: 1, EmployeId: 7, RubriqueId: 4, Montant: 100000, DateDebut: '2026-01-01' }]);
  const q = db.query;
  db.query = async (sql, p) => { if (/INSERT INTO paie\.EmployeRubrique/.test(sql)) throw new Error('panne SQL'); return q(sql, p); };
  const r = await tab.appliquer(db, { dateEffet: '2027-01-01', changements: [{ EmployeId: 7, RubriqueId: 4, valeur: 120000 }] }, null);
  assert.match(r.erreurs[0].erreur, /panne SQL/);
  assert.deepEqual(db.er.map((a) => [a.Id, a.DateFin]), [[1, null]]);
});

test('tableau : une fin prévue est conservée pour la nouvelle valeur', async () => {
  const db = base([{ Id: 1, EmployeId: 7, RubriqueId: 4, Montant: 100000, DateDebut: '2026-01-01', DateFin: '2027-06-30' }]);
  await tab.appliquer(db, { dateEffet: '2027-01-01', changements: [{ EmployeId: 7, RubriqueId: 4, valeur: 120000 }] }, null);
  assert.deepEqual(db.er.map((a) => [a.Montant, a.DateDebut, a.DateFin]), [[100000, '2026-01-01', '2026-12-31'], [120000, '2027-01-01', '2027-06-30']]);
});

const csvB64 = (lignes) => Buffer.from(lignes.join('\r\n')).toString('base64');

test('tableau : maquette pré-remplie, réimport — seuls les changements sont retenus, puis appliqués', async () => {
  const db = base([{ Id: 1, EmployeId: 7, RubriqueId: 4, Montant: 100000, DateDebut: '2026-01-01' }, { Id: 2, EmployeId: 7, RubriqueId: 3, Montant: 26000, DateDebut: '2026-01-01' }]);
  const modele = await importation.TYPES.tableau.modele(db);
  const lignes = modele.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lignes[0], 'Matricule;Nom;Prénom;Indemnité de logement (PRIME_LOG);Indemnité de transport (PRIME_TRANS);Mutuelle % (MUTUELLE)');
  assert.equal(lignes[1], 'M1;DIOP;Awa;100000;26000;');
  // l'utilisateur modifie : M1 logement 120 000, transport retiré (0) ; M2 mutuelle 2,5 % ; M2 inchangé ailleurs
  const f = csvB64([lignes[0], 'M1;DIOP;Awa;120 000;0;', 'M2;FALL;Modou;;;2,5', 'M3;X;Y;5000;;']);
  const a = await importation.analyser(db, 'tableau', 't.csv', f);
  assert.equal(a.dateEffet, '2027-01-01');
  assert.deepEqual([a.total, a.valides], [3, 2]);
  assert.equal(a.lignes[0].libelle, 'M1 — DIOP Awa · Indemnité de logement : 100 000 → 120 000 ; Indemnité de transport : retirée (26 000)');
  assert.match(a.lignes[2].erreurs.join(), /Matricule inconnu/);
  const r = await importation.importer(db, 'tableau', 't.csv', f, null);
  assert.equal(r.importees, 2);
  const t = await tab.lire(db);
  assert.deepEqual(t.valeurs, { 7: { 4: 120000 }, 8: { 9: 2.5 } });
  // même fichier réimporté : plus rien à changer
  assert.equal((await importation.analyser(db, 'tableau', 't.csv', csvB64([lignes[0], 'M1;DIOP;Awa;120000;;', 'M2;FALL;Modou;;;2,5']))).total, 0);
});

test('tableau : colonne non reconnue signalée', async () => {
  const db = base();
  await assert.rejects(importation.analyser(db, 'tableau', 't.csv', csvB64(['Matricule;Prime de bilan', 'M1;5000'])), /Colonnes non reconnues : Prime de bilan/);
  // une colonne peut aussi être nommée par le seul code ou le seul libellé
  const a = await importation.analyser(db, 'tableau', 't.csv', csvB64(['Matricule;PRIME_LOG;indemnite de transport', 'M1;5000;1000']));
  assert.equal(a.valides, 1);
});

test('SQL : un paramètre NULL n\'est jamais utilisé tel quel dans ISNULL (le pilote le déclare nvarchar(1))', () => {
  // ISNULL(@fin, '9999-12-31') avec @fin NULL donnait « 9 » → « Conversion failed when converting date… »
  const fs = require('fs'); const path = require('path');
  const dir = path.join(__dirname, '..', 'src', 'main');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(src, /(ISNULL|COALESCE)\(\s*@\w+\s*,/, `${f} : utilisez ISNULL(CAST(@param AS DATE), …)`);
  }
});

test("tableau : le fichier est reconnu même s'il est importé depuis l'écran des affectations ou des employés", async () => {
  const db = base();
  const f = csvB64(['Matricule;Nom;Prénom;Indemnité de logement (PRIME_LOG);Indemnité de transport (PRIME_TRANS)', 'M1;DIOP;Awa;100000;26000', 'M2;FALL;Modou;;26000']);
  for (const type of ['affectations', 'employes', 'variables']) {
    const a = await importation.analyser(db, type, 't.csv', f);
    assert.equal(a.type, 'tableau');
    assert.deepEqual([a.total, a.valides], [2, 2]);
  }
  const r = await importation.importer(db, 'affectations', 't.csv', f, null);
  assert.equal(r.importees, 2);
  assert.deepEqual((await tab.lire(db)).valeurs, { 7: { 4: 100000, 3: 26000 }, 8: { 3: 26000 } });
});
