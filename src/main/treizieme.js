'use strict';
/**
 * 13ème mois : gain versé avec la paie d'un mois choisi (décembre par défaut), imposable et soumis à cotisations.
 *  - montant forfaitaire (le même pour tous), ou somme des rubriques choisies affectées à l'employé
 *    (salaire de base, prime d'ancienneté, indemnités…) ;
 *  - forfait propre à un employé : lui affecter la rubrique « 13ème mois » (fiche, affectations ou variables du mois) ;
 *  - option : au prorata du temps de présence dans l'année (embauche en cours d'année).
 */
const rubriques = require('./rubriques');

const CODE = 'TREIZIEME';
const MODES = ['RUBRIQUES', 'FORFAIT'];

/** Paramètres de l'entreprise (null si la migration 12 n'est pas appliquée). */
async function lire(run) {
  try {
    const e = (await run(`SELECT TreiziemeActif, TreiziemeMois, TreiziemeMode, TreiziemeMontant, TreiziemeRubriques, TreiziemeProrata
      FROM paie.Entreprise WHERE Id = 1`))[0];
    if (!e) return null;
    return {
      actif: !!e.TreiziemeActif, mois: Number(e.TreiziemeMois) || 12, mode: MODES.includes(e.TreiziemeMode) ? e.TreiziemeMode : 'RUBRIQUES',
      montant: e.TreiziemeMontant != null ? Number(e.TreiziemeMontant) : null,
      rubriques: String(e.TreiziemeRubriques || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean),
      prorata: !!e.TreiziemeProrata,
    };
  } catch (err) { return null; }
}

/** Fraction de l'année de présence (1 si présent toute l'année), au jour près. */
function fractionPresence(dateEmbauche, annee) {
  const d = String(dateEmbauche instanceof Date ? dateEmbauche.toISOString() : dateEmbauche || '').slice(0, 10);
  const debutAn = `${annee}-01-01`;
  if (!d || d <= debutAn) return 1;
  if (d > `${annee}-12-31`) return 0;
  const jours = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
  return jours(d, `${annee}-12-31`) / jours(debutAn, `${annee}-12-31`);
}

/**
 * Montant du 13ème mois d'un employé.
 * lignes : lignes du mois (avant proratisation des jours), salaireBase : salaire du contrat.
 * Renvoie { montant, detail } ; montant 0 si rien à verser.
 */
function calculer(cfg, { lignes, salaireBase, dateEmbauche, annee }) {
  let montant = 0; const parts = [];
  if (cfg.mode === 'FORFAIT') {
    montant = Number(cfg.montant) || 0;
    parts.push('forfait');
  } else {
    for (const code of cfg.rubriques) {
      let m = 0;
      if (code === 'SALBASE') m = Number(salaireBase) || 0;
      else for (const l of lignes) if (l.Code === code && l.Type === 'GAIN' && l.ModeCalcul !== 'HEURES') m += rubriques.montantLigne(l, salaireBase);
      if (m > 0) {
        montant += m;
        const lib = code === 'SALBASE' ? 'salaire de base' : String((lignes.find((l) => l.Code === code) || {}).Libelle || code).replace(/\s*\(.*\)\s*$/, '');
        parts.push(lib.charAt(0).toLowerCase() + lib.slice(1));
      }
    }
  }
  let fraction = 1;
  if (cfg.prorata) { fraction = fractionPresence(dateEmbauche, annee); montant *= fraction; }
  return { montant: Math.round(montant), fraction, parts };
}

/** Enregistre les paramètres (admin). */
async function enregistrer(db, d, user, audit) {
  const mois = Number(d.mois);
  if (!(mois >= 1 && mois <= 12)) throw new Error('Mois de versement invalide.');
  const mode = MODES.includes(d.mode) ? d.mode : null;
  if (!mode) throw new Error('Mode de calcul invalide.');
  const montant = d.montant === '' || d.montant == null ? null : Number(d.montant);
  const codes = (Array.isArray(d.rubriques) ? d.rubriques : String(d.rubriques || '').split(',')).map((x) => String(x).trim().toUpperCase()).filter(Boolean);
  if (d.actif && mode === 'FORFAIT' && !(montant > 0)) throw new Error('Indiquez le montant forfaitaire du 13ème mois.');
  if (d.actif && mode === 'RUBRIQUES' && !codes.length) throw new Error('Cochez au moins une rubrique qui compose le 13ème mois.');
  if (codes.includes(CODE)) throw new Error('Le 13ème mois ne peut pas se composer de lui-même.');
  await db.query(`UPDATE paie.Entreprise SET TreiziemeActif = @a, TreiziemeMois = @m, TreiziemeMode = @mo, TreiziemeMontant = @mt,
    TreiziemeRubriques = @r, TreiziemeProrata = @p WHERE Id = 1`,
  { a: d.actif ? 1 : 0, m: mois, mo: mode, mt: montant, r: codes.join(',') || null, p: d.prorata ? 1 : 0 });
  await audit(db, user, 'MODIFICATION', 'Entreprise', 1, `13ème mois : ${d.actif ? `actif, mois ${mois}, ${mode === 'FORFAIT' ? `forfait ${montant}` : codes.join('+')}${d.prorata ? ', au prorata' : ''}` : 'inactif'}`);
}

/** Paramètres + rubriques proposées pour la composition (écran). */
async function detail(db) {
  const cfg = await lire((t, x) => db.query(t, x));
  const rubs = await db.query(`SELECT Code, Libelle FROM paie.Rubrique WHERE Actif = 1 AND Type = N'GAIN' AND Code NOT IN (N'TREIZIEME', N'ABS_NR')
    AND (EstSysteme = 0 OR Code IN (N'SALBASE', N'PRIME_ANC')) ORDER BY Ordre, Id`);
  return { config: cfg, rubriques: rubs };
}

module.exports = { CODE, MODES, lire, calculer, fractionPresence, enregistrer, detail };
