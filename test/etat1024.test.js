// État 1024 (DGID) : en-tête, versements mensuels, tableau par salarié, exports
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, reportToCsv, reportToHtml } = require('../src/main/rapports');
const etat = require('../src/main/etat1024');

const sal = (id, nom, extra = {}) => ({ EmployeId: id, Matricule: `19003${id}W`, Nom: nom, Prenom: 'Awa', Sexe: 'F', Nationalite: 'Sénégalaise',
  TypePiece: "CARTE NATIONALE D'IDENTITE", NumeroCNI: '2 123 1990 00045', Adresse: 'Dakar', SituationFamiliale: 'M', NombreEnfants: 2, NombreEpouses: null,
  NombreParts: 1.5, NbMois: 12, Brut: 6_956_401, BrutImposable: 6_696_401, IR: 1_397_466, TRIMF: 12_000, CFCE: 200_892, Avantages: 0, ...extra });
const RAW = {
  employes: [
    sal(1, 'SAMBA'),
    sal(2, 'DIOP', { Sexe: 'M', Prenom: 'Moussa', SituationFamiliale: 'C', NombreEpouses: 0, Brut: 3_000_000, BrutImposable: 2_800_000, IR: 200_000, TRIMF: 9_000, CFCE: 84_000, Avantages: 300_000 }),
    sal(3, 'TRAORE', { Sexe: 'M', Nationalite: 'Malienne', SituationFamiliale: 'M', Brut: 1_200_000, BrutImposable: 1_200_000, IR: 0, TRIMF: 3_000, CFCE: 36_000, NbMois: 4 }),
  ],
  mois: [{ Mois: 1, IR: 1_000_000, TRIMF: 12_000, CFCE: 160_000 }, { Mois: 2, IR: 597_466, TRIMF: 12_000, CFCE: 160_892 }],
  versements: [{ Mois: 1, DateVersement: '2026-02-15', NumeroQuittance: '5628013', Observations: null }, { Mois: 13, MontantIR: 5000, MontantTRIMF: null, MontantCFCE: null, Observations: 'Régularisation' }],
  commissions: 250_000,
};
const F = { annee: 2026, moisDebut: 1, moisFin: 12 };

test('en-tête : effectifs par nationalité et sexe, salaires et CFCE par nationalité, commissions', () => {
  const r = buildReport('decl_1024', RAW, F, {});
  const v = Object.fromEntries(r.infoBlock.map((i, k) => [`${k}:${i.label}`, i.value]));
  const val = (k) => r.infoBlock[k].value;
  assert.deepEqual([val(0), val(1), val(2)], ['1', '1', '2']);             // Sénégalais : 1 homme, 1 femme
  assert.deepEqual([val(3), val(4), val(5)], ['1', '0', '1']);             // étranger : 1 homme
  assert.equal(val(6), '9 496 401');                                       // total brut imposable des Sénégalais
  assert.equal(val(7), '1 200 000');
  assert.equal(val(8), '250 000');
  assert.equal(val(9), '284 892');
  assert.equal(val(10), '36 000');
  assert.ok(Object.keys(v).length === 11);
});

test('versements mensuels : montant global = IR + TRIMF + CFCE ; date et quittance saisies ; RAS par défaut ; ajustement', () => {
  const r = buildReport('decl_1024', RAW, F, {});
  const m = r.firstTable.rows;
  assert.equal(m.length, 13);
  assert.deepEqual([m[0].MoisLib, m[0].DateVersement, m[0].Quittance, m[0].Observations, m[0].Global], ['JANVIER', '2026-02-15', '5628013', 'RAS', 1_172_000]);
  assert.equal(m[1].Global, 597_466 + 12_000 + 160_892);
  assert.equal(m[2].Global, 0);                                            // mois sans paie
  assert.deepEqual([m[12].MoisLib, m[12].IR, m[12].Global, m[12].Observations], ['AJUSTEMENT', 5000, 5000, 'Régularisation']);
  assert.equal(r.firstTable.totals.IR, 1_597_466 + 5000);
  assert.deepEqual(r.controle, { ir: 0, trimf: 0, cfce: 0 });             // salariés et mois concordent (hors ajustement)
});

test('ligne par salarié : civilité, nationalité, salaire annuel, avantages, total brut, frais d\'emploi', () => {
  const r = buildReport('decl_1024', RAW, F, {});
  const [a, b, c] = r.rows;
  assert.deepEqual([a.Ordre, a.Civilite, a.Nationalite, a.Sexe, a.Situation, a.Parts, a.Periode], [1, 'MME', 'S', 'F', 'M', 1.5, 12]);
  assert.deepEqual([a.SalaireAnnuel, a.Avantages, a.TotalBrut, a.IR, a.TRIMF, a.CFCE, a.FraisEmploi], [6_696_401, 0, 6_696_401, 1_397_466, 12_000, 200_892, 260_000]);
  assert.deepEqual([b.Civilite, b.SalaireAnnuel, b.Avantages, b.TotalBrut, b.Epouses], ['M.', 2_500_000, 300_000, 2_800_000, 0]);
  assert.deepEqual([c.Nationalite, c.Periode, c.FraisEmploi], ['E', 4, 0]);
  assert.equal(r.totals.TotalBrut, 6_696_401 + 2_800_000 + 1_200_000);
  assert.equal(etat.civilite('F', 'C'), 'MLLE');
});

test('exports : CSV et PDF contiennent l\'en-tête, les versements et les salariés', () => {
  const r = buildReport('decl_1024', RAW, F, {});
  const csv = reportToCsv(r);
  for (const t of ['Effectif sénégalais', 'JANVIER', '5628013', 'AJUSTEMENT', 'SAMBA', 'TRAORE', "Indemnités pour frais d'emploi"]) assert.ok(csv.includes(t), t);
  const html = reportToHtml(r, { Nom: 'SFD' });
  for (const t of ['class="info"', 'versements effectués au titre des impôts', 'traitements, salaires', 'SAMBA', '15/02/2026']) assert.ok(html.includes(t), t);
});

test('saisie des versements : enregistrement, lignes vides supprimées, date contrôlée', async () => {
  const q = [];
  const db = { async tx(fn) { return fn(async (sql, p) => { q.push([sql, p]); return []; }); },
    async query(sql) { if (/FROM paie\.Etat1024/.test(sql)) return []; return []; } };
  await etat.enregistrer(db, 2026, { mois: [{ Mois: 1, DateVersement: '2026-02-15', Quittance: ' 5628013 ', Observations: '' }, { Mois: 2, DateVersement: '', Quittance: '', Observations: '' },
    { Mois: 13, IR: '5 000', TRIMF: '', CFCE: '' }], commissions: '250000' }, null);
  const ins = q.filter(([s]) => /INSERT INTO paie\.VersementFiscal/.test(s)).map(([, p]) => p);
  assert.equal(ins.length, 2);                                             // février vide : rien d'inséré
  assert.deepEqual([ins[0].m, ins[0].dv, ins[0].q, ins[0].ir], [1, '2026-02-15', '5628013', null]);
  assert.deepEqual([ins[1].m, ins[1].ir], [13, 5000]);
  assert.equal(q.find(([s]) => /INSERT INTO paie\.Etat1024/.test(s))[1].c, 250000);
  await assert.rejects(etat.enregistrer(db, 2026, { mois: [{ Mois: 1, DateVersement: '15/02/2026' }] }, null), /Date invalide/);
});
