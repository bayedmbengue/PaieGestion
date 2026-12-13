'use strict';
// Phase 2 (premier lot) : heures supplémentaires, avenants, rappel de salaire, acomptes, net → brut, import Excel/CSV.
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const rubriques = require('../src/main/rubriques');
const repo = require('../src/main/repo');
const complements = require('../src/main/complements');
const T = require('../src/main/tableur');
const importation = require('../src/main/importation');
const calc = require('../src/main/calc');

// ───────── Heures supplémentaires
test('heures supplémentaires : heures × taux horaire × (1 + majoration), jamais proratisées', () => {
  const lignes = [
    { Code: 'SALBASE', Type: 'GAIN', ModeCalcul: 'AUTO', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, ProrataJours: true, Montant: 346660 },
    { Code: 'HS_15', Libelle: 'Heures supplémentaires +15 %', Type: 'GAIN', ModeCalcul: 'HEURES', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, ProrataJours: false, Majoration: 15, Quantite: 6 },
    { Code: 'HS_100', Libelle: 'Heures supplémentaires +100 %', Type: 'GAIN', ModeCalcul: 'HEURES', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, ProrataJours: true, Majoration: 100, Quantite: 2.5 },
  ];
  const a = rubriques.calculerAssiettes(lignes, 346660, null, { heuresMensuelles: 173.33, jours: 13 });
  const hs15 = a.gains.find((g) => g.Code === 'HS_15');
  const hs100 = a.gains.find((g) => g.Code === 'HS_100');
  // taux horaire = 346 660 / 173,33 = 2 000 FCFA
  assert.equal(hs15.Montant, 13800);                 // 6 × 2 000 × 1,15
  assert.equal(hs100.Montant, 10000);                // 2,5 × 2 000 × 2 — pas de prorata même si la case est cochée
  assert.equal(hs15.Libelle, 'Heures supplémentaires +15 % (6 h)');
  assert.equal(hs100.Libelle, 'Heures supplémentaires +100 % (2,5 h)');
  assert.deepEqual([hs15.BaseCalculee, hs15.TauxCalcule], [2000, 15]);
  assert.equal(a.gains[0].Montant, Math.round(346660 * 13 / 26));   // le salaire de base reste proratisé
});

test('variables : plusieurs saisies d\'heures d\'une même rubrique sont additionnées', () => {
  const out = rubriques.fusionnerVariables([
    { RubriqueId: 5, EstVariable: 1, Montant: 0, Quantite: 4 }, { RubriqueId: 5, EstVariable: 1, Montant: 0, Quantite: 2.5 },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].Quantite, 6.5);
});

// ───────── Avenants
function contratDb({ actuel, bulletinsClotures = 0 }) {
  const calls = [];
  const run = async (sql, p = {}) => {
    calls.push({ sql, p });
    if (/SELECT TOP 1 Id, TypeContrat, SalaireBase, Categorie, Echelon, DateDebut, HeuresMensuelles FROM paie\.Contrat/.test(sql)) return actuel ? [actuel] : [];
    if (/COUNT\(\*\) AS n FROM paie\.BulletinPaie b JOIN paie\.PeriodePaie p/.test(sql)) return [{ n: bulletinsClotures }];
    if (/INSERT INTO paie\.Employe/.test(sql)) return [{ Id: 7 }];
    return [];
  };
  return { calls, tx: async (fn) => fn(run), query: run };
}
const EMP = { Id: 7, Matricule: 'M1', Nom: 'Diop', Prenom: 'Awa', DateEmbauche: '2024-02-01', SalaireBase: 400000, TypeContrat: 'CDI', NombreParts: 1, SituationFamiliale: 'C' };
const ACTUEL = { Id: 3, TypeContrat: 'CDI', SalaireBase: 350000, Categorie: null, Echelon: null, DateDebut: '2024-02-01', HeuresMensuelles: 173.33 };

test('avenant : l\'ancien contrat se termine la veille, le nouveau commence à la date d\'effet', async () => {
  const db = contratDb({ actuel: ACTUEL, bulletinsClotures: 2 });
  const r = await repo.saveEmploye(db, { ...EMP, DateEffet: '2026-10-01', MotifAvenant: 'Augmentation annuelle' }, { id: 1 });
  assert.deepEqual(r.avenant, { effet: '2026-10-01', retroactif: true });
  const fin = db.calls.find((c) => /UPDATE paie\.Contrat SET DateFin=@f/.test(c.sql));
  assert.equal(fin.p.f, '2026-09-30');
  const ins = db.calls.find((c) => /INSERT INTO paie\.Contrat .*HeuresMensuelles, Motif/s.test(c.sql));
  assert.deepEqual([ins.p.d, ins.p.s, ins.p.m, ins.p.h], ['2026-10-01', 400000, 'Augmentation annuelle', 173.33]);
  assert.ok(!db.calls.some((c) => /UPDATE paie\.Contrat SET TypeContrat/.test(c.sql)), 'le contrat en cours ne doit pas être modifié');
});

test('avenant : date d\'effet obligatoire et postérieure au contrat en cours', async () => {
  await assert.rejects(() => repo.saveEmploye(contratDb({ actuel: ACTUEL }), EMP, null), /date d'effet/);
  await assert.rejects(() => repo.saveEmploye(contratDb({ actuel: ACTUEL }), { ...EMP, DateEffet: '2024-02-01' }, null), /postérieure au début du contrat en cours \(01\/02\/2024\)/);
});

test('correction d\'erreur de saisie : contrat modifié sur place, sans avenant', async () => {
  const db = contratDb({ actuel: ACTUEL });
  const r = await repo.saveEmploye(db, { ...EMP, Correction: true }, { id: 1 });
  assert.equal(r.avenant, null);
  assert.ok(db.calls.some((c) => /UPDATE paie\.Contrat SET TypeContrat=@t, SalaireBase=@s/.test(c.sql) && c.p.s === 400000));
  assert.ok(db.calls.some((c) => c.p.a === 'CORRECTION_CONTRAT'));
});

test('sans changement du contrat : rien n\'est créé ; nouvel employé : contrat « Embauche »', async () => {
  const db = contratDb({ actuel: { ...ACTUEL, SalaireBase: 400000 } });
  assert.equal((await repo.saveEmploye(db, EMP, null)).avenant, null);
  assert.ok(!db.calls.some((c) => /paie\.Contrat SET|INSERT INTO paie\.Contrat/.test(c.sql)));
  const db2 = contratDb({ actuel: null });
  await repo.saveEmploye(db2, { ...EMP, Id: null }, null);
  assert.equal(db2.calls.find((c) => /INSERT INTO paie\.Contrat/.test(c.sql)).p.m, 'Embauche');
});

// ───────── Rappel de salaire
function rappelDb({ mois, deja = 0 }) {
  const vars = [];
  return {
    vars,
    async query(sql, p = {}) {
      if (/SELECT TOP 2 Id, DateDebut, SalaireBase FROM paie\.Contrat/.test(sql)) return [{ Id: 9, DateDebut: '2026-09-01', SalaireBase: 440000 }, { Id: 3, DateDebut: '2024-02-01', SalaireBase: 400000 }];
      if (/FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return [{ Id: 12, Annee: 2026, Mois: 12 }];
      if (/SUM\(CASE WHEN r\.Code IN/.test(sql)) { assert.equal(p.k, 2026 * 12 + 9); return mois; }
      if (/r\.Code = N'RAPPEL_SAL'`?$/.test(sql.trim()) || /COUNT\(\*\) AS n FROM paie\.VariablePaie v JOIN/.test(sql)) return [{ n: deja }];
      if (/SELECT Id FROM paie\.Rubrique WHERE Code = N'RAPPEL_SAL'/.test(sql)) return [{ Id: 77 }];
      if (/SELECT ModeCalcul, Libelle FROM paie\.Rubrique/.test(sql)) return [{ ModeCalcul: 'VARIABLE', Libelle: 'Rappel de salaire' }];
      if (/SELECT Cloturee FROM paie\.PeriodePaie/.test(sql)) return [{ Cloturee: 0 }];
      if (/COUNT\(\*\) AS n FROM paie\.VariablePaie WHERE/.test(sql)) return [{ n: 0 }];
      if (/INSERT INTO paie\.VariablePaie/.test(sql)) { vars.push(p); return []; }
      return [];
    },
  };
}

test('rappel : écart de chaque mois clôturé payé à l\'ancien salaire, au prorata de la base réellement payée', async () => {
  const db = rappelDb({ mois: [
    { Annee: 2026, Mois: 9, SalaireBase: 400000, BasePayee: 400000 },
    { Annee: 2026, Mois: 10, SalaireBase: 400000, BasePayee: 360000 },       // absence : 40 000 retenus
    { Annee: 2026, Mois: 11, SalaireBase: 440000, BasePayee: 440000 },       // déjà payé au nouveau salaire
  ] });
  const r = await complements.calculerRappel(db, 7);
  assert.deepEqual(r.lignes.map((l) => l.rappel), [40000, 36000]);
  assert.equal(r.total, 76000);
  const a = await complements.appliquerRappel(db, 7, { id: 1 });
  assert.equal(a.total, 76000);
  assert.deepEqual([db.vars[0].r, db.vars[0].m, db.vars[0].p], [77, 76000, 12]);
  assert.match(db.vars[0].c, /^Rappel sept\. 2026 à oct\. 2026 \(400 000 → 440 000\)$/);
});

test('rappel : rien à verser, baisse de salaire ou rappel déjà saisi', async () => {
  await assert.rejects(() => complements.appliquerRappel(rappelDb({ mois: [] }), 7, null), /Aucun rappel/);
  await assert.rejects(() => complements.appliquerRappel(rappelDb({ mois: [{ Annee: 2026, Mois: 9, SalaireBase: 500000, BasePayee: 500000 }] }), 7, null), /baissé/);
  assert.equal((await complements.calculerRappel(rappelDb({ mois: [], deja: 1 }), 7)).deja, true);
});

// ───────── Acomptes
function acompteDb({ cloturee = false, deja = 0 } = {}) {
  const ins = [];
  return {
    ins,
    async query(sql, p = {}) {
      if (/SELECT Id, Annee, Mois, Cloturee FROM paie\.PeriodePaie/.test(sql)) return [{ Id: 12, Annee: 2026, Mois: 12, Cloturee: cloturee }];
      if (/FROM paie\.Employe e\s+OUTER APPLY/.test(sql)) return p.id === 7 ? [{ Id: 7, Nom: 'DIOP', Prenom: 'Awa', SalaireBase: 300000 }] : [];
      if (/SUM\(Montant\), 0\) AS t FROM paie\.Acompte/.test(sql)) return [{ t: deja }];
      if (/INSERT INTO paie\.Acompte/.test(sql)) { ins.push(p); return []; }
      return [];
    },
  };
}
test('acompte : contrôles, enregistrement, avertissement au-delà de la moitié du salaire', async () => {
  await assert.rejects(() => complements.saveAcompte(acompteDb(), { PeriodeId: 12, EmployeId: 7, DateVersement: '2026-12-10', Montant: 0 }, null), /supérieur à 0/);
  await assert.rejects(() => complements.saveAcompte(acompteDb({ cloturee: true }), { PeriodeId: 12, EmployeId: 7, DateVersement: '2026-12-10', Montant: 5000 }, null), /clôturée/);
  await assert.rejects(() => complements.saveAcompte(acompteDb(), { PeriodeId: 12, EmployeId: 99, DateVersement: '2026-12-10', Montant: 5000 }, null), /introuvable/);
  const db = acompteDb({ deja: 100000 });
  const r = await complements.saveAcompte(db, { PeriodeId: 12, EmployeId: 7, DateVersement: '2026-12-10', Montant: 60000, ModePaiement: 'MOBILE' }, null);
  assert.deepEqual([db.ins[0].m, db.ins[0].mo, db.ins[0].p], [60000, 'MOBILE', 12]);
  assert.match(r.avertissement, /160 000 FCFA\) dépassent la moitié/);
});

// ───────── Du net au brut
const PARAMS = [['IPRES_RG_SAL', 5.6], ['IPRES_RG_PAT', 8.4], ['IPRES_RG_PLAFOND', 432000], ['IPRES_RCC_SAL', 2.4], ['IPRES_RCC_PAT', 3.6],
  ['IPRES_RCC_PLAFOND', 1296000], ['CSS_PF_PAT', 7], ['CSS_ATMP_PAT', 1], ['CSS_PLAFOND', 63000], ['CFCE_PAT', 3], ['ABATTEMENT_IR', 30], ['ABATTEMENT_IR_PLAFOND', 900000],
  ['IPM_SAL', 5], ['IPM_PAT', 6], ['IPM_PLAFOND_SAL', 12500], ['IPM_PLAFOND_PAT', 15000]].map(([Code, Valeur]) => ({ Code, Valeur }));
const BAREME = [{ TrancheMin: 0, TrancheMax: 630000, Taux: 0 }, { TrancheMin: 630000, TrancheMax: 1500000, Taux: 20 }, { TrancheMin: 1500000, TrancheMax: 4000000, Taux: 30 }, { TrancheMin: 4000000, TrancheMax: null, Taux: 35 }];
const paramsDb = { async query(sql) { if (/ParametreLegal/.test(sql)) return PARAMS; if (/BaremeIR/.test(sql)) return BAREME; return [{ SalaireMin: 0, SalaireMax: null, Montant: 900 }]; } };

test('net → brut : plus petit salaire de base qui atteint le net ; recalcul cohérent', async () => {
  const r = await complements.brutDepuisNet(paramsDb, { net: 400000, situation: 'C', parts: 1 });
  assert.ok(r.net >= 400000 && r.ecart < 5, `net obtenu ${r.net}`);
  const p = calc.makeParams(PARAMS, BAREME, [{ SalaireMin: 0, SalaireMax: null, Montant: 900 }]);
  const moins1 = calc.calculer({ brut: r.salaireBase - 1, brutCotisable: r.salaireBase - 1, brutImposable: r.salaireBase - 1, brutCfceTrimf: r.salaireBase - 1, estCadre: false, parts: 1, partsTrimf: 1 }, p);
  assert.ok(moins1.net < 400000, 'un franc de moins ne suffit pas');
  const avecTransport = await complements.brutDepuisNet(paramsDb, { net: 400000, nonImposable: 26000, situation: 'C', parts: 1 });
  assert.ok(avecTransport.salaireBase < r.salaireBase);
  assert.equal(avecTransport.brut, avecTransport.salaireBase + 26000);
  await assert.rejects(() => complements.brutDepuisNet(paramsDb, { net: 0 }), /net/);
});

// ───────── Lecture Excel / CSV
/** Petit classeur .xlsx (archive ZIP) fabriqué pour le test. */
function xlsx(fichiers) {
  const locaux = []; const centraux = []; let off = 0;
  for (const [nom, contenu] of Object.entries(fichiers)) {
    const data = zlib.deflateRawSync(Buffer.from(contenu, 'utf8'));
    const n = Buffer.from(nom, 'utf8');
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locaux.push(lh, n, data); centraux.push(ch, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centraux);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(fichiers).length, 8); end.writeUInt16LE(Object.keys(fichiers).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locaux, cd, end]);
}
const CLASSEUR = xlsx({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Paie" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Matricule</t></si><si><t>Nom</t></si><si><r><t>Pré</t></r><r><t>nom</t></r></si><si><t>DIOP &amp; Fils</t></si><si><t>Awa</t></si></sst>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="inlineStr"><is><t>Date d\'embauche</t></is></c></row>'
    + '<row r="3"><c r="A3" t="str"><v>M101</v></c><c r="B3" t="s"><v>3</v></c><c r="C3" t="s"><v>4</v></c><c r="D3"><v>45323</v></c></row></sheetData></worksheet>',
});

test('xlsx : première feuille, textes partagés et enrichis, entités XML, cellules vides, lignes vides ignorées', () => {
  const lu = T.lireTableau('employes.xlsx', CLASSEUR.toString('base64'));
  assert.deepEqual(lu.colonnes, ['Matricule', 'Nom', 'Prénom', "Date d'embauche"]);
  assert.equal(lu.lignes.length, 1);
  assert.deepEqual([lu.lignes[0].matricule, lu.lignes[0].nom, lu.lignes[0].prenom, lu.lignes[0]._ligne], ['M101', 'DIOP & Fils', 'Awa', 3]);
  assert.equal(T.enDate(lu.lignes[0].datedembauche), '2024-02-01');   // numéro de série Excel
});

test('csv : séparateur détecté, guillemets, BOM', () => {
  const csv = '﻿Matricule;Nom;Commentaire\r\nM1;"FALL; Moussa";"il a dit ""ok"""\r\n;;\r\n';
  const lu = T.lireTableau('v.csv', Buffer.from(csv).toString('base64'));
  assert.equal(lu.lignes.length, 1);
  assert.deepEqual([lu.lignes[0].nom, lu.lignes[0].commentaire], ['FALL; Moussa', 'il a dit "ok"']);
  assert.throws(() => T.lireTableau('a.xls', Buffer.from('xx').toString('base64')), /\.xls/);
});

test('conversions : dates, nombres à la française, oui/non', () => {
  assert.equal(T.enDate('14/03/1990'), '1990-03-14');
  assert.equal(T.enDate('2026-12-05'), '2026-12-05');
  assert.throws(() => T.enDate('31/02/2026'), /inexistante/);
  assert.equal(T.enNombre('350 000'), 350000);
  assert.equal(T.enNombre('1.234,50'), 1234.5);
  assert.equal(T.enNombre('350000 FCFA'), 350000);
  assert.throws(() => T.enNombre('trois'), /illisible/);
  assert.deepEqual(['oui', 'X', 'non', '', null].map(T.enBool), [true, true, false, false, false]);
});

// ───────── Import : analyse
const csvB64 = (lignes) => Buffer.from(lignes.join('\r\n')).toString('base64');
test('import des employés : contrôles ligne par ligne, rien n\'est enregistré à l\'analyse', async () => {
  const ecritures = [];
  const db = { async query(sql) {
    if (/FROM paie\.Categorie/.test(sql)) return [{ Code: 'C1' }];
    if (/FROM paie\.ClasseProfessionnelle/.test(sql)) return [];
    if (/SELECT Matricule FROM paie\.Employe/.test(sql)) return [{ Matricule: 'M9' }];
    if (/INSERT|UPDATE|DELETE/.test(sql)) ecritures.push(sql);
    return [];
  } };
  const f = csvB64([
    "Matricule;Nom;Prénom;Date d'embauche;Salaire de base;Catégorie;Situation familiale;Nombre d'enfants;Cadre (oui/non)",
    'M1;diop;Awa;01/02/2024;350 000;c1;M;2;oui',
    'M9;FALL;Moussa;01/02/2024;300000;;C;0;non',
    'M1;SARR;Ibou;2024-13-01;0;C7;X;0;non',
  ]);
  const r = await importation.analyser(db, 'employes', 'e.csv', f);
  assert.deepEqual([r.total, r.valides], [3, 1]);
  assert.equal(r.lignes[0].libelle, 'M1 — DIOP Awa');
  assert.match(r.lignes[1].erreurs.join(), /déjà utilisé/);
  const e3 = r.lignes[2].erreurs.join(' | ');
  for (const m of [/en double/, /date/, /supérieur à 0/, /Catégorie inconnue « C7 »/, /Situation familiale/]) assert.match(e3, m);
  assert.equal(ecritures.length, 0);
  await assert.rejects(() => importation.analyser(db, 'employes', 'e.csv', csvB64(['Matricule;Nom', 'M1;A'])), /Colonnes obligatoires absentes : Prénom, Date d'embauche, Salaire de base/);
});

test('ligne employé : parts calculées si absentes, valeurs normalisées', () => {
  const { d, erreurs } = importation.ligneEmploye({ matricule: 'M5', nom: 'Ndiaye', prenom: 'Fatou', datedembauche: '2025-01-06', salairedebase: '250000', situationfamilialecmdv: 'Mariée', nombredenfants: '3', conjointtravailleouinon: 'non', modedepaiement: 'Orange Money' }, { categories: new Set(), classes: new Set() });
  assert.deepEqual(erreurs, []);
  assert.deepEqual([d.SituationFamiliale, d.NombreParts, d.ModePaiement, d.TypeContrat], ['M', 3.5, 'MOBILE', 'CDI']);
});

test('import des variables : rubrique par code ou libellé, heures, montant ou jours travaillés', async () => {
  const db = { async query(sql) {
    if (/FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return [{ Id: 12, Annee: 2026, Mois: 12 }];
    if (/FROM paie\.Employe e/.test(sql)) return [{ Id: 7, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa' }];
    if (/FROM paie\.Rubrique WHERE Actif = 1/.test(sql)) return [{ Id: 51, Code: 'HS_15', Libelle: 'Heures supplémentaires +15 %', ModeCalcul: 'HEURES', Type: 'GAIN' }, { Id: 60, Code: 'PRIME_EXC', Libelle: 'Prime exceptionnelle', ModeCalcul: 'VARIABLE', Type: 'GAIN' }];
    return [];
  } };
  const f = csvB64([
    'Matricule;Rubrique;Heures;Montant;Jours travaillés;Commentaire',
    'M1;HS_15;6;;;Inventaire', 'M1;prime exceptionnelle;;25 000;;', 'm1;;;;18;', 'M2;HS_15;;;;', 'M1;HS_15;;5000;;', 'M1;;;;;',
  ]);
  const r = await importation.analyser(db, 'variables', 'v.csv', f);
  assert.deepEqual([r.total, r.valides, r.periode.Id], [6, 3, 12]);
  assert.match(r.lignes[3].erreurs.join(), /Matricule inconnu/);
  assert.match(r.lignes[4].erreurs.join(), /nombre d'heures/);
  assert.match(r.lignes[5].erreurs.join(), /Indiquez une rubrique/);
  assert.equal(r.lignes[2].libelle, 'M1 — DIOP Awa · 18 jour(s) travaillé(s)');
});

test('import des variables : colonne Période facultative, contrôlée contre la période ouverte', async () => {
  const db = { async query(sql) {
    if (/FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return [{ Id: 12, Annee: 2026, Mois: 12 }];
    if (/FROM paie\.Employe e/.test(sql)) return [{ Id: 7, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa' }];
    if (/FROM paie\.Rubrique WHERE Actif = 1/.test(sql)) return [{ Id: 60, Code: 'PRIME_EXC', Libelle: 'Prime exceptionnelle', ModeCalcul: 'VARIABLE', Type: 'GAIN' }];
    return [];
  } };
  const f = csvB64(['Matricule;Rubrique;Montant;Période (MM/AAAA)', 'M1;PRIME_EXC;1000;12/2026', 'M1;PRIME_EXC;1000;11/2026', 'M1;PRIME_EXC;1000;', 'M1;PRIME_EXC;1000;décembre']);
  const r = await importation.analyser(db, 'variables', 'v.csv', f);
  assert.equal(r.valides, 2);
  assert.match(r.lignes[1].erreurs.join(), /seule la période ouverte \(12\/2026\)/);
  assert.match(r.lignes[3].erreurs.join(), /période illisible/);
});

test('import des rubriques affectées sur une période : montant, taux, prêt, dates et contrôles', async () => {
  const db = { async query(sql) {
    if (/FROM paie\.Employe e/.test(sql)) return [{ Id: 7, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa' }, { Id: 8, Matricule: 'M2', Nom: 'FALL', Prenom: 'Modou' }];
    if (/FROM paie\.Rubrique WHERE Actif = 1/.test(sql)) return [
      { Id: 4, Code: 'PRIME_LOG', Libelle: 'Indemnité de logement', ModeCalcul: 'FIXE', Type: 'GAIN' },
      { Id: 9, Code: 'COTIS_MUT', Libelle: 'Mutuelle', ModeCalcul: 'POURCENTAGE', Type: 'RETENUE' },
      { Id: 10, Code: 'PRET', Libelle: 'Remboursement prêt', ModeCalcul: 'FIXE', Type: 'RETENUE', Echelonne: true },
      { Id: 51, Code: 'HS_15', Libelle: 'Heures sup.', ModeCalcul: 'HEURES', Type: 'GAIN' }];
    return [];
  } };
  const f = csvB64([
    'Matricule;Rubrique (code ou libellé);Montant mensuel;Taux (%);Date de début;Date de fin;Montant du prêt;Durée (mois)',
    'M1;PRIME_LOG;100 000;;01/01/2027;31/12/2027;;',
    'M2;Mutuelle;;2,5;01/01/2027;;;',
    'M1;PRET;;;01/01/2027;;300000;10',
    'M1;PRIME_LOG;100000;;01/01/2027;;;',
    'M2;PRIME_LOG;;;01/01/2027;;;',
    'M1;HS_15;5;;01/01/2027;;;',
    'M2;PRIME_LOG;5000;;01/03/2027;01/02/2027;;',
    'M9;PRIME_LOG;5000;;01/03/2027;;;',
  ]);
  const r = await importation.analyser(db, 'affectations', 'a.csv', f);
  assert.deepEqual([r.total, r.valides], [8, 3]);
  assert.equal(r.lignes[0].libelle, 'M1 — DIOP Awa · Indemnité de logement · 100000 FCFA/mois · du 01/01/2027 au 31/12/2027');
  assert.match(r.lignes[3].erreurs.join(), /en double/);
  assert.match(r.lignes[4].erreurs.join(), /montant mensuel/);
  assert.match(r.lignes[5].erreurs.join(), /variables du mois/);
  assert.match(r.lignes[6].erreurs.join(), /antérieure/);
  assert.match(r.lignes[7].erreurs.join(), /Matricule inconnu/);
  const t = importation.colonnes('affectations');
  assert.deepEqual(t.filter((c) => c.obligatoire).map((c) => c.entete), ['Matricule', 'Rubrique (code ou libellé)', 'Date de début']);
  assert.match(await importation.TYPES.affectations.modele(), /^﻿Matricule;Rubrique \(code ou libellé\);Montant mensuel/);
});

test("import des rubriques affectées : enregistrement réel des lignes valides (prêt : mensualité et fin calculées)", async () => {
  const inserts = [];
  const RUBS = { 4: { Code: 'PRIME_LOG', Libelle: 'Indemnité de logement', ModeCalcul: 'FIXE', Type: 'GAIN', Actif: true, EstSysteme: false },
    10: { Code: 'PRET', Libelle: 'Remboursement prêt', ModeCalcul: 'FIXE', Type: 'RETENUE', Actif: true, EstSysteme: false, Echelonne: true } };
  const db = { async query(sql, p) {
    if (/FROM paie\.Employe e/.test(sql)) return [{ Id: 7, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa' }];
    if (/FROM paie\.Rubrique WHERE Actif = 1/.test(sql)) return Object.entries(RUBS).map(([Id, r]) => ({ Id: Number(Id), ...r }));
    if (/SELECT Code, Libelle, Type, ModeCalcul, Echelonne, EstSysteme, Actif, TauxDefaut FROM paie\.Rubrique WHERE Id = @id/.test(sql)) return [RUBS[p.id]];
    if (/SELECT TOP 1 Id FROM paie\.EmployeRubrique/.test(sql)) return [];
    if (/INSERT INTO paie\.EmployeRubrique/.test(sql)) { inserts.push(p); return []; }
    return [];
  } };
  const f = csvB64(['Matricule;Rubrique;Montant mensuel;Date de début;Date de fin;Montant du prêt;Durée (mois)',
    'M1;PRIME_LOG;100000;01/01/2027;31/12/2027;;', 'M1;PRET;;01/01/2027;;300000;10']);
  const r = await importation.importer(db, 'affectations', 'a.csv', f, null);
  assert.equal(r.importees, 2);
  assert.deepEqual([inserts[0].r, inserts[0].m, inserts[0].debut, inserts[0].fin], [4, 100000, '2027-01-01', '2027-12-31']);
  assert.deepEqual([inserts[1].mp, inserts[1].dm, inserts[1].m, inserts[1].fin], [300000, 10, 30000, '2027-10-31']);
});

test("import des employés : catégorie et classe écrites en clair (« Catégorie 3 », « Classe VII ») reconnues", () => {
  const refs = {
    categories: [{ Code: 'SFD-VII.3', Libelle: 'SFD Classe VII cat. 3 — Cadres dirigeants' }, { Code: 'SFD-III.1', Libelle: 'SFD Classe III cat. 1' }, { Code: 'C2', Libelle: 'Agent de maîtrise' }],
    classes: [{ Code: 'B', Libelle: 'Classe B' }],
  };
  const base = { matricule: 'M5', nom: 'Ndia', prenom: 'Abdo', datedembauche: '2025-01-06', salairedebase: '190000' };
  const l = (cat, cl) => importation.ligneEmploye({ ...base, categorie: cat, classe: cl }, refs);
  let r = l('Catégorie 3', 'Classe VII');
  assert.deepEqual([r.d.Categorie, r.d.Echelon, r.erreurs], ['SFD-VII.3', '', []]);
  r = l('3', '7'); assert.equal(r.d.Categorie, 'SFD-VII.3');               // classe en chiffres
  r = l('agent de maîtrise', 'classe b'); assert.deepEqual([r.d.Categorie, r.d.Echelon, r.erreurs], ['C2', 'B', []]);   // libellé, classe en clair
  r = l('sfd-iii.1', ''); assert.deepEqual([r.d.Categorie, r.erreurs], ['SFD-III.1', []]);
  r = l('Catégorie 9', 'Classe VII'); assert.match(r.erreurs.join(), /Catégorie inconnue « Catégorie 9 » \(classe « Classe VII »\).*SFD-VII\.3/);
  r = l('', 'Classe Z'); assert.match(r.erreurs.join(), /Classe inconnue « Classe Z »/);
});
