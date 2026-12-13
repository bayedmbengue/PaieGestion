// Lot B : validation de la paie par une seconde personne, piste d'audit avant / après
const test = require('node:test');
const assert = require('node:assert/strict');
const validation = require('../src/main/validation');
const auditDiff = require('../src/main/auditDiff');

/** Fausse base : une période, des utilisateurs, des bulletins, le journal d'audit. */
function base({ validateurs = 1, nets = [250000, 300000] } = {}) {
  const per = { Id: 7, Annee: 2026, Mois: 12, Cloturee: 0, CalculeeLe: null, CalculeePar: null, ValideeLe: null, ValideePar: null };
  const noms = { 1: 'Pape MBENGUE', 2: 'Fatou DIOP (DAF)', 3: 'Moussa FALL' };
  const audits = [];
  const db = { per, audits, async query(sql, p = {}) {
    if (/WHERE r\.Code = N'VALIDATEUR' AND u\.Actif = 1/.test(sql)) return [{ n: validateurs }];
    if (/FROM paie\.PeriodePaie p\s+LEFT JOIN paie\.Utilisateur uc/.test(sql)) return [{ ...per, CalculeeParNom: noms[per.CalculeePar] || null, ValideeParNom: noms[per.ValideePar] || null, NbBulletins: nets.length }];
    if (/SELECT ValideeLe FROM paie\.PeriodePaie/.test(sql)) return [{ ValideeLe: per.ValideeLe }];
    if (/SET CalculeeLe = SYSDATETIME\(\), CalculeePar = @u, ValideeLe = NULL/.test(sql)) { Object.assign(per, { CalculeeLe: new Date(), CalculeePar: p.u, ValideeLe: null, ValideePar: null }); return []; }
    if (/SET ValideeLe = SYSDATETIME\(\), ValideePar = @u/.test(sql)) { Object.assign(per, { ValideeLe: new Date(), ValideePar: p.u }); return []; }
    if (/SET ValideeLe = NULL, ValideePar = NULL WHERE Id/.test(sql)) { Object.assign(per, { ValideeLe: null, ValideePar: null }); return []; }
    if (/FROM paie\.BulletinPaie b JOIN paie\.Employe e/.test(sql)) return nets.map((n, i) => ({ EmployeId: i + 1, Matricule: `M${i}`, Nom: 'X', Prenom: String(i), SalaireBase: 200000, Brut: 300000, Net: n }));
    if (/SMIG_MENSUEL/.test(sql)) return [];
    if (/INSERT INTO paie\.JournalAudit/.test(sql)) { audits.push({ ...p, at: new Date(Date.now() + audits.length) }); return []; }
    if (/Action = N'REJET_PAIE'/.test(sql)) { const r = audits.filter((a) => a.a === 'REJET_PAIE').pop(); return r && (!per.CalculeeLe || r.at > per.CalculeeLe) ? [{ DateAction: r.at, Details: r.d, NomComplet: noms[r.u] }] : []; }
    throw new Error('Requête inattendue : ' + sql.slice(0, 70));
  } };
  return db;
}
const U = (id) => ({ id });

test('validation : le calculateur ne peut pas valider ; un autre le peut ; clôture et virements gardés', async () => {
  const db = base();
  await validation.apresCalcul(db, 7, U(1));
  let e = await validation.etat(db, 7);
  assert.deepEqual([e.obligatoire, e.statut, e.calculeeParNom], [true, 'A_VALIDER', 'Pape MBENGUE']);
  await assert.rejects(validation.assertValidee(db, 7, 'clôturer'), /Impossible de clôturer : la paie doit d'abord être validée/);
  await assert.rejects(validation.valider(db, 7, U(1)), /Vous avez calculé cette paie/);
  e = await validation.valider(db, 7, U(2));
  assert.deepEqual([e.statut, e.valideeParNom], ['VALIDEE', 'Fatou DIOP (DAF)']);
  await validation.assertValidee(db, 7, "exporter l'ordre de virement");
  assert.ok(db.audits.some((a) => a.a === 'VALIDATION' && a.u === 2));
  await assert.rejects(validation.valider(db, 7, U(3)), /déjà validée par Fatou DIOP/);
});

test('validation : un nouveau calcul annule la validation (tracé) ; rejet avec motif affiché jusqu\'au recalcul', async () => {
  const db = base();
  await validation.apresCalcul(db, 7, U(1));
  await validation.valider(db, 7, U(2));
  await validation.apresCalcul(db, 7, U(3));
  assert.equal((await validation.etat(db, 7)).statut, 'A_VALIDER');
  assert.ok(db.audits.some((a) => a.a === 'ANNULATION_VALIDATION'));
  await assert.rejects(validation.rejeter(db, 7, 'non', U(2)), /au moins 5 caractères/);
  await validation.rejeter(db, 7, 'Prime de panier de DIOP manquante', U(2));
  assert.deepEqual((await validation.dernierRejet(db, 7)).motif, 'Prime de panier de DIOP manquante');
  await new Promise((r) => setTimeout(r, 5));
  await validation.apresCalcul(db, 7, U(1));
  assert.equal(await validation.dernierRejet(db, 7), null);   // corrigé et recalculé : le rejet n'est plus affiché
});

test('validation : sans validateur actif, pas obligatoire ; net négatif = validation refusée', async () => {
  const sans = base({ validateurs: 0 });
  await validation.apresCalcul(sans, 7, U(1));
  const e = await validation.assertValidee(sans, 7, 'clôturer');
  assert.equal(e.obligatoire, false);
  const neg = base({ nets: [250000, -4000] });
  await validation.apresCalcul(neg, 7, U(1));
  await assert.rejects(validation.valider(neg, 7, U(2)), /1 bulletin\(s\) à net négatif/);
});

test('audit avant/après : seuls les champs modifiés sont tracés, dates et nombres normalisés', () => {
  const d = auditDiff.difference(
    { Id: 3, Banque: 'CBAO', NumeroCompte: 'SN01', SalaireBase: 250000.00, DateSortie: null, NombreParts: '1.5', Nom: 'DIOP' },
    { Id: 3, Banque: 'SGBS', NumeroCompte: 'SN01', SalaireBase: 275000, DateSortie: new Date('2026-12-31T00:00:00Z'), NombreParts: 1.5, Nom: 'DIOP' });
  assert.deepEqual(d, { avant: { Banque: 'CBAO', SalaireBase: 250000, DateSortie: null }, apres: { Banque: 'SGBS', SalaireBase: 275000, DateSortie: '2026-12-31' } });
  assert.equal(auditDiff.difference({ a: 1 }, { a: '1' }), null);
});

test('audit avant/après : l\'enveloppe lit avant et après et écrit une ligne MODIFICATION_DETAIL', async () => {
  let ligne = { EmployeId: 4, Rubrique: 'PANIER', Montant: 15000, Taux: null, DateDebut: '2026-01-01', DateFin: null, Actif: true };
  const ecrits = [];
  const db = { async query(sql, p) {
    if (/FROM paie\.EmployeRubrique a JOIN paie\.Rubrique r/.test(sql)) return [ligne];
    if (/MODIFICATION_DETAIL/.test(sql)) { ecrits.push(p); return []; }
    throw new Error('Requête inattendue');
  } };
  const fn = auditDiff.envelopper('emprub:save', async (d) => { ligne = { ...ligne, Montant: Number(d.Montant) }; return 'ok'; }, () => db, () => ({ id: 1 }));
  assert.equal(await fn({ Id: 12, Montant: '20000' }), 'ok');
  assert.equal(ecrits.length, 1);
  assert.deepEqual([ecrits[0].e, ecrits[0].i, JSON.parse(ecrits[0].av), JSON.parse(ecrits[0].ap)], ['EmployeRubrique', 12, { Montant: 15000 }, { Montant: 20000 }]);
  await fn({ Id: 12, Montant: '20000' });                 // aucune différence : rien d'écrit
  assert.equal(ecrits.length, 1);
  const creation = auditDiff.envelopper('emprub:save', async () => 'cree', () => db, () => null);
  assert.equal(await creation({ Montant: 1 }), 'cree');   // création (sans Id) : pas de lecture avant
  assert.equal(ecrits.length, 1);
  assert.equal(auditDiff.envelopper('paie:journal', 'f'), 'f');   // canal non suivi : inchangé
});
