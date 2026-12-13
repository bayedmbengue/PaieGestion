// Lot C : allocation de congé, solde de tout compte, certificat de travail, jours d'ancienneté
const test = require('node:test');
const assert = require('node:assert/strict');
const ind = require('../src/main/indemnites');
const conges = require('../src/main/conges');

const SFD = {
  CONGE: { joursParMois: 2, supplementsAnciennete: [{ apresAnnees: 10, jours: 1 }, { apresAnnees: 15, jours: 2 }, { apresAnnees: 20, jours: 3 }] },
  LICENCIEMENT: { base: 'MOYENNE_12_MOIS', tranches: [{ jusquA: 5, pct: 25 }, { jusquA: 10, pct: 30 }, { jusquA: null, pct: 40 }], economiqueMoisBrut: 1 },
  RETRAITE: { base: 'MOYENNE_12_MOIS', tranches: [{ jusquA: 5, pct: 30 }, { jusquA: 10, pct: 35 }, { jusquA: null, pct: 50 }], primeMoisBrut: { cadre: 3, nonCadre: 6 } },
  PREAVIS: { nonCadreMois: 1, cadreMois: 3 },
  DECES: { commeRetraite: true, ancienneteMinAnnees: 1, fraisFunerairesMoisBrut: 2 },
};

/** Fausse base : un employé, 12 bulletins (brut moyen = moyenne), la convention SFD. */
function base({ cadre = true, embauche = '2010-09-01', anciennete = null, bruts = Array(12).fill(600000), type = 'CDI', contratDebut = embauche, fixes = 0, salaire = 500000, regles = SFD } = {}) {
  return { async query(sql, p = {}) {
    if (/FROM paie\.Employe e LEFT JOIN paie\.Poste p/.test(sql)) return [{ Id: 4, Matricule: 'M004', Nom: 'NDIAYE', Prenom: 'Moussa', Sexe: 'M', NumeroCNI: '1 751 1980 00123', Adresse: 'Thiès', EstCadre: cadre ? 1 : 0,
      DateEmbauche: embauche, DateAnciennete: anciennete, Poste: 'Chargé de crédit', TypeContrat: type, SalaireBase: salaire, ContratDebut: contratDebut }];
    if (/SELECT TOP 12 p\.Annee, p\.Mois, b\.Brut/.test(sql)) return bruts.map((b, i) => ({ Annee: 2026, Mois: 12 - i, Brut: b }));
    if (/SUM\(a\.Montant\), 0\) AS f FROM paie\.EmployeRubrique/.test(sql)) return [{ f: fixes }];
    if (/Code = N'CONGE_JOURS_PAR_MOIS'/.test(sql)) return [{ Valeur: 2 }];
    if (/FROM paie\.ParametreLegal WHERE Code = @c/.test(sql)) return p.c === 'FIN_CDD_PCT' ? [{ Valeur: 7 }] : [];
    if (/SELECT ConventionCode, PrimeAncienneteAuto FROM paie\.Entreprise/.test(sql)) return [{ ConventionCode: 'SFD', PrimeAncienneteAuto: 1 }];
    if (/FROM paie\.Convention WHERE Code = @c/.test(sql)) return [{ Id: 2, Code: 'SFD', Libelle: 'Convention collective des SFD' }];
    if (/FROM paie\.RegleConvention/.test(sql)) return Object.entries(regles).map(([Type, v]) => ({ Type, Valeur: JSON.stringify(v), DateDebut: '2010-09-01', Source: 'test', Verifie: 1 }));
    if (/PrimeAncienneteBase FROM paie\.Entreprise/.test(sql)) return [{ PrimeAncienneteBase: null }];
    if (/ISNULL\(SUM\(b\.Brut\), 0\) AS t/.test(sql)) return [{ t: bruts.reduce((s, x) => s + x, 0) }];
    throw new Error('Requête inattendue : ' + sql.slice(0, 70));
  } };
}
const code = (s, c) => (s.lignes.find((l) => l.code === c) || {}).montant;

test('tranches et ancienneté : fractions d\'année au mois près', () => {
  assert.equal(ind.moisEntre('2010-09-01', '2026-12-31'), 195);
  assert.equal(ind.moisEntre('2020-03-15', '2020-04-14'), 0);
  const t = SFD.LICENCIEMENT.tranches;
  assert.equal(ind.pourcentageTranches(t, 88), 195);           // 7 ans 4 mois : 5×25 + 2×30 + 4/12×30
  assert.equal(ind.pourcentageTranches(t, 144), 355);          // 12 ans : 5×25 + 5×30 + 2×40
  assert.equal(ind.pourcentageTranches(t, 195), 525);          // 16 ans 3 mois : 125 + 150 + 6,25×40
});

test('licenciement économique d\'un cadre, préavis dispensé : congés, préavis, indemnité et complément', async () => {
  const s = await ind.soldeToutCompte(base(), { employeId: 4, dateSortie: '2026-12-31', motif: 'LICENCIEMENT_ECO', preavis: 'DISPENSE_EMPLOYEUR', joursConges: 10 });
  assert.equal(s.salaireMoyen.moyenne, 600000);
  assert.equal(code(s, 'IND_CONGE'), 250000);                  // 600 000 × 10 / 24
  assert.equal(code(s, 'IND_PREAVIS'), 1800000);               // 3 mois (cadre)
  assert.equal(code(s, 'IND_LICENC'), 3150000);                // 525 %
  assert.equal(code(s, 'IND_LIC_ECO'), 600000);                // + 1 mois de brut
  assert.equal(s.total, 250000 + 1800000 + 3150000 + 600000);
  assert.equal(s.convention, 'Convention collective des SFD');
});

test('faute lourde : seulement les congés ; préavis effectué : pas d\'indemnité de préavis', async () => {
  const s = await ind.soldeToutCompte(base(), { employeId: 4, dateSortie: '2026-12-31', motif: 'FAUTE_LOURDE', preavis: 'DISPENSE_EMPLOYEUR', joursConges: 6 });
  assert.deepEqual(s.lignes.map((l) => l.code), ['IND_CONGE']);
  assert.ok(s.notes.some((n) => /Faute lourde/.test(n)));
  const p = await ind.soldeToutCompte(base(), { employeId: 4, dateSortie: '2026-12-31', motif: 'LICENCIEMENT', preavis: 'EFFECTUE', joursConges: 0 });
  assert.deepEqual(p.lignes.map((l) => l.code), ['IND_LICENC']);
  const j = await ind.soldeToutCompte(base({ embauche: '2026-06-01' }), { employeId: 4, dateSortie: '2026-12-31', motif: 'LICENCIEMENT', preavis: 'EFFECTUE', joursConges: 0 });
  assert.equal(j.lignes.length, 0);
  assert.ok(j.notes.some((n) => /inférieure à 1 an/.test(n)));
});

test('retraite d\'un non-cadre (tranches + prime de 6 mois) ; décès (frais funéraires)', async () => {
  const s = await ind.soldeToutCompte(base({ cadre: false, embauche: '2004-01-01' }), { employeId: 4, dateSortie: '2026-12-31', motif: 'RETRAITE', preavis: 'EFFECTUE', joursConges: 0 });
  // 22 ans 11 mois : 5×30 + 5×35 + 12×50 + 11/12×50 = 970,83 %
  assert.equal(code(s, 'IND_RETRAITE'), 5825000);
  assert.equal(code(s, 'PRIME_RETRAITE'), 3600000);
  const d = await ind.soldeToutCompte(base({ cadre: false, embauche: '2004-01-01' }), { employeId: 4, dateSortie: '2026-12-31', motif: 'DECES', preavis: 'EFFECTUE', joursConges: 0 });
  assert.equal(code(d, 'IND_RETRAITE'), 5825000);
  assert.equal(code(d, 'FRAIS_FUNER'), 1200000);
  assert.equal(code(d, 'PRIME_RETRAITE'), undefined);
});

test('fin de CDD : 7 % du brut perçu depuis le début du contrat', async () => {
  const s = await ind.soldeToutCompte(base({ type: 'CDD', embauche: '2026-01-01', bruts: Array(12).fill(150000) }), { employeId: 4, dateSortie: '2026-12-31', motif: 'FIN_CDD', joursConges: 0 });
  assert.equal(code(s, 'IND_FIN_CDD'), 126000);
  await assert.rejects(ind.soldeToutCompte(base(), { employeId: 4, dateSortie: '31/12/2026', motif: 'FIN_CDD' }), /Date de sortie invalide/);
  await assert.rejects(ind.soldeToutCompte(base(), { employeId: 4, dateSortie: '2026-12-31', motif: 'AUTRE' }), /Motif de départ inconnu/);
});

test('allocation de congé : moyenne des 12 mois contre salaire habituel maintenu', async () => {
  const bruts = [...Array(6).fill(650000), ...Array(6).fill(550000)];     // moyenne 600 000 (primes variables comprises)
  const a = await ind.allocationConge(base({ bruts, salaire: 450000, fixes: 50000 }), { employeId: 4, jours: 24, date: '2026-12-01' });
  assert.deepEqual([a.allocation, a.salaireHabituel, a.salaireMaintenu, a.complement], [600000, 500000, 500000, 100000]);
  const b = await ind.allocationConge(base({ bruts, salaire: 450000, fixes: 50000 }), { employeId: 4, jours: 12, date: '2026-12-01' });
  assert.deepEqual([b.allocation, b.complement], [300000, 50000]);
  const c = await ind.allocationConge(base({ salaire: 700000 }), { employeId: 4, jours: 24, date: '2026-12-01' });
  assert.equal(c.complement, 0);                                // salaire habituel supérieur : rien à ajouter
  await assert.rejects(ind.allocationConge(base(), { employeId: 4, jours: 0 }), /invalide/);
});

test('jours de congé supplémentaires d\'ancienneté : acquis à chaque anniversaire', () => {
  const jours = (n) => (n >= 15 ? 2 : n >= 10 ? 1 : 0);
  assert.equal(conges.supplementsAnciennete('2010-09-01', '2025-01-01', '2026-12-31', jours), 4);   // 15e et 16e anniversaires
  assert.equal(conges.supplementsAnciennete('2010-09-01', '2025-01-01', '2025-08-31', jours), 0);
  assert.equal(conges.supplementsAnciennete('2018-03-10', '2018-03-10', '2026-12-31', jours), 0);   // moins de 10 ans
});

test('documents : reçu pour solde et certificat de travail', async () => {
  const s = await ind.soldeToutCompte(base(), { employeId: 4, dateSortie: '2026-12-31', motif: 'LICENCIEMENT', preavis: 'DISPENSE_EMPLOYEUR', joursConges: 10 });
  const ent = { Nom: 'SFD TEST', Adresse: 'Dakar Plateau', NINEA: '0012345 2G3' };
  const r = ind.soldeHtml(s, ent, 'Dakar');
  for (const t of ['Reçu pour solde de tout compte', 'Moussa NDIAYE', '31/12/2026', 'Indemnité compensatrice de préavis', '1 800 000', 'SFD TEST']) assert.ok(r.includes(t), t);
  const c = ind.certificatHtml(s, ent, 'Thiès');
  for (const t of ['Certificat de travail', '01/09/2010', '31/12/2026', 'Chargé de crédit', 'libre de tout engagement', 'Fait à Thiès']) assert.ok(c.includes(t), t);
});
