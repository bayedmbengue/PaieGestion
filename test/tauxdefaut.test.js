// Taux par défaut d'une rubrique en pourcentage du salaire de base (migration 15)
const test = require('node:test');
const assert = require('node:assert');
const repo = require('../src/main/repo');
const importation = require('../src/main/importation');

const csvB64 = (lignes) => Buffer.from(lignes.join('\r\n'), 'utf8').toString('base64');

function fausseBase(rubs) {
  const q = { rub: [], aff: [] };
  const db = { async query(sql, p = {}) {
    if (/INSERT INTO paie\.Rubrique/.test(sql)) { q.rub.push(p); return [{ Id: 50 }]; }
    if (/UPDATE paie\.Rubrique\s+SET Libelle=@l, ModeCalcul=@mc/.test(sql)) { q.rub.push(p); return []; }
    if (/SELECT Code, Type, EstSysteme FROM paie\.Rubrique WHERE Id = @id/.test(sql)) return [{ Code: 'PANIER', Type: 'GAIN', EstSysteme: 0 }];
    if (/SELECT Compte FROM paie\.PlanComptable/.test(sql)) return [{ Compte: p.c }];
    if (/SELECT Code, Libelle, Type, ModeCalcul, Echelonne, EstSysteme, Actif, TauxDefaut FROM paie\.Rubrique WHERE Id = @id/.test(sql)) return [rubs[p.id]];
    if (/FROM paie\.Employe e/.test(sql)) return [{ Id: 7, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa' }];
    if (/FROM paie\.Rubrique WHERE Actif = 1/.test(sql)) return Object.entries(rubs).map(([Id, r]) => ({ Id: Number(Id), ...r }));
    if (/SELECT TOP 1 Id FROM paie\.EmployeRubrique/.test(sql)) return [];
    if (/INSERT INTO paie\.EmployeRubrique/.test(sql)) { q.aff.push(p); return []; }
    if (/primeAnc|PrimeAnciennete|PRIME_ANC/.test(sql)) return [];
    return [];
  } };
  return { db, q };
}

test('rubrique en pourcentage : le taux par défaut est enregistré (création et modification), contrôlé entre 0 et 100', async () => {
  const { db, q } = fausseBase({});
  const base = { Code: 'PANIER', Libelle: 'Prime de panier', Type: 'GAIN', ModeCalcul: 'POURCENTAGE', Imposable: true, Ordre: 100, CompteComptable: '' };
  await repo.saveRubrique(db, { ...base, TauxDefaut: '7,5' }, null);
  assert.equal(q.rub[0].tx, 7.5);
  await repo.saveRubrique(db, { ...base, Id: 50, TauxDefaut: '10' }, null);
  assert.equal(q.rub[1].tx, 10);
  await repo.saveRubrique(db, { ...base, Id: 50, TauxDefaut: '' }, null);
  assert.equal(q.rub[2].tx, null);                                           // vide = aucun
  await repo.saveRubrique(db, { ...base, Id: 50, ModeCalcul: 'FIXE', TauxDefaut: '10' }, null);
  assert.equal(q.rub[3].tx, null);                                           // ignoré hors pourcentage
  await assert.rejects(repo.saveRubrique(db, { ...base, Id: 50, TauxDefaut: '150' }, null), /entre 0 et 100/);
});

test('affectation : taux vide = taux de la rubrique ; taux saisi = celui de l\'agent', async () => {
  const { db, q } = fausseBase({ 5: { Code: 'PANIER', Libelle: 'Prime de panier', Type: 'GAIN', ModeCalcul: 'POURCENTAGE', Actif: true, EstSysteme: false, TauxDefaut: 7.5 },
    6: { Code: 'PCT2', Libelle: 'Autre %', Type: 'GAIN', ModeCalcul: 'POURCENTAGE', Actif: true, EstSysteme: false, TauxDefaut: null } });
  await repo.saveEmployeRubrique(db, { EmployeId: 7, RubriqueId: 5, Taux: '', DateDebut: '2026-12-01' }, null);
  assert.equal(q.aff[0].t, 7.5);
  await repo.saveEmployeRubrique(db, { EmployeId: 7, RubriqueId: 5, Taux: '12', DateDebut: '2027-01-01' }, null);
  assert.equal(q.aff[1].t, 12);
  await assert.rejects(repo.saveEmployeRubrique(db, { EmployeId: 7, RubriqueId: 6, Taux: '', DateDebut: '2026-12-01' }, null), /entre 0 et 100/);
});

test('import des affectations : colonne Taux vide = taux par défaut de la rubrique', async () => {
  const { db, q } = fausseBase({ 5: { Code: 'PANIER', Libelle: 'Prime de panier', Type: 'GAIN', ModeCalcul: 'POURCENTAGE', Actif: true, EstSysteme: false, TauxDefaut: 7.5 } });
  const f = csvB64(['Matricule;Rubrique;Taux (%);Date de début', 'M1;PANIER;;01/12/2026']);
  const r = await importation.importer(db, 'affectations', 'a.csv', f, null);
  assert.equal(r.importees, 1);
  assert.equal(q.aff[0].t, 7.5);
});
