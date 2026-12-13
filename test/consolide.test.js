// Écritures consolidées par numéro de compte et impression
const test = require('node:test');
const assert = require('node:assert/strict');
const { consoliderParCompte } = require('../src/main/compta');
const { ecrituresHtml } = require('../src/main/comptaPdf');

const lignes = [
  { compte: '661', compteLibelle: 'Rémunérations', libelle: 'Salaire de base', debit: 900000, credit: 0, section: 'AG' },
  { compte: '661', compteLibelle: 'Rémunérations', libelle: 'Salaire de base', debit: 500000, credit: 0, section: 'CR' },
  { compte: '661', compteLibelle: 'Rémunérations', libelle: 'Prime', debit: 100000, credit: 0, section: 'AG' },
  { compte: '4311', compteLibelle: '', libelle: 'IPRES salarié', debit: 0, credit: 84000 },
  { compte: '4311', compteLibelle: '', libelle: 'IPRES employeur', debit: 0, credit: 126000 },
  { compte: '664', compteLibelle: 'Charges sociales', libelle: 'IPRES employeur', debit: 126000, credit: 0, section: 'AG' },
  { compte: '422', compteLibelle: 'Personnel, rémunérations dues', libelle: 'Net à payer', debit: 0, credit: 1416000 },
  { compte: '422', compteLibelle: 'Personnel, rémunérations dues', libelle: 'Acompte', debit: 50000, credit: 0 },
  { compte: '4471', compteLibelle: 'IR', libelle: 'IR', debit: 0, credit: 50000 },
];

test('consolidé : une ligne par numéro de compte, triée, mouvements et soldes', () => {
  const c = consoliderParCompte(lignes, { 4311: 'IPRES' });
  assert.deepEqual(c.lignes.map((l) => l.compte), ['422', '4311', '4471', '661', '664']);
  const l661 = c.lignes.find((l) => l.compte === '661');
  assert.equal(l661.debit, 1500000); assert.equal(l661.soldeDebit, 1500000); assert.equal(l661.soldeCredit, 0);
  assert.deepEqual(l661.libelles, ['Salaire de base', 'Prime']);
  const l422 = c.lignes.find((l) => l.compte === '422');
  assert.equal(l422.debit, 50000); assert.equal(l422.credit, 1416000); assert.equal(l422.soldeCredit, 1366000);
  assert.equal(c.lignes.find((l) => l.compte === '4311').compteLibelle, 'IPRES');   // intitulé repris du plan
  assert.equal(c.totalDebit, 1676000); assert.equal(c.totalCredit, 1676000); assert.ok(c.equilibre);
  assert.equal(c.totalSoldeDebit, 1626000); assert.equal(c.totalSoldeCredit, 1626000);
});

test('impression : consolidé et détail, en-tête et totaux', () => {
  const base = { periode: { Annee: 2026, Mois: 11 }, journal: 'OD', piece: 'PAIE-2026-11', date: '2026-11-30', equilibre: true };
  const h = ecrituresHtml({ ...base, consolide: true, ...consoliderParCompte(lignes) }, { Nom: 'SFD Test', NINEA: '123' });
  assert.match(h, /Écritures de paie consolidées par numéro de compte/);
  assert.match(h, /novembre 2026 — Journal <b>OD<\/b> — Pièce <b>PAIE-2026-11<\/b> — Date <b>30\/11\/2026<\/b>/);
  assert.match(h, /Total \(5 comptes\)/);
  assert.match(h, /SFD Test/);
  assert.match(h, /Visa du comptable/);
  const d = ecrituresHtml({ ...base, lignes, totalDebit: 1676000, totalCredit: 1676000, analytique: true }, {});
  assert.match(d, /<th>Section<\/th>/);
  assert.match(d, /<h1>Écritures de paie<\/h1>/);
  assert.doesNotMatch(d, /<script/i);
});
