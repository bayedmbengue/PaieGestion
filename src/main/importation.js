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

/** Convertit une ligne en employé à enregistrer ; renvoie { d, erreurs }. */
function ligneEmploye(l, refs) {
  const erreurs = [];
  const d = {};
  const lire = (def, conv) => { try { return conv(valeur(l, def)); } catch (e) { erreurs.push(`${def[1]} : ${e.message}`); return null; } };
  const texte = (v) => (v == null ? '' : String(v).trim());
  for (const def of COLS_EMPLOYES) {
    const [k] = def;
    if (['DateNaissance', 'DateEmbauche'].includes(k)) d[k] = lire(def, T.enDate);
    else if (['SalaireBase', 'NombreEnfants', 'NombreParts'].includes(k)) d[k] = lire(def, T.enNombre);
    else if (['EstCadre', 'ConjointTravaille'].includes(k)) d[k] = lire(def, T.enBool);
    else d[k] = texte(valeur(l, def));
    if (def[3] && (d[k] == null || d[k] === '')) erreurs.push(`${def[1]} manquant`);
  }
  d.Matricule = d.Matricule.slice(0, 20);
  if (d.Sexe) { const s = d.Sexe.toUpperCase()[0]; d.Sexe = s === 'M' || s === 'H' ? 'M' : s === 'F' ? 'F' : ''; }
  d.SituationFamiliale = d.SituationFamiliale ? SIT[T.cle(d.SituationFamiliale)] : 'C';
  if (!d.SituationFamiliale) { erreurs.push('Situation familiale : C, M, D ou V'); d.SituationFamiliale = 'C'; }
  d.ModePaiement = d.ModePaiement ? MODE[T.cle(d.ModePaiement)] : 'VIREMENT';
  if (!d.ModePaiement) { erreurs.push('Mode de paiement : virement, espèces, chèque ou mobile'); d.ModePaiement = 'VIREMENT'; }
  d.TypeContrat = d.TypeContrat ? d.TypeContrat.toUpperCase() : 'CDI';
  if (!CONTRATS.includes(d.TypeContrat)) erreurs.push(`Type de contrat : ${CONTRATS.join(', ')}`);
  if (d.SalaireBase != null && !(d.SalaireBase > 0)) erreurs.push('Salaire de base : doit être supérieur à 0');
  d.NombreEnfants = d.NombreEnfants == null ? 0 : Math.trunc(d.NombreEnfants);
  if (d.NombreParts == null) d.NombreParts = calcParts({ situation: d.SituationFamiliale, enfants: d.NombreEnfants, conjointTravaille: d.ConjointTravaille });
  if (d.Categorie && !refs.categories.has(d.Categorie.toUpperCase())) erreurs.push(`Catégorie inconnue « ${d.Categorie} » (Paramètres > Catégories)`);
  else if (d.Categorie) d.Categorie = d.Categorie.toUpperCase();
  if (d.Echelon && !refs.classes.has(d.Echelon.toUpperCase())) erreurs.push(`Classe inconnue « ${d.Echelon} » (Paramètres > Classes professionnelles)`);
  else if (d.Echelon) d.Echelon = d.Echelon.toUpperCase();
  return { d, erreurs };
}

async function analyserEmployes(db, lu) {
  const manque = colonnesManquantes(lu.colonnes, COLS_EMPLOYES);
  if (manque.length) throw new Error(`Colonnes obligatoires absentes : ${manque.join(', ')}. Téléchargez le modèle pour voir les en-têtes attendus.`);
  const cats = await repo.listCategories(db);
  const refs = { categories: new Set(cats.categories.map((c) => String(c.Code).toUpperCase())), classes: new Set(cats.classes.map((c) => String(c.Code).toUpperCase())) };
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
];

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

// ───────────────────────── Points d'entrée ─────────────────────────
const TYPES = {
  employes: {
    nom: 'employés',
    modele: () => T.modeleCsv(COLS_EMPLOYES.map((c) => c[1]), [[
      'M101', 'DIOP', 'Awa', 'F', '14/03/1990', '1 234 1990 00123', '77 000 00 00', 'Dakar', '01/02/2024', 'CDI', '350000', '', '', 'non', 'M', '2', 'oui', '', '', '', 'Virement', 'CBAO', 'SN012 01001 000000000000 00', 'Comptable', 'Finances',
    ]]),
  },
  variables: {
    nom: 'variables du mois',
    modele: () => T.modeleCsv(COLS_VARIABLES.map((c) => c[1]), [
      ['M101', 'HS_15', '6', '', '', 'Inventaire'], ['M101', 'PRIME_EXC', '', '25000', '', 'Prime exceptionnelle'], ['M102', '', '', '', '18', 'Arrivée le 9'],
    ]),
  },
};

/** Analyse sans rien enregistrer : { total, valides, lignes: [{ ligne, libelle, erreurs }] }. */
async function analyser(db, type, nomFichier, base64) {
  if (!TYPES[type]) throw new Error("Type d'import inconnu.");
  const lu = T.lireTableau(nomFichier, base64);
  if (!lu.lignes.length) throw new Error('Le fichier ne contient aucune ligne de données sous les en-têtes.');
  const r = type === 'employes' ? { lignes: await analyserEmployes(db, lu) } : await analyserVariables(db, lu);
  return {
    type, periode: r.periode || null, total: r.lignes.length, valides: r.lignes.filter((l) => !l.erreurs.length).length,
    lignes: r.lignes.map(({ ligne, libelle, erreurs }) => ({ ligne, libelle, erreurs })),
  };
}

/** Enregistre les lignes valides (une à une : une erreur sur une ligne n'empêche pas les autres). */
async function importer(db, type, nomFichier, base64, user) {
  if (!TYPES[type]) throw new Error("Type d'import inconnu.");
  const lu = T.lireTableau(nomFichier, base64);
  const r = type === 'employes' ? { lignes: await analyserEmployes(db, lu) } : await analyserVariables(db, lu);
  let ok = 0; const echecs = [];
  for (const l of r.lignes) {
    if (l.erreurs.length) continue;
    try {
      if (type === 'employes') await repo.saveEmploye(db, l.donnees, user);
      else if (l.donnees.JoursTravailles != null) await repo.savePresence(db, l.donnees, user);
      else await repo.saveVariable(db, l.donnees, user);
      ok++;
    } catch (e) { echecs.push({ ligne: l.ligne, libelle: l.libelle, erreur: e.message }); }
  }
  await repo.audit(db, user, 'IMPORT', type === 'employes' ? 'Employe' : 'VariablePaie', null, `${String(nomFichier || '').slice(0, 100)} : ${ok} ligne(s) importée(s), ${echecs.length} échec(s)`);
  return { importees: ok, ignorees: r.lignes.length - ok - echecs.length, echecs };
}

module.exports = { analyser, importer, TYPES, COLS_EMPLOYES, COLS_VARIABLES, ligneEmploye };
