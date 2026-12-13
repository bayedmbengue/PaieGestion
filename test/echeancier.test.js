'use strict';
// Prêts : mensualité selon le reste dû, échéancier, remboursement anticipé et solde.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/main/prets');
const rub = require('../src/main/rubriques');

test("mensualité : sans remboursement, identique à l'ancienne règle (n/durée, reste au dernier mois)", () => {
  let reste = 1000000;
  for (let i = 0; i < 12; i++) {
    const m = P.mensualite({ montant: 1000000, duree: 12, idx: i, reste });
    assert.equal(m, rub.mensualitePret(1000000, 12, i));
    reste -= m;
  }
  assert.equal(reste, 0);
  assert.equal(P.mensualite({ montant: 1000000, duree: 12, idx: 12, reste: 5 }), 0);   // après la durée
  assert.equal(P.mensualite({ montant: 1000000, duree: 12, idx: -1, reste: 5 }), 0);   // avant le début
  assert.equal(P.mensualite({ montant: 1000000, duree: 12, idx: 3, reste: 40000 }), 40000);   // jamais plus que le reste
});

test("échéancier : mois passés réels, projection, remboursement anticipé « durée » puis « mensualité »", () => {
  const pret = { MontantPret: 1200000, DureeMois: 12, DateDebut: '2026-01-01' };
  const k = (a, m) => a * 12 + m - 1;
  const retenues = [1, 2, 3].map((m) => ({ k: k(2026, m), montant: 100000 }));   // janvier → mars retenus ; avril = mois ouvert
  let e = P.echeancier(pret, retenues, [], k(2026, 4));
  assert.deepEqual([e.retenu, e.reste], [300000, 900000]);
  assert.deepEqual(e.lignes.slice(2, 5).map((l) => [l.mois, l.montant, l.statut]), [['mars 2026', 100000, 'Retenue'], ['avril 2026', 100000, 'Ce mois'], ['mai 2026', 100000, 'À venir']]);
  assert.equal(e.lignes[11].reste, 0);
  // 400 000 remboursés en avril, même mensualité : le prêt finit en août (5 × 100 000 = 500 000 restants après avril)
  e = P.echeancier(pret, retenues, [{ DateOperation: '2026-04-10', Montant: 400000, Option_: 'DUREE' }], k(2026, 4));
  assert.deepEqual(e.lignes.map((l) => l.montant), [100000, 100000, 100000, 100000, 100000, 100000, 100000, 100000, 0, 0, 0, 0]);
  assert.deepEqual([e.reste, e.lignes[7].statut, e.lignes[8].statut], [500000, 'À venir', 'Soldé']);
  // même remboursement, même date de fin : 500 000 sur 9 mois (avril → décembre)
  e = P.echeancier(pret, retenues, [{ DateOperation: '2026-04-10', Montant: 400000, Option_: 'MENSUALITE' }], k(2026, 4));
  assert.equal(e.lignes[3].montant, Math.ceil(500000 / 9));
  assert.equal(e.lignes.slice(3).reduce((s, l) => s + l.montant, 0), 500000);
  assert.equal(e.lignes[11].reste, 0);
  // mois sauté (février non retenu) : rattrapé au dernier mois
  e = P.echeancier(pret, [1, 3].map((m) => ({ k: k(2026, m), montant: 100000 })), [], k(2026, 4));
  assert.equal(e.lignes[1].statut, 'Non retenue');
  assert.equal(e.lignes[11].montant, 200000);
});

function base(rembs = []) {
  const ecrits = [];
  const db = {
    ecrits,
    async query(sql, p = {}) {
      if (/FROM paie\.EmployeRubrique er JOIN paie\.Employe e/.test(sql)) return [{ Id: 5, EmployeId: 7, RubriqueId: 13, MontantPret: 1200000, DureeMois: 12, Montant: 100000, DateDebut: '2026-01-01', DateFin: '2026-12-31', Actif: 1, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa', Rubrique: 'Prêt' }];
      if (/SUM\(l\.MontantRetenue\) AS m/.test(sql)) return [{ Annee: 2026, Mois: 1, m: 100000 }, { Annee: 2026, Mois: 2, m: 100000 }, { Annee: 2026, Mois: 3, m: 100000 }];
      if (/FROM paie\.RemboursementPret\s+WHERE EmployeRubriqueId IN/.test(sql)) return rembs;
      if (/FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return [{ Id: 4, Annee: 2026, Mois: 4 }];
      if (/INSERT INTO paie\.RemboursementPret/.test(sql)) { ecrits.push(p); rembs.push({ Id: 9, DateOperation: p.d, Montant: p.m, Type: p.t, Option_: p.o }); return []; }
      if (/SELECT Id, EmployeRubriqueId, DateOperation, Montant FROM paie\.RemboursementPret WHERE Id/.test(sql)) return rembs.filter((x) => x.Id === p.id).map((x) => ({ ...x, EmployeRubriqueId: 5 }));
      if (/DELETE FROM paie\.RemboursementPret/.test(sql)) { rembs.splice(rembs.findIndex((x) => x.Id === p.id), 1); return []; }
      if (/JournalAudit/.test(sql)) return [];
      throw new Error('Requête inattendue : ' + sql.slice(0, 80));
    },
  };
  return db;
}

test('remboursement anticipé, solde, annulation : contrôles et effet sur le reste dû', async () => {
  const db = base();
  await assert.rejects(P.rembourser(db, { id: 5, type: 'ANTICIPE', montant: 100000, date: '2026-03-31' }, null), /période ouverte/);
  await assert.rejects(P.rembourser(db, { id: 5, type: 'ANTICIPE', montant: 900000, date: '2026-04-10' }, null), /Solder le prêt/);
  await assert.rejects(P.rembourser(db, { id: 5, type: 'ANTICIPE', montant: 0, date: '2026-04-10' }, null), /supérieur à 0/);
  let d = await P.rembourser(db, { id: 5, type: 'ANTICIPE', montant: 400000, date: '2026-04-10', option: 'DUREE', commentaire: 'reçu 12' }, null);
  assert.equal(d.reste, 500000);
  assert.deepEqual([db.ecrits[0].t, db.ecrits[0].o, db.ecrits[0].c], ['ANTICIPE', 'DUREE', 'reçu 12']);
  d = await P.annulerRemboursement(db, 9, null);
  assert.equal(d.reste, 900000);
  d = await P.rembourser(db, { id: 5, type: 'SOLDE', date: '2026-04-15' }, null);
  assert.equal(db.ecrits[1].m, 900000);
  assert.equal(d.reste, 0);
  assert.ok(d.lignes.slice(3).every((l) => l.montant === 0 && l.statut === 'Soldé'));
  await assert.rejects(P.rembourser(db, { id: 5, type: 'SOLDE', date: '2026-04-15' }, null), /déjà soldé/);
});
