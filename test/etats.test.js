'use strict';
// États : cumuls annuels du bulletin, récapitulatif par rubrique, comparaison avec le mois précédent.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/main/rapports');
const repo = require('../src/main/repo');
const { bulletinHtml } = require('../src/main/bulletin');

test('cumuls annuels : bulletins de janvier au mois + reprise (imposable, IR, TRIMF)', async () => {
  const db = { async query(sql, p) {
    if (/SUM\(b\.Brut\) AS Brut/.test(sql)) { assert.deepEqual([p.a, p.m], [2026, 11]); return [{ EmployeId: 7, n: 5, Brut: 1000, BaseImposable: 900, Cot: 50, IR: 100, TRIMF: 10, Net: 800 }]; }
    if (/FROM paie\.CumulAnterieur/.test(sql)) return [{ EmployeId: 7, NbMois: 6, BrutImposable: 600, IrRetenu: 60, TrimfRetenu: 6 }, { EmployeId: 8, NbMois: 6, BrutImposable: 1, IrRetenu: 1, TrimfRetenu: 1 }];
    throw new Error(sql);
  } };
  const c = await repo.cumulsAnnuels(db, { Annee: 2026, Mois: 11 }, null);
  assert.deepEqual(c.get(7), { mois: 11, Brut: 1000, BaseImposable: 1500, TotalCotisSalariales: 50, ImpotRevenu: 160, TRIMF: 16, Net: 800, reprise: true });
  assert.equal(c.has(8), false);   // pas de bulletin cette année dans l'application : pas de cumul affiché
});

test('bulletin : ligne des cumuls annuels', () => {
  const b = { Nom: 'DIOP', Prenom: 'Awa', Matricule: 'M1', lignes: [], Brut: 1, Net: 1, TotalCotisSalariales: 0, ImpotRevenu: 0, TRIMF: 0, AutresRetenues: 0, TotalCotisPatronales: 0, CoutEmployeur: 0, NombreParts: 1,
    cumuls: { mois: 11, Brut: 3300000, BaseImposable: 3000000, TotalCotisSalariales: 200000, ImpotRevenu: 250000, TRIMF: 11000, Net: 2800000, reprise: false } };
  const h = bulletinHtml(b, { Annee: 2026, Mois: 11 }, { Nom: 'SFD' });
  assert.match(h, /Cumuls 2026 \(janvier à novembre\)/);
  assert.match(h, /11 mois<\/td><td class="n">3 300 000<\/td><td class="n">3 000 000<\/td><td class="n">200 000<\/td><td class="n">250 000<\/td>/);
});

test('récapitulatif par rubrique : totaux et net', () => {
  const r = R.buildRubriques([
    { Code: 'SALBASE', Rubrique: 'Salaire de base', Type: 'GAIN', NbAgents: 3, Gains: 900000, Retenues: 0, Patronal: 0 },
    { Code: 'PRET', Rubrique: 'Prêt', Type: 'RETENUE', NbAgents: 1, Gains: 0, Retenues: 50000, Patronal: 0 },
    { Code: 'IPRES_RG_PAT', Rubrique: 'IPRES RG (employeur)', Type: 'PATRONAL', NbAgents: 3, Gains: 0, Retenues: 0, Patronal: 75600 },
  ], { annee: 2026, moisDebut: 11, moisFin: 11 }, {});
  assert.deepEqual([r.totals.Gains, r.totals.Retenues, r.totals.Patronal], [900000, 50000, 75600]);
  assert.match(r.kpis[2].value, /850.000 FCFA/);
  assert.deepEqual(r.rows.map((x) => x.TypeLib), ['Gain', 'Retenue', 'Part patronale']);
});

test('comparaison M-1 : écarts, nouveaux, sortis, stables, rubriques qui changent', () => {
  const B = (Courant, EmployeId, Net, IR = 10000) => ({ Courant, EmployeId, Matricule: `M${EmployeId}`, Nom: `N${EmployeId}`, Prenom: 'P', Net, Brut: Net * 1.2, ImpotRevenu: IR });
  const raw = {
    precedent: { a: 2026, m: 10 },
    bulletins: [B(0, 1, 500000), B(1, 1, 560000), B(0, 2, 400000), B(1, 2, 402000), B(1, 3, 300000), B(0, 4, 250000), B(0, 5, 300000), B(1, 5, 301000, 30000)],
    lignes: [{ Courant: 0, EmployeId: 1, Cle: '4', Rubrique: 'Indemnité de logement', Gain: 100000, Retenue: 0 }, { Courant: 1, EmployeId: 1, Cle: '4', Rubrique: 'Indemnité de logement', Gain: 160000, Retenue: 0 },
      { Courant: 1, EmployeId: 1, Cle: '13', Rubrique: 'Prêt', Gain: 0, Retenue: 20000 }],
  };
  const r = R.buildEcarts(raw, { annee: 2026, mois: 11, seuil: 5, vue: 'ecarts' }, {});
  const st = Object.fromEntries(r.rows.map((x) => [x.Matricule, x.Statut]));
  assert.deepEqual(st, { M1: 'Écart à vérifier', M5: 'Écart à vérifier', M3: 'Nouveau ce mois', M4: 'Plus de bulletin' });   // M2 stable masqué ; M5 : IR qui triple
  const m1 = r.rows.find((x) => x.Matricule === 'M1');
  assert.deepEqual([m1.EcartNet, m1.EcartPct], [60000, 12]);
  assert.equal(m1.Details, 'Indemnité de logement +60 000 ; Prêt : nouveau 20 000 (retenue)');
  assert.equal(r.kpis[0].value, '2');
  assert.equal(R.buildEcarts(raw, { annee: 2026, mois: 11, seuil: 5, vue: 'tous' }, {}).rows.length, 5);
  assert.match(r.title, /Novembre 2026 \/ Octobre 2026/);
});
