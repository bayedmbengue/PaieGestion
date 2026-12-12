'use strict';
// Conventions collectives : taux de prime d'ancienneté, ancienneté, contrôles de règles, intégration au calcul de la paie.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/main/convention');
const repo = require('../src/main/repo');
const { REDUCTION_FAMILLE } = require('../src/main/migrate');
const { resumeRegle } = require('../src/main/diagnostic');

// Règles telles que livrées par la migration 10
const SFD_2023 = { base: 'GRILLE', mode: 'CUMUL', debutAnnees: 2, tauxDebut: 2, paliers: [{ deAnnee: 3, points: 1 }, { deAnnee: 8, points: 2 }, { deAnnee: 15, points: 3 }], plafondAnnees: null };
const SFD_2010 = { base: 'GRILLE', mode: 'CUMUL', debutAnnees: 2, tauxDebut: 2, paliers: [{ deAnnee: 3, points: 1 }], plafondAnnees: 30 };
const CCNI = { base: 'GRILLE', mode: 'CUMUL', debutAnnees: 2, tauxDebut: 2, paliers: [{ deAnnee: 3, points: 1 }], plafondAnnees: null };

test('SFD (avenant 2023) : 2 % à 2 ans, 7 % à 7 ans, 13 % à 10 ans, 24 % à 15 ans, 39 % à 20 ans', () => {
  const attendu = { 0: 0, 1: 0, 2: 2, 3: 3, 7: 7, 8: 9, 10: 13, 14: 21, 15: 24, 20: 39, 30: 69 };
  for (const [a, t] of Object.entries(attendu)) assert.equal(C.tauxAnciennete(SFD_2023, Number(a)), t, `${a} ans`);
});

test('SFD (convention 2010) : +1 point par an, plafonné à 30 ans', () => {
  assert.equal(C.tauxAnciennete(SFD_2010, 10), 10);
  assert.equal(C.tauxAnciennete(SFD_2010, 30), 30);
  assert.equal(C.tauxAnciennete(SFD_2010, 35), 30);
});

test('CCNI : 2 % à 2 ans puis 1 point par année, sans plafond', () => {
  assert.equal(C.tauxAnciennete(CCNI, 2), 2);
  assert.equal(C.tauxAnciennete(CCNI, 25), 25);
  assert.equal(C.tauxAnciennete(null, 25), 0);
});

test("années complètes d'ancienneté : l'anniversaire doit être atteint", () => {
  assert.equal(C.anneesCompletes('2016-12-01', '2026-11-30'), 9);
  assert.equal(C.anneesCompletes('2016-11-30', '2026-11-30'), 10);
  assert.equal(C.anneesCompletes('2027-01-01', '2026-11-30'), 0);
  assert.equal(C.anneesCompletes(new Date('2020-02-29T00:00:00Z'), '2026-02-28'), 5);
});

test("congés : jours supplémentaires d'ancienneté (SFD)", () => {
  const r = { joursParMois: 2, supplementsAnciennete: [{ apresAnnees: 10, jours: 1 }, { apresAnnees: 15, jours: 2 }, { apresAnnees: 20, jours: 3 }, { apresAnnees: 25, jours: 6 }, { apresAnnees: 30, jours: 8 }] };
  assert.equal(C.joursSupplementairesAnciennete(r, 9), 0);
  assert.equal(C.joursSupplementairesAnciennete(r, 16), 2);
  assert.equal(C.joursSupplementairesAnciennete(r, 31), 8);
});

test('contrôle des règles saisies', () => {
  assert.deepEqual(C.validerRegle('ANCIENNETE', JSON.stringify(SFD_2023)), SFD_2023);
  assert.throws(() => C.validerRegle('INCONNU', {}), /Type de règle inconnu/);
  assert.throws(() => C.validerRegle('ANCIENNETE', '{pas du json'), /illisible/);
  assert.throws(() => C.validerRegle('ANCIENNETE', { ...SFD_2023, base: 'BRUT' }), /GRILLE ou SALAIRE_BASE/);
  assert.throws(() => C.validerRegle('LICENCIEMENT', { tranches: [] }), /non vide/);
  assert.throws(() => C.validerRegle('CONGE', { joursParMois: -1 }), /nombre positif/);
});

test('résumé lisible des règles', () => {
  assert.match(resumeRegle('ANCIENNETE', SFD_2023), /2\s%\saprès 2 ans, \+1 pt\/an dès la 3e année, \+2 pt\/an dès la 8e année, \+3 pt\/an dès la 15e année ; base : salaire de la grille/);
  assert.match(resumeRegle('LICENCIEMENT', { tranches: [{ jusquA: 5, pct: 25 }, { jusquA: 10, pct: 30 }, { pct: 40 }], economiqueMoisBrut: 1 }),
    /1-5 ans : 25\s% ; 6-10 ans : 30\s% ; au-delà de 10 ans : 40\s%.*économique : \+ 1 mois/);
});

// ───────── Intégration au calcul de la paie
const params = [['IPRES_RG_SAL', 5.6], ['IPRES_RG_PAT', 8.4], ['IPRES_RG_PLAFOND', 432000], ['IPRES_RCC_SAL', 2.4], ['IPRES_RCC_PAT', 3.6], ['IPRES_RCC_PLAFOND', 1296000],
  ['CSS_PF_PAT', 7], ['CSS_ATMP_PAT', 1], ['CSS_PLAFOND', 63000], ['CFCE_PAT', 3], ['ABATTEMENT_IR', 30], ['ABATTEMENT_IR_PLAFOND', 900000],
  ['IPM_SAL', 5], ['IPM_PAT', 6], ['IPM_PLAFOND_SAL', 12500], ['IPM_PLAFOND_PAT', 15000], ['ABSENCE_DIVISEUR', 30]].map(([Code, Valeur]) => ({ Code, Valeur }))
  .concat(REDUCTION_FAMILLE.flatMap(([n, t, mi, ma]) => [{ Code: `RED_FAM_${n}_TAUX`, Valeur: t }, { Code: `RED_FAM_${n}_MIN`, Valeur: mi }, { Code: `RED_FAM_${n}_MAX`, Valeur: ma }]));
const RUB = ['SALBASE', 'PRIME_ANC', 'IPRES_RG_SAL', 'IPRES_RCC_SAL', 'IPM_SAL', 'IR', 'TRIMF', 'IPRES_RG_PAT', 'IPRES_RCC_PAT', 'IPM_PAT', 'CSS_PF_PAT', 'CSS_ATMP_PAT', 'CFCE_PAT'];

function fake({ auto = true, employe = {}, manuelle = false, grille = [['SFD-V.2', 121335.9]], mois = 11, treiz = null, affectees = [], exclus = null } = {}) {
  const inserted = { bulletins: [], lignes: [] };
  const run = async (sql, p) => {
    if (/FROM paie\.Conge c/.test(sql)) return [];
    if (/FROM paie\.BulletinPaie b JOIN paie\.PeriodePaie/.test(sql)) return [];
    if (/FROM paie\.PresencePeriode/.test(sql)) return [];
    if (/FROM paie\.CumulAnterieur WHERE/.test(sql)) return [];
    if (/FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return [];
    if (/FROM paie\.PeriodePaie WHERE Id/.test(sql)) return [{ Id: 1, Annee: 2026, Mois: mois, Cloturee: false }];
    if (/FROM paie\.ExclusionPaie/.test(sql)) { if (!exclus) throw new Error('Requête inattendue : migration 13 absente'); return exclus.map((EmployeId) => ({ EmployeId })); }
    if (/SELECT TreiziemeActif/.test(sql)) { if (!treiz) throw new Error('Requête inattendue : migration 12 absente'); return [treiz]; }
    if (/FROM paie\.Rubrique WHERE Code = N'TREIZIEME'/.test(sql)) return [{ Id: 50, Code: 'TREIZIEME', Libelle: '13ème mois', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, PlafondExoneration: null, Ordre: 65 }];
    if (/FROM paie\.ParametreLegal/.test(sql)) return params;
    if (/FROM paie\.BaremeIR/.test(sql)) return [{ TrancheMin: 0, TrancheMax: 630000, Taux: 0 }, { TrancheMin: 630000, TrancheMax: 1500000, Taux: 20 }];
    if (/FROM paie\.BaremeTRIMF/.test(sql)) return [];
    if (/FROM paie\.Rubrique$/.test(sql.trim())) return RUB.map((Code, i) => ({ Id: i + 1, Code, Libelle: Code, Ordre: i * 10 }));
    if (/FROM paie\.Rubrique WHERE Code = N'PRIME_ANC'/.test(sql)) return [{ Id: 2, Code: 'PRIME_ANC', Libelle: "Prime d'ancienneté", Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, PlafondExoneration: null, ProrataJours: false, Ordre: 10 }];
    if (/SELECT ConventionCode, PrimeAncienneteAuto FROM paie\.Entreprise/.test(sql)) return [{ ConventionCode: 'SFD', PrimeAncienneteAuto: auto }];
    if (/FROM paie\.Convention WHERE Code = @c/.test(sql)) return [{ Id: 2, Code: 'SFD', Libelle: 'Convention des SFD' }];
    if (/FROM paie\.RegleConvention/.test(sql)) return [{ Type: 'ANCIENNETE', Valeur: JSON.stringify(SFD_2023), DateDebut: '2023-01-01', Source: 'Avenant 2023', Verifie: 1 }];
    if (/FROM paie\.GrilleSalaire/.test(sql)) return grille.map(([CategorieCode, Montant]) => ({ CategorieCode, Montant }));
    if (/FROM paie\.Categorie WHERE SalaireMinimum/.test(sql)) return [];
    if (/FROM paie\.Employe e/.test(sql)) return [{ Id: 7, Matricule: 'M7', Nom: 'NDIAYE', Prenom: 'Fatou', EstCadre: 0, NombreParts: 1, SituationFamiliale: 'C', ConjointTravaille: false,
      SalaireBase: 150000, DateEmbauche: '2016-06-01', DateAnciennete: null, Categorie: 'SFD-V.2', ...employe }];
    if (/UNION ALL/.test(sql)) return affectees.length ? affectees : manuelle ? [{ RubriqueId: 2, Code: 'PRIME_ANC', Libelle: "Prime d'ancienneté", Type: 'GAIN', ModeCalcul: 'FIXE', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, Montant: 5000, Ordre: 10, EstVariable: 0 }] : [];
    if (/DELETE FROM paie\.BulletinPaie/.test(sql)) return [];
    if (/INSERT INTO paie\.BulletinPaie/.test(sql)) { inserted.bulletins.push(p); return [{ Id: 99 }]; }
    if (/INSERT INTO paie\.LigneBulletin/.test(sql)) { inserted.lignes.push(p); return []; }
    if (/FROM paie\.Acompte/.test(sql)) return [];
    throw new Error('Requête inattendue : ' + sql.slice(0, 80));
  };
  return { inserted, query: async () => [{ n: 0 }], tx: async (fn) => fn(run) };
}
const ligneAnc = (db) => db.inserted.lignes.find((x) => /Prime d'ancienneté/.test(x.l));

test("paie : prime d'ancienneté automatique = grille de la catégorie × taux (10 ans SFD → 13 %)", async () => {
  const db = fake();
  const r = await repo.calculerPeriode(db, 1, null);
  const l = ligneAnc(db);
  assert.ok(l, 'ligne de prime présente');
  assert.equal(l.l, "Prime d'ancienneté (10 ans)");
  assert.equal(l.g, Math.round(121335.9 * 0.13));          // 15 774
  assert.equal(db.inserted.bulletins[0].brut, 150000 + 15774);
  assert.deepEqual(r.avertissements, []);
});

test("paie : la date d'ancienneté reprise remplace la date d'embauche", async () => {
  const db = fake({ employe: { DateAnciennete: '2006-06-01' } });   // 20 ans → 39 %
  await repo.calculerPeriode(db, 1, null);
  assert.equal(ligneAnc(db).g, Math.round(121335.9 * 0.39));
});

test("paie : une prime d'ancienneté saisie à la main est remplacée par le calcul automatique", async () => {
  const db = fake({ manuelle: true });
  await repo.calculerPeriode(db, 1, null);
  const lignes = db.inserted.lignes.filter((x) => /Prime d'ancienneté/.test(x.l));
  assert.equal(lignes.length, 1);
  assert.equal(lignes[0].g, 15774);
});

test("paie : moins de 2 ans d'ancienneté, aucune prime", async () => {
  const db = fake({ employe: { DateEmbauche: '2025-06-01' } });
  await repo.calculerPeriode(db, 1, null);
  assert.equal(ligneAnc(db), undefined);
  assert.equal(db.inserted.bulletins[0].brut, 150000);
});

test('paie : catégorie absente de la grille → avertissement, pas de prime', async () => {
  const db = fake({ employe: { Categorie: 'X' } });
  const r = await repo.calculerPeriode(db, 1, null);
  assert.equal(ligneAnc(db), undefined);
  assert.equal(r.avertissements.length, 1);
  assert.match(r.avertissements[0], /NDIAYE Fatou.*catégorie « X » absente de la grille/);
});

test("paie : calcul automatique désactivé → la saisie manuelle est conservée", async () => {
  const db = fake({ auto: false, manuelle: true });
  await repo.calculerPeriode(db, 1, null);
  assert.equal(ligneAnc(db).g, 5000);
});

// ───────── Saisie : la prime d'ancienneté automatique ne se saisit plus
const RUBS = [{ Id: 1, Code: 'PRIME_ANC', Libelle: "Prime d'ancienneté" }, { Id: 2, Code: 'PRIME_TRANS', Libelle: 'Transport' }];
function dbSaisie(auto) {
  return { async query(sql) {
    if (/FROM paie\.Rubrique WHERE Actif = 1 AND Type IN/.test(sql)) return RUBS;
    if (/SELECT ConventionCode, PrimeAncienneteAuto FROM paie\.Entreprise/.test(sql)) return [{ ConventionCode: 'SFD', PrimeAncienneteAuto: auto }];
    if (/SELECT Code FROM paie\.Rubrique WHERE Id = @r AND Code = N'PRIME_ANC'/.test(sql)) return [{ Code: 'PRIME_ANC' }];
    if (/FROM paie\.PeriodePaie/.test(sql)) return [{ Id: 1, Cloturee: false, Annee: 2026, Mois: 12 }];
    if (/SELECT ModeCalcul, Libelle FROM paie\.Rubrique/.test(sql)) return [{ ModeCalcul: 'FIXE', Libelle: "Prime d'ancienneté" }];
    if (/SELECT Code, Libelle, Type, ModeCalcul, Echelonne, EstSysteme, Actif, TauxDefaut FROM paie\.Rubrique/.test(sql)) return [{ Code: 'PRIME_ANC', Type: 'GAIN', ModeCalcul: 'FIXE', Actif: true, EstSysteme: false }];
    return [{ Id: 1, n: 0, Cloturee: false }];
  } };
}

test("saisie : la prime d'ancienneté disparaît de la liste quand la convention la calcule", async () => {
  assert.deepEqual((await repo.listRubriquesSaisie(dbSaisie(true))).map((r) => r.Code), ['PRIME_TRANS']);
  assert.deepEqual((await repo.listRubriquesSaisie(dbSaisie(false))).map((r) => r.Code), ['PRIME_ANC', 'PRIME_TRANS']);
});

test("saisie : affecter ou saisir une prime d'ancienneté est refusé en calcul automatique", async () => {
  await assert.rejects(repo.saveEmployeRubrique(dbSaisie(true), { EmployeId: 7, RubriqueId: 1, Montant: 5000, DateDebut: '2026-12-01' }, null), /calculée automatiquement/);
  await assert.rejects(repo.saveVariable(dbSaisie(true), { EmployeId: 7, PeriodeId: 1, RubriqueId: 1, Montant: 5000 }, null), /calculée automatiquement/);
});

test("catégories : le minimum d'une catégorie de la grille ne se modifie pas dans l'onglet Catégories", async () => {
  const db = { async query(sql) {
    if (/SELECT Code, SalaireMinimum FROM paie\.Categorie WHERE Id/.test(sql)) return [{ Code: 'SFD-VII.1', SalaireMinimum: 159387.9 }];
    if (/SELECT DISTINCT g\.CategorieCode/.test(sql)) return [{ c: 'SFD-VII.1' }];
    if (/UPDATE paie\.Categorie/.test(sql)) return [];
    return [];
  } };
  await assert.rejects(repo.saveCategorie(db, 'categorie', { Id: 3, Libelle: 'Cadres', SalaireMinimum: 128500, Actif: true }, null), /grille de la convention/);
  await repo.saveCategorie(db, 'categorie', { Id: 3, Libelle: 'Cadres dirigeants', SalaireMinimum: 159387.9, Actif: true }, null);   // libellé seul : accepté
});

test('grille saisie par erreur : la plus récente se supprime et la précédente redevient en vigueur', async () => {
  const sqls = [];
  const db = {
    async query(sql) {
      if (/SELECT ConventionCode FROM paie\.Entreprise/.test(sql)) return [{ ConventionCode: 'SFD' }];
      if (/SELECT Id FROM paie\.Convention/.test(sql)) return [{ Id: 2 }];
      if (/MAX\(DateDebut\)/.test(sql)) return [{ d: '2026-12-01' }];
      if (/COUNT\(DISTINCT DateDebut\)/.test(sql)) return [{ n: 3 }];
      return [];
    },
    async tx(fn) {
      return fn(async (sql, p) => {
        sqls.push([sql.replace(/\s+/g, ' ').trim(), p]);
        if (/SELECT CategorieCode FROM paie\.GrilleSalaire/.test(sql)) return [{ CategorieCode: 'SFD-VII.1' }];
        if (/SELECT TOP 1 Id, Montant/.test(sql)) return [{ Id: 40, Montant: 159387.9 }];
        return [];
      });
    },
  };
  await assert.rejects(C.supprimerGrille(db, { dateDebut: '2020-01-01' }, null, async () => {}), /plus récente/);
  await C.supprimerGrille(db, { dateDebut: '2026-12-01' }, null, async () => {});
  assert.ok(sqls.some(([s]) => /^DELETE FROM paie\.GrilleSalaire/.test(s)));
  assert.ok(sqls.some(([s, p]) => /SET DateFin = NULL/.test(s) && p.id === 40));
  assert.ok(sqls.some(([s, p]) => /UPDATE paie\.Categorie SET SalaireMinimum/.test(s) && p.m === 159387.9));
});

test("paie : base « salaire de base » → prime calculée sur le salaire du contrat, sans grille", async () => {
  const db2 = fake({ employe: { DateEmbauche: '2024-11-02', SalaireBase: 128500, Categorie: 'X' } });
  const tx2 = db2.tx;
  db2.tx = (fn) => tx2((run) => fn(async (sql, p) => (/FROM paie\.RegleConvention/.test(sql)
    ? [{ Type: 'ANCIENNETE', Valeur: JSON.stringify({ ...SFD_2023, base: 'SALAIRE_BASE' }), DateDebut: '2026-11-01', Verifie: 0 }] : run(sql, p))));
  const r = await repo.calculerPeriode(db2, 1, null);
  assert.equal(ligneAnc(db2).g, 2570);          // 128 500 × 2 %
  assert.deepEqual(r.avertissements, []);
});

test('paie : calcul pour des employés choisis seulement', async () => {
  const db = fake();
  const r = await repo.calculerPeriode(db, 1, null, [7]);
  assert.equal(r.count, 1);
  const db2 = fake();
  await assert.rejects(repo.calculerPeriode(db2, 1, null, [99]), /Aucun des employés choisis/);
  assert.equal(db2.inserted.bulletins.length, 0);
});

test("paie : la base choisie par l'entreprise (salaire de base) l'emporte sur la règle, pour toutes les périodes", async () => {
  const db = fake({ employe: { DateEmbauche: '2024-11-02', SalaireBase: 128500, Categorie: 'SFD-VII.1' }, grille: [['SFD-VII.1', 159387.9]] });
  const tx = db.tx;
  db.tx = (fn) => tx((run) => fn(async (sql, p) => (/SELECT PrimeAncienneteBase FROM paie\.Entreprise/.test(sql) ? [{ PrimeAncienneteBase: 'SALAIRE_BASE' }] : run(sql, p))));
  await repo.calculerPeriode(db, 1, null);
  const l = ligneAnc(db);
  assert.equal(l.g, 2570);   // 128 500 × 2 %, et non 159 388 × 2 %
});


// ───────── 13ème mois
const T = require('../src/main/treizieme');
const TREIZ = (o = {}) => ({ TreiziemeActif: true, TreiziemeMois: 12, TreiziemeMode: 'RUBRIQUES', TreiziemeMontant: null, TreiziemeRubriques: 'SALBASE,PRIME_ANC,PRIME_LOG', TreiziemeProrata: false, ...o });
const LOG = { RubriqueId: 4, Code: 'PRIME_LOG', Libelle: 'Indemnité de logement', Type: 'GAIN', ModeCalcul: 'FIXE', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, Montant: 100000, Ordre: 40, EstVariable: 0 };
const TRANS = { ...LOG, RubriqueId: 3, Code: 'PRIME_TRANS', Libelle: 'Indemnité de transport', Montant: 26000, Ordre: 30 };
const ligne13 = (db) => db.inserted.lignes.find((x) => /13ème mois/.test(x.l));

test('13ème mois : prorata de présence au jour près', () => {
  assert.equal(T.fractionPresence('2020-03-01', 2026), 1);
  assert.equal(T.fractionPresence('2026-01-01', 2026), 1);
  assert.equal(Math.round(T.fractionPresence('2026-07-01', 2026) * 365), 184);
  assert.equal(T.fractionPresence('2027-01-01', 2026), 0);
});

test('13ème mois en décembre : somme des rubriques cochées affectées à l\'agent (salaire + ancienneté + logement)', async () => {
  const db = fake({ mois: 12, treiz: TREIZ(), affectees: [LOG, TRANS] });
  await repo.calculerPeriode(db, 1, null);
  // 150 000 + prime d'ancienneté 15 774 + logement 100 000 ; le transport n'est pas coché
  assert.equal(ligne13(db).g, 150000 + 15774 + 100000);
  assert.equal(ligne13(db).l, "13ème mois (salaire de base + prime d'ancienneté + indemnité de logement)");
  assert.equal(db.inserted.bulletins[0].brut, 150000 + 15774 + 100000 + 26000 + 265774);
});

test('13ème mois : pas de versement hors du mois choisi, même si la rubrique est affectée', async () => {
  const aff = { ...LOG, RubriqueId: 50, Code: 'TREIZIEME', Libelle: '13ème mois', Montant: 90000 };
  const db = fake({ mois: 11, treiz: TREIZ(), affectees: [aff] });
  await repo.calculerPeriode(db, 1, null);
  assert.equal(ligne13(db), undefined);
});

test('13ème mois : un forfait affecté à l\'agent remplace le calcul', async () => {
  const aff = { ...LOG, RubriqueId: 50, Code: 'TREIZIEME', Libelle: '13ème mois', Montant: 90000 };
  const db = fake({ mois: 12, treiz: TREIZ(), affectees: [aff, LOG] });
  await repo.calculerPeriode(db, 1, null);
  const l = db.inserted.lignes.filter((x) => /13ème mois/.test(x.l));
  assert.equal(l.length, 1);
  assert.equal(l[0].g, 90000);
  assert.match(l[0].l, /montant propre à l'agent/);
});

test('13ème mois : forfait identique pour tous, au prorata pour une embauche en cours d\'année', async () => {
  const db = fake({ mois: 12, treiz: TREIZ({ TreiziemeMode: 'FORFAIT', TreiziemeMontant: 200000, TreiziemeProrata: true }), employe: { DateEmbauche: '2026-07-01' } });
  await repo.calculerPeriode(db, 1, null);
  assert.equal(ligne13(db).g, Math.round(200000 * 184 / 365));
  assert.match(ligne13(db).l, /13ème mois \(forfait ; prorata 50,4 % de l'année\)/);
});

test('13ème mois : paramètres contrôlés à l\'enregistrement', async () => {
  const db = { query: async () => [] };
  await assert.rejects(T.enregistrer(db, { actif: true, mois: 12, mode: 'FORFAIT', montant: '' }, null, async () => {}), /montant forfaitaire/);
  await assert.rejects(T.enregistrer(db, { actif: true, mois: 12, mode: 'RUBRIQUES', rubriques: [] }, null, async () => {}), /au moins une rubrique/);
  await assert.rejects(T.enregistrer(db, { actif: true, mois: 13, mode: 'RUBRIQUES', rubriques: ['SALBASE'] }, null, async () => {}), /Mois/);
  await T.enregistrer(db, { actif: true, mois: 12, mode: 'RUBRIQUES', rubriques: ['SALBASE', 'PRIME_ANC'] }, null, async () => {});
});

test('13ème mois : libellé trop long résumé (colonne de 100 caractères)', async () => {
  const TR = { ...TRANS }; const ex = { ...LOG, RubriqueId: 6, Code: 'PRIME_EXC', Libelle: 'Prime exceptionnelle de fin d\'année accordée par la direction', Montant: 5000 };
  const db = fake({ mois: 12, treiz: TREIZ({ TreiziemeRubriques: 'SALBASE,PRIME_ANC,PRIME_TRANS,PRIME_LOG,PRIME_EXC' }), affectees: [LOG, TR, ex] });
  await repo.calculerPeriode(db, 1, null);
  assert.equal(ligne13(db).l, '13ème mois (5 rubriques)');
  assert.ok(db.inserted.lignes.every((x) => String(x.l).length <= 100));
});


// ───────── Employés exclus d'un mois de paie
test("paie : un employé exclu du mois n'a pas de bulletin (et l'ancien est supprimé)", async () => {
  const db = fake({ exclus: [7] });
  const r = await repo.calculerPeriode(db, 1, null);
  assert.equal(r.count, 0);
  assert.equal(db.inserted.bulletins.length, 0);
  await assert.rejects(repo.calculerPeriode(fake({ exclus: [7] }), 1, null, [7]), /exclus de ce mois/);
  const db2 = fake({ exclus: [99] });   // un autre agent exclu : celui-ci est payé normalement
  assert.equal((await repo.calculerPeriode(db2, 1, null)).count, 1);
});

test('exclusions : motif obligatoire, période ouverte, bulletin supprimé, réintégration', async () => {
  const X = require('../src/main/exclusions');
  const sqls = [];
  const db = {
    async query(sql, p) {
      sqls.push(sql.replace(/\s+/g, ' ').trim());
      if (/SELECT Cloturee FROM paie\.PeriodePaie WHERE Id=@id/.test(sql)) return [{ Cloturee: p.id === 2 }];
      if (/FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return [{ Id: 1, Annee: 2026, Mois: 12 }];
      return [];
    },
    async tx(fn) { return fn(async (sql, p) => { sqls.push(sql.replace(/\s+/g, ' ').trim()); if (/SELECT Id FROM paie\.ExclusionPaie/.test(sql)) return p.e === 8 ? [{ Id: 1 }] : []; return []; }); },
  };
  await assert.rejects(X.exclure(db, { periodeId: 1, employeIds: [7], motif: ' ' }, null), /motif/);
  await assert.rejects(X.exclure(db, { periodeId: 1, employeIds: [], motif: 'x' }, null), /au moins un employé/);
  await assert.rejects(X.exclure(db, { periodeId: 2, employeIds: [7], motif: 'Suspension' }, null), /clôturée/);
  const r = await X.exclure(db, { periodeId: 1, employeIds: [7, 8, 7], motif: 'Suspension du contrat' }, null);
  assert.equal(r.exclus, 1);   // 8 déjà exclu, 7 en double
  assert.ok(sqls.some((x) => /^INSERT INTO paie\.ExclusionPaie/.test(x)));
  assert.ok(sqls.some((x) => /^DELETE FROM paie\.BulletinPaie WHERE PeriodeId = @p AND EmployeId = @e/.test(x)));
  await X.reintegrer(db, { periodeId: 1, employeId: 7 }, null);
  assert.ok(sqls.some((x) => /^DELETE FROM paie\.ExclusionPaie/.test(x)));
  assert.deepEqual(await X.lister(async () => { throw new Error("Invalid object name 'paie.ExclusionPaie'."); }, 1), []);
});
