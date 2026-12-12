// Lot D : ventilation analytique, export Sage 100, provision pour congés payés, ayants droit, échéances
const test = require('node:test');
const assert = require('node:assert/strict');
const ce = require('../src/main/comptaExport');
const compta = require('../src/main/compta');
const ayants = require('../src/main/ayantsDroit');

const PARAMS = [['COMPTE_REMUNERATION_DUE', '422'], ['CODE_JOURNAL', 'OD'], ['COMPTE_GAIN_DEFAUT', '6611'], ['COMPTE_RETENUE_DEFAUT', '421'],
  ['COMPTE_COTIS_SAL_DEFAUT', '4312'], ['COMPTE_IMPOT_DEFAUT', '4471'], ['COMPTE_CHARGE_PAT_DEFAUT', '6641'], ['COMPTE_ORGANISME_PAT_DEFAUT', '4312']]
  .map(([Cle, Valeur]) => ({ Cle, Valeur }));
// deux services : CRED (crédit) et ADM (administration)
const ROWS = [
  { Section: 'CRED', Code: 'SALBASE', Libelle: 'Salaire de base', Type: 'GAIN', CompteDebit: '6611', Gain: 800000 },
  { Section: 'CRED', Code: 'IPRES_RG_SAL', Libelle: 'IPRES RG', Type: 'COTIS_SAL', CompteCredit: '4312', Ret: 44800 },
  { Section: 'CRED', Code: 'IPRES_RG_PAT', Libelle: 'IPRES RG', Type: 'COTIS_PAT', CompteDebit: '6641', CompteCredit: '4312', Pat: 67200 },
  { Section: 'CRED', Code: 'IR', Libelle: 'IR', Type: 'IMPOT', CompteCredit: '4471', Ret: 60000 },
  { Section: 'ADM', Code: 'SALBASE', Libelle: 'Salaire de base', Type: 'GAIN', CompteDebit: '6611', Gain: 400000 },
  { Section: 'ADM', Code: 'IPRES_RG_SAL', Libelle: 'IPRES RG', Type: 'COTIS_SAL', CompteCredit: '4312', Ret: 22400 },
  { Section: 'ADM', Code: 'IPRES_RG_PAT', Libelle: 'IPRES RG', Type: 'COTIS_PAT', CompteDebit: '6641', CompteCredit: '4312', Pat: 33600 },
  { Section: 'ADM', Code: 'IR', Libelle: 'IR', Type: 'IMPOT', CompteCredit: '4471', Ret: 20000 },
];
const NETS = [{ Section: 'CRED', n: 800000 - 44800 - 60000 }, { Section: 'ADM', n: 400000 - 22400 - 20000 }];
const dbCompta = { async query(sql) {
  if (/SELECT Id, Annee, Mois, Cloturee FROM paie\.PeriodePaie WHERE Id = @id/.test(sql)) return [{ Id: 12, Annee: 2026, Mois: 12, Cloturee: 0 }];
  if (/ISNULL\(d\.Code, N''\) AS Section, r\.Code/.test(sql)) return ROWS;
  if (/ISNULL\(d\.Code, N''\) AS Section, ISNULL\(SUM\(b\.Net\)/.test(sql)) return NETS;
  if (/FROM paie\.ParametreCompta/.test(sql)) return PARAMS;
  if (/PlanComptable/.test(sql)) return [];
  throw new Error('Requête inattendue : ' + sql.slice(0, 60));
} };

test('analytique : charges ventilées par service, tiers globaux, écriture équilibrée', async () => {
  const e = await ce.ecrituresAnalytiques(dbCompta, 12);
  assert.ok(e.equilibre);
  const l = (compte, section = '') => e.lignes.find((x) => x.compte === compte && x.section === section);
  assert.equal(l('6611', 'CRED').debit, 800000);
  assert.equal(l('6611', 'ADM').debit, 400000);
  assert.equal(l('6641', 'ADM').debit, 33600);
  assert.equal(e.lignes.filter((x) => x.compte === '4471').length, 1);           // tiers : une seule ligne
  assert.equal(l('4471').credit, 80000);
  assert.equal(l('422').credit, 695200 + 357600);
  const g = compta.regrouperParCompte(e.lignes);
  assert.equal(g.lignes.filter((x) => x.compte === '6611').length, 2);           // regroupement : un compte par section
  assert.ok(g.equilibre);
});

test('Sage 100 : une ligne par écriture, champs séparés par ;, date JJMMAA, montants entiers, encodage Windows', async () => {
  const e = await ce.ecrituresAnalytiques(dbCompta, 12);
  const buf = ce.versSage(e);
  const lignes = buf.toString('latin1').trim().split('\r\n');
  assert.equal(lignes.length, e.lignes.length);
  const c = lignes.find((x) => x.includes(';6611;') && x.endsWith(';CRED')).split(';');
  assert.deepEqual(c, ['OD', '311226', 'PAIE-2026-12', '6611', 'Salaire de base', '800000', '', 'CRED']);
  assert.ok(lignes.every((x) => x.split(';').length === 8));
  const accents = ce.ansi('Rémunérations dues — cœur «net»');
  assert.equal(accents.toString('latin1'), 'Rémunérations dues - coeur "net"');
  assert.equal(accents.length, 'Rémunérations dues - coeur "net"'.length);           // un octet par caractère
});

test('provision pour congés : jours × salaire moyen / 24, charges au taux moyen, écriture équilibrée', async () => {
  const db = { async query(sql, p = {}) {
    if (/Code = N'CONGE_JOURS_PAR_MOIS'/.test(sql)) return [{ Valeur: 2 }];
    if (/SUM\(b\.TotalCotisPatronales\), 0\) AS pat/.test(sql)) return [{ pat: 2400000, brut: 12000000 }];   // 20 %
    if (/FROM paie\.ParametreCompta/.test(sql)) return PARAMS;
    if (/SELECT TOP 12 p\.Annee, p\.Mois, b\.Brut/.test(sql)) return Array(12).fill({ Annee: 2026, Mois: 1, Brut: p.e === 1 ? 480000 : 720000 });
    throw new Error('Requête inattendue : ' + sql.slice(0, 60));
  } };
  const repo = require('../src/main/repo');
  const orig = repo.soldesAt;
  repo.soldesAt = async () => [{ EmployeId: 1, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa', solde: 12 }, { EmployeId: 2, Matricule: 'M2', Nom: 'FALL', Prenom: 'Ali', solde: 6.5 }, { EmployeId: 3, Matricule: 'M3', Nom: 'SARR', Prenom: 'B', solde: 0 }];
  try {
    const p = await ce.provisionConges(db, '2026-12-31');
    assert.equal(p.tauxCharges, 20);
    assert.deepEqual(p.lignes.map((l) => [l.matricule, l.provision, l.charges]), [['M1', 240000, 48000], ['M2', 195000, 39000]]);
    assert.equal(p.total, 435000);
    const d = p.ecriture.lignes.reduce((s, l) => s + l.debit, 0); const c = p.ecriture.lignes.reduce((s, l) => s + l.credit, 0);
    assert.equal(d, c);
    assert.deepEqual(p.ecriture.lignes.map((l) => l.compte), ['6611', '4282', '6641', '4386']);
    await assert.rejects(ce.provisionConges(db, '31/12/2026'), /invalide/);
  } finally { repo.soldesAt = orig; }
});

test('ayants droit : contrôle de saisie, écart avec le nombre d\'enfants de la fiche', async () => {
  const lignes = [];
  const db = { async query(sql, p = {}) {
    if (/INSERT INTO paie\.AyantDroit/.test(sql)) { lignes.push({ Id: lignes.length + 1, ...p, Lien: p.l, ACharge: p.c }); return []; }
    if (/FROM paie\.AyantDroit\s+WHERE EmployeId = @e/.test(sql)) return lignes;
    if (/SELECT NombreEnfants, SituationFamiliale FROM paie\.Employe/.test(sql)) return [{ NombreEnfants: 2, SituationFamiliale: 'M' }];
    if (/INSERT INTO paie\.JournalAudit/.test(sql)) return [];
    throw new Error('Requête inattendue : ' + sql.slice(0, 60));
  } };
  await assert.rejects(ayants.enregistrer(db, { EmployeId: 4, Lien: 'COUSIN', Nom: 'A', Prenom: 'B' }, null), /Lien de parenté invalide/);
  await assert.rejects(ayants.enregistrer(db, { EmployeId: 4, Lien: 'ENFANT', Nom: 'DIOP', Prenom: '' }, null), /obligatoires/);
  await assert.rejects(ayants.enregistrer(db, { EmployeId: 4, Lien: 'ENFANT', Nom: 'DIOP', Prenom: 'Fatou', DateNaissance: '2099-01-01' }, null), /futur/);
  let r = await ayants.enregistrer(db, { EmployeId: 4, Lien: 'ENFANT', Nom: 'DIOP', Prenom: 'Fatou', DateNaissance: '2015-04-02' }, null);
  assert.equal(r.enfantsACharge, 1);
  assert.match(r.ecart, /La fiche indique 2 enfant\(s\) à charge, la liste en compte 1/);
  r = await ayants.enregistrer(db, { EmployeId: 4, Lien: 'ENFANT', Nom: 'DIOP', Prenom: 'Modou', DateNaissance: '2018-09-10' }, null);
  assert.equal(r.ecart, null);
});
