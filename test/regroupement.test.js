// Comptabilité : regroupement par compte et cumul de plusieurs mois
const test = require('node:test');
const assert = require('node:assert/strict');
const compta = require('../src/main/compta');
const repo = require('../src/main/repo');

const PARAMS = { COMPTE_REMUNERATION_DUE: '422', COMPTE_GAIN_DEFAUT: '661', COMPTE_RETENUE_DEFAUT: '421', COMPTE_COTIS_SAL_DEFAUT: '431', COMPTE_IMPOT_DEFAUT: '447', COMPTE_CHARGE_PAT_DEFAUT: '664', COMPTE_ORGANISME_PAT_DEFAUT: '431', CODE_JOURNAL: 'OD' };
const ROWS = [
  { Code: 'SALBASE', Libelle: 'Salaire de base', Type: 'GAIN', CompteDebit: '6611', Gain: 500000 },
  { Code: 'PRIME_ANC', Libelle: "Prime d'ancienneté", Type: 'GAIN', CompteDebit: '6611', Gain: 25000 },
  { Code: 'TRANSPORT', Libelle: 'Indemnité de transport', Type: 'GAIN', CompteDebit: '6638', Gain: 26000 },
  { Code: 'IPRES_RG_SAL', Libelle: 'IPRES RG', Type: 'COTIS_SAL', CompteCredit: '4312', Ret: 29400 },
  { Code: 'IPRES_RG_PAT', Libelle: 'IPRES RG', Type: 'COTIS_PAT', CompteDebit: '6641', CompteCredit: '4312', Pat: 44100 },
  { Code: 'IR', Libelle: 'IR', Type: 'IMPOT', CompteCredit: '4471', Ret: 40000 },
  { Code: 'TRIMF', Libelle: 'TRIMF', Type: 'IMPOT', CompteCredit: '4471', Ret: 1000 },
];
const NET = 500000 + 25000 + 26000 - 29400 - 40000 - 1000;

test('regroupement par compte : une ligne par compte, totaux identiques au détail, écriture équilibrée', () => {
  const det = compta.buildEcritures({ rows: ROWS, netTotal: NET, params: PARAMS, plan: { 6611: 'Appointements', 4312: 'IPRES', 4471: 'Impôts retenus' } });
  const g = compta.regrouperParCompte(det.lignes, { 6611: 'Appointements' });
  const par = Object.fromEntries(g.lignes.map((l) => [l.compte, l]));
  assert.equal(par['6611'].debit, 525000);                               // salaire + ancienneté
  assert.deepEqual([...par['6611'].libelles].sort(), ["Prime d'ancienneté", 'Salaire de base']);
  assert.equal(par['4312'].credit, 29400 + 44100);                       // part salariale + patronale
  assert.equal(par['4471'].credit, 41000);                               // IR + TRIMF
  assert.equal(g.lignes.filter((l) => l.compte === '4471').length, 1);
  assert.equal(g.totalDebit, det.totalDebit);
  assert.equal(g.totalCredit, det.totalCredit);
  assert.ok(g.equilibre);
  // compte mouvementé des deux côtés : compensé
  const c = compta.regrouperParCompte([{ compte: '421', libelle: 'a', debit: 100, credit: 0 }, { compte: '421', libelle: 'b', debit: 0, credit: 30 }]);
  assert.deepEqual([c.lignes[0].debit, c.lignes[0].credit], [70, 0]);
});

test('cumul depuis janvier : additionne les mois de l\'année jusqu\'au mois choisi, puis regroupe', async () => {
  const pers = { 1: { Id: 1, Annee: 2026, Mois: 1, Cloturee: 1 }, 2: { Id: 2, Annee: 2026, Mois: 2, Cloturee: 0 } };
  const db = { async query(sql, p = {}) {
    if (/SELECT Id, Annee, Mois, Cloturee FROM paie\.PeriodePaie WHERE Id = @id/.test(sql)) return [pers[p.id]];
    if (/SELECT Id FROM paie\.PeriodePaie WHERE Annee = @a AND Mois <= @m/.test(sql)) return Object.values(pers).filter((x) => x.Mois <= p.m);
    if (/SUM\(l\.MontantGain\) AS Gain/.test(sql)) return ROWS;
    if (/SUM\(Net\), 0\) AS n FROM paie\.BulletinPaie/.test(sql)) return [{ n: NET }];
    if (/FROM paie\.ParamCompta|ParametreCompta/.test(sql)) return Object.entries(PARAMS).map(([Cle, Valeur]) => ({ Cle, Valeur }));
    if (/PlanComptable/.test(sql)) return [{ Compte: '6611', Libelle: 'Appointements', Actif: 1 }];
    throw new Error('Requête inattendue : ' + sql.slice(0, 80));
  } };
  const m = await repo.ecrituresOptions(db, 2, {});
  const c = await repo.ecrituresOptions(db, 2, { cumul: true });
  assert.equal(c.nbMois, 2);
  assert.equal(c.totalDebit, m.totalDebit * 2);
  assert.ok(c.equilibre);
  const g = await repo.ecrituresOptions(db, 2, { cumul: true, regroupe: true });
  assert.equal(g.lignes.find((l) => l.compte === '6611').debit, 525000 * 2);
  assert.equal(g.lignes.find((l) => l.compte === '6611').compteLibelle, 'Appointements');
  assert.equal(g.totalDebit, c.totalDebit);
});
