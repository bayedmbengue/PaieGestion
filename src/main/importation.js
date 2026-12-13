'use strict';
/**
 * Importation depuis Excel ou CSV : employés, variables du mois.
 * Deux temps : « analyser » contrôle chaque ligne sans rien écrire et montre le résultat ; « importer » relit le même
 * fichier, refait les contrôles et enregistre les lignes valides avec les fonctions habituelles (mêmes règles qu'à l'écran).
 */
const repo = require('./repo');
const { calcParts } = require('./parts');
const T = require('./tableur');

// ───────────────────────── Employés ─────────────────────────
/** Colonnes : [clé de l'objet employé, en-tête du modèle, synonymes acceptés, obligatoire]. */
const COLS_EMPLOYES = [
  ['Matricule', 'Matricule', [], true], ['Nom', 'Nom', [], true], ['Prenom', 'Prénom', [], true],
  ['Sexe', 'Sexe (M/F)', ['sexe'], false], ['DateNaissance', 'Date de naissance', ['naissance'], false],
  ['NumeroCNI', 'N° CNI', ['cni', 'numerocni'], false], ['Telephone', 'Téléphone', ['tel'], false], ['Adresse', 'Adresse', [], false],
  ['DateEmbauche', "Date d'embauche", ['embauche', 'dateembauche'], true],
  ['DateAnciennete', "Date d'ancienneté", ['anciennete', 'dateanciennete'], false],
  ['TypeContrat', 'Type de contrat', ['contrat', 'typecontrat'], false], ['SalaireBase', 'Salaire de base', ['salaire', 'salairebase'], true],
  ['Categorie', 'Catégorie', ['categorie'], false], ['Echelon', 'Classe', ['classe', 'classeprofessionnelle', 'echelon'], false],
  ['EstCadre', 'Cadre (oui/non)', ['cadre', 'estcadre'], false],
  ['SituationFamiliale', 'Situation familiale (C/M/D/V)', ['situation', 'situationfamiliale'], false],
  ['NombreEnfants', "Nombre d'enfants", ['enfants', 'nombreenfants'], false],
  ['ConjointTravaille', 'Conjoint travaille (oui/non)', ['conjointtravaille', 'conjoint'], false],
  ['NombreParts', 'Nombre de parts', ['parts', 'nombreparts'], false],
  ['NumeroIPRES', 'N° IPRES', ['ipres', 'numeroipres'], false], ['NumeroCSS', 'N° CSS', ['css', 'numerocss'], false],
  ['ModePaiement', 'Mode de paiement', ['modepaiement', 'paiement'], false], ['Banque', 'Banque', [], false],
  ['NumeroCompte', 'N° de compte', ['compte', 'numerocompte', 'ndecompte', 'rib'], false],
  ['Poste', 'Poste', ['emploi', 'fonction'], false], ['Departement', 'Service', ['departement', 'service'], false],
  ['Nationalite', 'Nationalité', ['nationalite'], false], ['TypePiece', "Type de pièce d'identité", ['typepiece', 'piece', 'typedepiece'], false],
  ['NombreEpouses', "Nombre d'épouses", ['epouses', 'nombreepouses', 'nombredepouse', 'nombredepouses'], false],
];
const SIT = { c: 'C', celibataire: 'C', m: 'M', marie: 'M', mariee: 'M', d: 'D', divorce: 'D', divorcee: 'D', v: 'V', veuf: 'V', veuve: 'V' };
const MODE = { virement: 'VIREMENT', especes: 'ESPECES', espece: 'ESPECES', cheque: 'CHEQUE', mobile: 'MOBILE', mobilemoney: 'MOBILE', wave: 'MOBILE', orangemoney: 'MOBILE' };
const CONTRATS = ['CDI', 'CDD', 'STAGE', 'JOURNALIER', 'CONSULTANT'];

/** Valeur d'une colonne dans une ligne lue (en-tête exact ou synonyme). */
function valeur(ligne, [k, entete, syn]) {
  for (const c of [T.cle(entete), T.cle(k), ...syn]) if (ligne[c] != null) return ligne[c];
  return null;
}
function colonnesManquantes(colonnes, defs) {
  const presentes = new Set(colonnes.map(T.cle));
  return defs.filter((d) => d[3] && ![T.cle(d[1]), T.cle(d[0]), ...d[2]].some((c) => presentes.has(c))).map((d) => d[1]);
}

/** Référentiel (catégories ou classes) sous forme [{ Code, Libelle }] ; accepte aussi un Set de codes. */
function listeRef(r) {
  if (!r) return [];
  if (r instanceof Set) return [...r].map((Code) => ({ Code, Libelle: '' }));
  return r.map((x) => ({ Code: String(x.Code), Libelle: String(x.Libelle || '') }));
}
const ROMAINS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
/** « Catégorie 3 » → « 3 », « Classe VII » → « vii », « cat. 2 » → « 2 ». */
const sansPrefixe = (v) => T.cle(v).replace(/^(categorieprofessionnelle|classeprofessionnelle|categorie|classe|cat|cl)/, '');
/** Code du référentiel correspondant à une saisie (code, libellé, ou valeur sans « Catégorie »/« Classe »). */
function resoudreRef(v, liste) {
  const k = T.cle(v); const s = sansPrefixe(v);
  const r = liste.find((x) => T.cle(x.Code) === k) || liste.find((x) => x.Libelle && T.cle(x.Libelle) === k)
    || (s && liste.find((x) => T.cle(x.Code) === s || sansPrefixe(x.Code) === s || (x.Libelle && sansPrefixe(x.Libelle) === s)));
  return r ? r.Code.toUpperCase() : null;
}
/** Classe + catégorie → code de grille « XXX-VII.3 » s'il existe. */
function codeGrille(classe, categorie, cats) {
  let c = sansPrefixe(classe).toUpperCase();
  if (/^\d+$/.test(c)) c = ROMAINS[Number(c)] || c;
  const n = sansPrefixe(categorie);
  if (!/^[IVX]+$/.test(c) || !/^\d+$/.test(n)) return null;
  const r = cats.find((x) => new RegExp(`-${c}\\.${Number(n)}$`, 'i').test(x.Code));
  return r ? r.Code.toUpperCase() : null;
}

/** Convertit une ligne en employé à enregistrer ; renvoie { d, erreurs }. */
function ligneEmploye(l, refs) {
  const erreurs = [];
  const d = {};
  const lire = (def, conv) => { try { return conv(valeur(l, def)); } catch (e) { erreurs.push(`${def[1]} : ${e.message}`); return null; } };
  const texte = (v) => (v == null ? '' : String(v).trim());
  for (const def of COLS_EMPLOYES) {
    const [k] = def;
    if (['DateNaissance', 'DateEmbauche', 'DateAnciennete'].includes(k)) d[k] = lire(def, T.enDate);
    else if (['SalaireBase', 'NombreEnfants', 'NombreParts', 'NombreEpouses'].includes(k)) d[k] = lire(def, T.enNombre);
    else if (['EstCadre', 'ConjointTravaille'].includes(k)) d[k] = lire(def, T.enBool);
    else d[k] = texte(valeur(l, def));
    if (def[3] && (d[k] == null || d[k] === '')) erreurs.push(`${def[1]} manquant`);
  }
  d.Matricule = d.Matricule.slice(0, 20);
  // colonnes de l'état 1024 vides ou absentes : la valeur de la fiche est conservée
  for (const k of ['Nationalite', 'TypePiece', 'NombreEpouses']) if (d[k] == null || d[k] === '') d[k] = undefined;
  if (d.TypePiece) d.TypePiece = /^cni$|identit/i.test(d.TypePiece) ? "CARTE NATIONALE D'IDENTITE" : d.TypePiece.toUpperCase();
  if (d.Sexe) { const s = d.Sexe.toUpperCase()[0]; d.Sexe = s === 'M' || s === 'H' ? 'M' : s === 'F' ? 'F' : ''; }
  d.SituationFamiliale = d.SituationFamiliale ? SIT[T.cle(d.SituationFamiliale)] : 'C';
  if (!d.SituationFamiliale) { erreurs.push('Situation familiale : C, M, D ou V'); d.SituationFamiliale = 'C'; }
  d.ModePaiement = d.ModePaiement ? MODE[T.cle(d.ModePaiement)] : 'VIREMENT';
  if (!d.ModePaiement) { erreurs.push('Mode de paiement : virement, espèces, chèque ou mobile'); d.ModePaiement = 'VIREMENT'; }
  d.TypeContrat = d.TypeContrat ? d.TypeContrat.toUpperCase() : 'CDI';
  if (!CONTRATS.includes(d.TypeContrat)) erreurs.push(`Type de contrat : ${CONTRATS.join(', ')}`);
  if (d.DateAnciennete && d.DateEmbauche && d.DateAnciennete > d.DateEmbauche) erreurs.push("Date d'ancienneté : ne peut pas être après la date d'embauche");
  if (d.SalaireBase != null && !(d.SalaireBase > 0)) erreurs.push('Salaire de base : doit être supérieur à 0');
  d.NombreEnfants = d.NombreEnfants == null ? 0 : Math.trunc(d.NombreEnfants);
  if (d.NombreParts == null) d.NombreParts = calcParts({ situation: d.SituationFamiliale, enfants: d.NombreEnfants, conjointTravaille: d.ConjointTravaille });
  // Catégorie et classe : par code, par libellé, ou écrites en clair (« Catégorie 3 », « Classe VII ») ;
  // une classe + une catégorie de la grille de convention (ex. SFD-VII.3) sont reconnues ensemble.
  const cats = listeRef(refs.categories); const cls = listeRef(refs.classes);
  const combine = d.Categorie && d.Echelon ? codeGrille(d.Echelon, d.Categorie, cats) : null;
  const cat = d.Categorie ? combine || resoudreRef(d.Categorie, cats) : null;
  const cl = d.Echelon ? resoudreRef(d.Echelon, cls) : null;
  if (d.Categorie && !cat) erreurs.push(`Catégorie inconnue « ${d.Categorie} »${d.Echelon ? ` (classe « ${d.Echelon} »)` : ''} : indiquez un code ou un libellé de Paramètres > Catégories${cats.some((c) => /-[IVX]+\.\d+$/i.test(c.Code)) ? ', par exemple SFD-VII.3' : ''}`);
  else if (cat) d.Categorie = cat;
  if (d.Echelon && !cl && !combine) erreurs.push(`Classe inconnue « ${d.Echelon} » (Paramètres > Classes professionnelles)`);
  d.Echelon = cl || '';
  return { d, erreurs };
}

async function analyserEmployes(db, lu) {
  const manque = colonnesManquantes(lu.colonnes, COLS_EMPLOYES);
  if (manque.length) throw new Error(`Colonnes obligatoires absentes : ${manque.join(', ')}. Téléchargez le modèle pour voir les en-têtes attendus.`);
  const cats = await repo.listCategories(db);
  const refs = { categories: cats.categories.filter((c) => c.Actif !== false && c.Actif !== 0), classes: cats.classes.filter((c) => c.Actif !== false && c.Actif !== 0) };
  const existants = new Set((await db.query('SELECT Matricule FROM paie.Employe')).map((r) => String(r.Matricule).toUpperCase()));
  const vus = new Set();
  return lu.lignes.map((l) => {
    const { d, erreurs } = ligneEmploye(l, refs);
    const m = String(d.Matricule || '').toUpperCase();
    if (m && existants.has(m)) erreurs.push('Matricule déjà utilisé dans PaieGestion');
    if (m && vus.has(m)) erreurs.push('Matricule en double dans le fichier');
    vus.add(m);
    return { ligne: l._ligne, libelle: `${d.Matricule || '?'} — ${String(d.Nom || '').toUpperCase()} ${d.Prenom || ''}`.trim(), donnees: d, erreurs };
  });
}

// ───────────────────────── Variables du mois ─────────────────────────
const COLS_VARIABLES = [
  ['Matricule', 'Matricule', [], true], ['Rubrique', 'Rubrique (code ou libellé)', ['rubrique', 'code', 'element'], false],
  ['Heures', 'Heures', ['nombredheures', 'nbheures', 'quantite'], false], ['Montant', 'Montant', ['montantfcfa'], false],
  ['Jours', 'Jours travaillés', ['jours', 'jourstravailles'], false], ['Commentaire', 'Commentaire', ['observation', 'motif'], false],
  ['Periode', 'Période (MM/AAAA)', ['periode', 'mois', 'moisdepaie'], false],
];

/** « 12/2026 », « 12-2026 », « 2026-12 », date complète → { a, m } ; null si vide. */
function enPeriode(v) {
  if (v == null || String(v).trim() === '') return null;
  const t = String(v).trim();
  let m = /^(\d{1,2})\s*[/.-]\s*(\d{4})$/.exec(t);
  if (m) return { a: Number(m[2]), m: Number(m[1]) };
  m = /^(\d{4})\s*[/.-]\s*(\d{1,2})$/.exec(t);
  if (m) return { a: Number(m[1]), m: Number(m[2]) };
  let d = null;
  try { d = T.enDate(v); } catch (e) { d = null; }
  if (d) return { a: Number(d.slice(0, 4)), m: Number(d.slice(5, 7)) };
  throw new Error(`période illisible « ${t} » (attendu MM/AAAA, ex. 12/2026)`);
}

async function analyserVariables(db, lu) {
  const manque = colonnesManquantes(lu.colonnes, COLS_VARIABLES);
  if (manque.length) throw new Error(`Colonnes obligatoires absentes : ${manque.join(', ')}. Téléchargez le modèle pour voir les en-têtes attendus.`);
  const periode = await repo.periodeOuverte(db);
  if (!periode) throw new Error("Aucune période de paie ouverte : ouvrez le mois dans « Paie mensuelle » avant d'importer ses variables.");
  const emps = new Map((await repo.listEmployes(db)).map((e) => [String(e.Matricule).toUpperCase(), e]));
  const rubs = await repo.listRubriquesSaisie(db);
  const parCode = new Map(rubs.map((r) => [String(r.Code).toUpperCase(), r]));
  const parLib = new Map(rubs.map((r) => [T.cle(r.Libelle), r]));
  const lignes = lu.lignes.map((l) => {
    const erreurs = [];
    const v = Object.fromEntries(COLS_VARIABLES.map((def) => [def[0], valeur(l, def)]));
    const e = emps.get(String(v.Matricule || '').trim().toUpperCase());
    if (!v.Matricule) erreurs.push('Matricule manquant'); else if (!e) erreurs.push(`Matricule inconnu ou employé inactif « ${v.Matricule} »`);
    const num = (k) => { try { return T.enNombre(v[k]); } catch (err) { erreurs.push(`${k} : ${err.message}`); return null; } };
    const heures = num('Heures'); const montant = num('Montant'); const jours = num('Jours');
    try {
      const pe = enPeriode(v.Periode);
      if (pe && (pe.a !== periode.Annee || pe.m !== periode.Mois)) {
        erreurs.push(`Période ${String(pe.m).padStart(2, '0')}/${pe.a} : seule la période ouverte (${String(periode.Mois).padStart(2, '0')}/${periode.Annee}) peut recevoir des variables`);
      }
    } catch (err) { erreurs.push(`Période : ${err.message}`); }
    const out = { ligne: l._ligne, erreurs, donnees: { EmployeId: e ? e.Id : null, PeriodeId: periode.Id, Commentaire: v.Commentaire ? String(v.Commentaire).slice(0, 200) : null } };
    const nom = e ? `${e.Matricule} — ${e.Nom} ${e.Prenom}` : String(v.Matricule || '?');
    if (v.Rubrique) {
      const r = parCode.get(String(v.Rubrique).trim().toUpperCase()) || parLib.get(T.cle(v.Rubrique));
      if (!r) erreurs.push(`Rubrique inconnue « ${v.Rubrique} » (code ou libellé du catalogue des rubriques)`);
      else {
        out.donnees.RubriqueId = r.Id;
        if (r.ModeCalcul === 'HEURES') {
          if (!(heures > 0 && heures <= 300)) erreurs.push(`${r.Libelle} : indiquez le nombre d'heures (colonne « Heures »)`);
          out.donnees.Quantite = heures;
          out.libelle = `${nom} · ${r.Libelle} · ${String(heures).replace('.', ',')} h`;
        } else {
          if (!(montant > 0)) erreurs.push(`${r.Libelle} : indiquez un montant supérieur à 0`);
          out.donnees.Montant = montant;
          out.libelle = `${nom} · ${r.Libelle} · ${montant} FCFA`;
        }
      }
      if (jours != null) erreurs.push('Jours travaillés : à mettre sur une ligne sans rubrique');
    } else if (jours != null) {
      if (!(jours >= 0 && jours <= 31)) erreurs.push('Jours travaillés : entre 0 et 31');
      out.donnees.JoursTravailles = jours;
      out.libelle = `${nom} · ${String(jours).replace('.', ',')} jour(s) travaillé(s)`;
    } else erreurs.push('Indiquez une rubrique (avec heures ou montant) ou des jours travaillés');
    out.libelle = out.libelle || nom;
    return out;
  });
  return { periode, lignes };
}

// ───────────────────────── Rubriques affectées sur une période ─────────────────────────
const COLS_AFFECTATIONS = [
  ['Matricule', 'Matricule', [], true], ['Rubrique', 'Rubrique (code ou libellé)', ['rubrique', 'code', 'element'], true],
  ['Montant', 'Montant mensuel', ['montant', 'montantmensuel', 'montantfcfa'], false], ['Taux', 'Taux (%)', ['taux', 'pourcentage'], false],
  ['DateDebut', 'Date de début', ['debut', 'datedebut', 'du'], true], ['DateFin', 'Date de fin', ['fin', 'datefin', 'au'], false],
  ['MontantPret', 'Montant du prêt', ['pret', 'montantpret'], false], ['DureeMois', 'Durée (mois)', ['duree', 'dureemois', 'nombredemois'], false],
];

async function analyserAffectations(db, lu) {
  const manque = colonnesManquantes(lu.colonnes, COLS_AFFECTATIONS);
  if (manque.length) throw new Error(`Colonnes obligatoires absentes : ${manque.join(', ')}. Téléchargez la maquette pour voir les en-têtes attendus.`);
  const emps = new Map((await repo.listEmployes(db)).map((e) => [String(e.Matricule).toUpperCase(), e]));
  const rubs = await repo.listRubriquesSaisie(db);
  const parCode = new Map(rubs.map((r) => [String(r.Code).toUpperCase(), r]));
  const parLib = new Map(rubs.map((r) => [T.cle(r.Libelle), r]));
  const vus = new Set();
  const lignes = lu.lignes.map((l) => {
    const erreurs = [];
    const v = Object.fromEntries(COLS_AFFECTATIONS.map((def) => [def[0], valeur(l, def)]));
    const e = emps.get(String(v.Matricule || '').trim().toUpperCase());
    if (!v.Matricule) erreurs.push('Matricule manquant'); else if (!e) erreurs.push(`Matricule inconnu ou employé inactif « ${v.Matricule} »`);
    const conv = (k, f) => { try { return f(v[k]); } catch (err) { erreurs.push(`${k} : ${err.message}`); return null; } };
    const montant = conv('Montant', T.enNombre); let taux = conv('Taux', T.enNombre);
    const debut = conv('DateDebut', T.enDate); const fin = conv('DateFin', T.enDate);
    const pret = conv('MontantPret', T.enNombre); const duree = conv('DureeMois', T.enNombre);
    const r = v.Rubrique ? parCode.get(String(v.Rubrique).trim().toUpperCase()) || parLib.get(T.cle(v.Rubrique)) : null;
    if (!v.Rubrique) erreurs.push('Rubrique manquante');
    else if (!r) erreurs.push(`Rubrique inconnue ou non saisissable « ${v.Rubrique} » (code ou libellé du catalogue des rubriques)`);
    if (!debut) erreurs.push('Date de début manquante');
    if (debut && fin && fin < debut) erreurs.push('Date de fin antérieure à la date de début');
    let detail = '';
    if (r) {
      if (r.Echelonne && r.Type === 'RETENUE') {
        if (!(pret > 0) || !(duree >= 1)) erreurs.push(`${r.Libelle} : indiquez le montant du prêt et la durée en mois`);
        detail = `prêt ${pret || 0} FCFA sur ${duree || 0} mois`;
      } else if (r.ModeCalcul === 'POURCENTAGE') {
        if (taux == null && Number(r.TauxDefaut) > 0) taux = Number(r.TauxDefaut);   // colonne vide : taux par défaut de la rubrique
        if (!(taux > 0 && taux <= 100)) erreurs.push(`${r.Libelle} : indiquez un taux entre 0 et 100 (colonne « Taux (%) », ou un taux par défaut sur la rubrique)`);
        detail = `${String(taux || 0).replace('.', ',')} %`;
      } else if (r.ModeCalcul === 'HEURES') {
        erreurs.push(`${r.Libelle} : rubrique en heures, à importer dans les variables du mois`);
      } else {
        if (!(montant > 0)) erreurs.push(`${r.Libelle} : indiquez un montant mensuel supérieur à 0`);
        detail = `${montant || 0} FCFA/mois`;
      }
      const cle = `${e ? e.Id : v.Matricule}|${r.Id}|${debut}`;
      if (vus.has(cle)) erreurs.push('Ligne en double dans le fichier (même agent, rubrique et date de début)');
      vus.add(cle);
    }
    const nom = e ? `${e.Matricule} — ${e.Nom} ${e.Prenom}` : String(v.Matricule || '?');
    const per = debut ? `du ${debut.split('-').reverse().join('/')}${fin ? ` au ${fin.split('-').reverse().join('/')}` : ' (sans fin)'}` : '';
    return {
      ligne: l._ligne, erreurs,
      libelle: [nom, r ? r.Libelle : v.Rubrique, detail, per].filter(Boolean).join(' · '),
      donnees: { EmployeId: e ? e.Id : null, RubriqueId: r ? r.Id : null, Montant: montant, Taux: taux, DateDebut: debut, DateFin: fin, MontantPret: pret, DureeMois: duree, Actif: true },
    };
  });
  return { lignes };
}

// ───────────────────────── Tableau « rubriques par agent » ─────────────────────────
// Une ligne par agent, une colonne par rubrique : « Libellé (CODE) ». Case vide = pas de changement ; 0 = retirer.
const COLS_TABLEAU_FIXES = ['matricule', 'nom', 'prenom'];

function rubriqueDeColonne(entete, rubs) {
  const m = /\(([^()]+)\)\s*$/.exec(String(entete || ''));
  const k = T.cle(entete);
  return (m && rubs.find((r) => T.cle(r.Code) === T.cle(m[1]))) || rubs.find((r) => T.cle(r.Code) === k || T.cle(r.Libelle) === k) || null;
}

async function analyserTableau(db, lu) {
  const tab = require('./tableauRubriques');
  if (!lu.colonnes.some((c) => T.cle(c) === 'matricule')) throw new Error('Colonne « Matricule » absente. Téléchargez la maquette (tableau pré-rempli) pour voir les en-têtes attendus.');
  const t = await tab.lire(db);
  const cols = []; const inconnues = [];
  for (const c of lu.colonnes) {
    const k = T.cle(c);
    if (!k || COLS_TABLEAU_FIXES.includes(k)) continue;
    const r = rubriqueDeColonne(c, t.rubriques);
    if (r) cols.push({ k, r }); else inconnues.push(c);
  }
  if (inconnues.length) throw new Error(`Colonnes non reconnues : ${inconnues.join(', ')}. Chaque colonne doit être une rubrique du catalogue (« Libellé (CODE) » comme dans la maquette), à montant ou en %.`);
  if (!cols.length) throw new Error('Aucune colonne de rubrique dans le fichier.');
  const emps = new Map(t.employes.map((e) => [String(e.Matricule).toUpperCase(), e]));
  const fmtv = (r, v) => (r.Pourcentage ? `${String(v).replace('.', ',')} %` : new Intl.NumberFormat('fr-FR').format(v));
  const vus = new Set();
  const lignes = [];
  for (const l of lu.lignes) {
    const erreurs = []; const changements = []; const textes = [];
    const mat = String(l.matricule == null ? '' : l.matricule).trim();
    const e = emps.get(mat.toUpperCase());
    if (!mat) erreurs.push('Matricule manquant'); else if (!e) erreurs.push(`Matricule inconnu ou employé inactif « ${mat} »`);
    if (e && vus.has(e.Id)) erreurs.push('Agent en double dans le fichier');
    if (e) vus.add(e.Id);
    for (const { k, r } of cols) {
      const brut = l[k];
      if (brut == null || String(brut).trim() === '') continue;
      let v;
      try { v = T.enNombre(brut); } catch (err) { erreurs.push(`${r.Libelle} : ${err.message}`); continue; }
      if (v < 0) { erreurs.push(`${r.Libelle} : valeur négative`); continue; }
      if (r.Pourcentage && v > 100) { erreurs.push(`${r.Libelle} : taux supérieur à 100 %`); continue; }
      const cur = e && t.valeurs[e.Id] ? t.valeurs[e.Id][r.Id] : undefined;
      if ((cur || 0) === v) continue;
      changements.push({ EmployeId: e ? e.Id : null, RubriqueId: r.Id, valeur: v });
      textes.push(!v ? `${r.Libelle} : retirée (${fmtv(r, cur)})` : cur ? `${r.Libelle} : ${fmtv(r, cur)} → ${fmtv(r, v)}` : `${r.Libelle} : ${fmtv(r, v)} (nouvelle)`);
    }
    if (!changements.length && !erreurs.length) continue;   // agent sans changement : rien à faire
    const nom = e ? `${e.Matricule} — ${e.Nom} ${e.Prenom}` : mat || '?';
    lignes.push({ ligne: l._ligne, erreurs, libelle: `${nom} · ${textes.join(' ; ') || 'aucun changement'}`, donnees: { dateEffet: t.date, changements } });
  }
  const periode = await repo.periodeOuverte(db);
  return { periode, lignes, dateEffet: t.date };
}

// ───────────────────────── Points d'entrée ─────────────────────────
const TYPES = {
  employes: {
    nom: 'employés',
    modele: async () => T.modeleCsv(COLS_EMPLOYES.map((c) => c[1]), [[
      'M101', 'DIOP', 'Awa', 'F', '14/03/1990', '1 234 1990 00123', '77 000 00 00', 'Dakar', '01/02/2024', '', 'CDI', '350000', '', '', 'non', 'M', '2', 'oui', '', '', '', 'Virement', 'CBAO', 'SN012 01001 000000000000 00', 'Comptable', 'Finances', 'Sénégalaise', "Carte nationale d'identité", '',
    ]]),
  },
  variables: {
    nom: 'variables du mois',
    modele: async (db) => {
      const p = db ? await repo.periodeOuverte(db).catch(() => null) : null;
      const per = p ? `${String(p.Mois).padStart(2, '0')}/${p.Annee}` : '';
      return T.modeleCsv(COLS_VARIABLES.map((c) => c[1]), [
        ['M101', 'HS_15', '6', '', '', 'Inventaire', per], ['M101', 'PRIME_EXC', '', '25000', '', 'Prime exceptionnelle', per], ['M102', '', '', '', '18', 'Arrivée le 9', per],
      ]);
    },
  },
  tableau: {
    nom: 'montants des rubriques par agent',
    /** Maquette pré-remplie avec les montants en vigueur : on la modifie dans Excel puis on la réimporte. */
    modele: async (db) => {
      const t = await require('./tableauRubriques').lire(db);
      const n = (v) => (v == null ? '' : String(v).replace('.', ','));
      return T.modeleCsv(['Matricule', 'Nom', 'Prénom', ...t.rubriques.map((r) => `${r.Libelle}${r.Pourcentage ? ' %' : ''} (${r.Code})`)],
        t.employes.map((e) => [e.Matricule, e.Nom, e.Prenom, ...t.rubriques.map((r) => n((t.valeurs[e.Id] || {})[r.Id]))]));
    },
  },
  affectations: {
    nom: 'rubriques affectées',
    modele: async () => T.modeleCsv(COLS_AFFECTATIONS.map((c) => c[1]), [
      ['M101', 'PRIME_LOG', '100000', '', '01/01/2027', '31/12/2027', '', ''],
      ['M102', 'PRIME_TRANS', '26000', '', '01/01/2027', '', '', ''],
      ['M101', 'PRET', '', '', '01/01/2027', '', '300000', '10'],
    ]),
  },
};

async function analyserType(db, type, lu) {
  if (type === 'employes') return { lignes: await analyserEmployes(db, lu) };
  if (type === 'affectations') return analyserAffectations(db, lu);
  if (type === 'tableau') return analyserTableau(db, lu);
  return analyserVariables(db, lu);
}

/** Analyse sans rien enregistrer : { total, valides, lignes: [{ ligne, libelle, erreurs }] }. */
/**
 * Un tableau « montants par agent » (Matricule + colonnes « Libellé (CODE) », sans colonne Rubrique) est reconnu
 * quel que soit l'écran d'import utilisé : il est traité comme tel au lieu d'être refusé.
 */
function typeEffectif(type, lu) {
  if (type === 'tableau') return type;
  const cles = lu.colonnes.map(T.cle);
  const tableau = cles.includes('matricule') && !cles.some((k) => k.startsWith('rubrique'))
    && lu.colonnes.some((c) => /\([A-Za-z0-9_]+\)\s*$/.test(String(c))) && !cles.includes('datedembauche');
  return tableau ? 'tableau' : type;
}

async function analyser(db, typeDemande, nomFichier, base64) {
  if (!TYPES[typeDemande]) throw new Error("Type d'import inconnu.");
  const lu = T.lireTableau(nomFichier, base64);
  if (!lu.lignes.length) throw new Error('Le fichier ne contient aucune ligne de données sous les en-têtes.');
  const type = typeEffectif(typeDemande, lu);
  const r = await analyserType(db, type, lu);
  return {
    type, periode: r.periode || null, dateEffet: r.dateEffet || null, total: r.lignes.length, valides: r.lignes.filter((l) => !l.erreurs.length).length,
    lignes: r.lignes.map(({ ligne, libelle, erreurs }) => ({ ligne, libelle, erreurs })),
  };
}

/** Enregistre les lignes valides (une à une : une erreur sur une ligne n'empêche pas les autres). */
async function importer(db, typeDemande, nomFichier, base64, user) {
  if (!TYPES[typeDemande]) throw new Error("Type d'import inconnu.");
  const lu = T.lireTableau(nomFichier, base64);
  const type = typeEffectif(typeDemande, lu);
  const r = await analyserType(db, type, lu);
  let ok = 0; const echecs = [];
  for (const l of r.lignes) {
    if (l.erreurs.length) continue;
    try {
      if (type === 'employes') await repo.saveEmploye(db, l.donnees, user);
      else if (type === 'affectations') await repo.saveEmployeRubrique(db, l.donnees, user);
      else if (type === 'tableau') {
        const r = await require('./tableauRubriques').appliquer(db, l.donnees, user);
        if (r.erreurs.length) throw new Error(r.erreurs.map((x) => `${x.rubrique} : ${x.erreur}`).join(' ; '));
      }
      else if (l.donnees.JoursTravailles != null) await repo.savePresence(db, l.donnees, user);
      else await repo.saveVariable(db, l.donnees, user);
      ok++;
    } catch (e) { echecs.push({ ligne: l.ligne, libelle: l.libelle, erreur: e.message }); }
  }
  await repo.audit(db, user, 'IMPORT', { employes: 'Employe', affectations: 'EmployeRubrique', tableau: 'EmployeRubrique' }[type] || 'VariablePaie', null, `${String(nomFichier || '').slice(0, 100)} : ${ok} ligne(s) importée(s), ${echecs.length} échec(s)`);
  return { importees: ok, ignorees: r.lignes.length - ok - echecs.length, echecs };
}

/** En-têtes de la maquette : [{ entete, obligatoire }]. */
function colonnes(type) {
  if (type === 'tableau') return [{ entete: 'Matricule', obligatoire: true }, { entete: 'Nom', obligatoire: false }, { entete: 'Prénom', obligatoire: false },
    { entete: 'une colonne par rubrique « Libellé (CODE) » : montant mensuel (ou taux %) ; case vide = inchangé ; 0 = retirer', obligatoire: false }];
  const defs = { employes: COLS_EMPLOYES, variables: COLS_VARIABLES, affectations: COLS_AFFECTATIONS }[type];
  if (!defs) throw new Error("Type d'import inconnu.");
  return defs.map((d) => ({ entete: d[1], obligatoire: !!d[3] }));
}

module.exports = { resoudreRef, codeGrille, colonnes, analyser, importer, TYPES, COLS_EMPLOYES, COLS_VARIABLES, COLS_AFFECTATIONS, ligneEmploye, enPeriode };
