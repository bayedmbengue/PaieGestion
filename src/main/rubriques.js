'use strict';
/**
 * Logique pure du module « Rubriques de paie » :
 *  - calcul du montant d'une ligne selon son mode de calcul (FIXE, POURCENTAGE, VARIABLE, AUTO) ;
 *  - calcul des 3 assiettes distinctes (IR, cotisations IPRES/CSS/IPM, CFCE/TRIMF) avec plafonds d'exonération.
 */

const MODES_CALCUL = ['FIXE', 'POURCENTAGE', 'VARIABLE', 'AUTO', 'HEURES'];
const MODES_SAISIE = ['FIXE', 'POURCENTAGE', 'VARIABLE', 'HEURES'];

/** Résout le montant mensuel (FCFA) d'une ligne selon son mode de calcul. */
function montantLigne(ligne, salaireBase = 0, tauxHoraire = 0) {
  // Heures supplémentaires : nombre d'heures x taux horaire x (1 + majoration)
  if (ligne.ModeCalcul === 'HEURES') {
    const q = Number(ligne.Quantite) || 0;
    if (q > 0 && tauxHoraire > 0) return Math.round(q * tauxHoraire * (1 + (Number(ligne.Majoration) || 0) / 100));
  }
  const mt = ligne.Montant != null && ligne.Montant !== '' ? Number(ligne.Montant) : 0;
  const taux = ligne.Taux != null && ligne.Taux !== '' ? Number(ligne.Taux) : 0;
  if (ligne.ModeCalcul === 'POURCENTAGE' && taux !== 0 && !mt) {
    return Math.round(Number(salaireBase || 0) * taux / 100);
  }
  return Number.isFinite(mt) ? mt : 0;
}

/** Plafond d'exonération mensuel d'un gain : colonne PlafondExoneration de la rubrique (avec repli sur ParametreLegal EXO_<CODE>). */
function plafondExoneration(ligne, params) {
  if (ligne.PlafondExoneration !== undefined && ligne.PlafondExoneration !== null && ligne.PlafondExoneration !== '') {
    const n = Number(ligne.PlafondExoneration);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  if (params && typeof params.has === 'function' && ligne.Code && params.has(`EXO_${ligne.Code}`)) {
    const n = Number(params.get(`EXO_${ligne.Code}`));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return 0;
}

/** Part soumise d'un gain après déduction du plafond d'exonération mensuel (un gain négatif comme une absence réduit intégralement l'assiette). */
function partSoumise(montant, plafond) {
  if (montant < 0) return montant;
  if (plafond > 0) return Math.max(0, montant - Math.min(montant, plafond));
  return montant;
}

/**
 * Mensualité n° `idx` (0 = premier mois) d'un prêt de `montant` FCFA remboursé en `duree` mois :
 * la part entière chaque mois, le reliquat d'arrondi sur la dernière échéance. 0 hors de la durée du prêt.
 */
function mensualitePret(montant, duree, idx) {
  const m = Math.round(Number(montant) || 0);
  const d = Math.trunc(Number(duree) || 0);
  if (!(m > 0) || !(d > 0) || idx < 0 || idx >= d) return 0;
  const base = Math.floor(m / d);
  return idx === d - 1 ? m - base * (d - 1) : base;
}

/**
 * Calcule les montants résolus et les assiettes (brut, brutImposable/IR, brutCotisable/IPRES-CSS-IPM, brutCfceTrimf/CFCE-TRIMF, autresRetenues)
 * à partir des indicateurs propres à chaque rubrique.
 */
function calculerAssiettes(lignes, salaireBase = 0, params = null, opts = {}) {
  // Jours travaillés du mois (null = mois complet) : les gains « proratisés » sont multipliés par jours / jours de référence (26).
  const ref = params && typeof params.has === 'function' && params.has('JOURS_REFERENCE_MOIS') ? Number(params.get('JOURS_REFERENCE_MOIS')) : 26;
  const jours = opts && opts.jours != null && Number(opts.jours) >= 0 && ref > 0 && Number(opts.jours) !== ref ? Number(opts.jours) : null;
  // Taux horaire = salaire de base / heures mensuelles du contrat (173,33 h par défaut)
  const heures = opts && Number(opts.heuresMensuelles) > 0 ? Number(opts.heuresMensuelles) : 173.33;
  const tauxHoraire = Number(salaireBase || 0) / heures;
  const resolved = lignes.map((l) => {
    const m = montantLigne(l, salaireBase, tauxHoraire);
    if (l.ModeCalcul === 'HEURES' && Number(l.Quantite) > 0) {
      // bulletin : libellé avec le nombre d'heures, base = taux horaire, taux = majoration (jamais proratisé)
      const q = String(Math.round(Number(l.Quantite) * 100) / 100).replace('.', ',');
      return { ...l, Montant: m, Libelle: `${l.Libelle} (${q} h)`, BaseCalculee: Math.round(tauxHoraire), TauxCalcule: Number(l.Majoration) || 0 };
    }
    const isPct = l.ModeCalcul === 'POURCENTAGE' && l.Taux != null && Number(l.Taux) !== 0 && !(l.Montant != null && Number(l.Montant) !== 0);
    if (jours != null && l.Type === 'GAIN' && l.ProrataJours) {
      // bulletin : base = montant plein du mois, taux = jours travaillés, gain = montant proratisé
      return { ...l, Montant: Math.round(m * jours / ref), BaseCalculee: m, TauxCalcule: jours };
    }
    return {
      ...l,
      Montant: m,
      // une ligne automatique peut fournir sa propre base et son taux (ex. prime d'ancienneté : grille x taux)
      BaseCalculee: l.BaseCalculee != null ? l.BaseCalculee : isPct ? Number(salaireBase || 0) : null,
      TauxCalcule: l.TauxCalcule != null ? l.TauxCalcule : isPct ? Number(l.Taux) : null,
    };
  });

  const gains = resolved.filter((l) => l.Type === 'GAIN');
  const retenues = resolved.filter((l) => l.Type === 'RETENUE');

  let brut = 0;
  let brutImposable = 0;
  let brutCotisable = 0;
  let brutCfceTrimf = 0;

  for (const g of gains) {
    const m = Number(g.Montant);
    brut += m;
    const soumis = partSoumise(m, plafondExoneration(g, params));
    const sIr = !!g.Imposable;
    const sCotis = g.SoumisCotisation !== undefined ? !!g.SoumisCotisation : sIr;
    const sCfce = g.SoumisCfceTrimf !== undefined ? !!g.SoumisCfceTrimf : sIr;
    if (sIr) brutImposable += soumis;
    if (sCotis) brutCotisable += soumis;
    if (sCfce) brutCfceTrimf += soumis;
  }

  const autresRetenues = retenues.reduce((s, r) => s + Number(r.Montant), 0);
  // Retenue « sur le brut imposable » : elle est déduite AVANT l'impôt (elle réduit la base de l'IR) ;
  // retenue « sur le net après impôt » (défaut) : elle n'est déduite que du net à payer.
  const retenuesAvantImpot = retenues.filter((r) => r.BaseRetenue === 'BRUT_IMPOSABLE').reduce((s, r) => s + Number(r.Montant), 0);
  brutImposable -= retenuesAvantImpot;

  return {
    gains,
    retenues,
    brut,
    brutImposable: Math.max(0, brutImposable),
    brutCotisable: Math.max(0, brutCotisable),
    brutCfceTrimf: Math.max(0, brutCfceTrimf),
    autresRetenues,
    retenuesAvantImpot,
  };
}

/**
 * Une rubrique n'est utilisée qu'UNE fois par mois : si une variable du mois existe pour une rubrique déjà affectée à
 * l'employé, la variable REMPLACE le montant affecté (une seule ligne). Plusieurs variables d'une même rubrique
 * (anciennes saisies) sont additionnées en une seule ligne.
 */
function fusionnerVariables(lignes) {
  const vars = new Map();
  for (const l of lignes) {
    if (!l.EstVariable) continue;
    const v = vars.get(l.RubriqueId);
    if (v) {
      v.Montant = Number(v.Montant || 0) + Number(l.Montant || 0);
      if (l.Quantite != null) v.Quantite = Number(v.Quantite || 0) + Number(l.Quantite);
    }
    else vars.set(l.RubriqueId, { ...l });
  }
  if (!vars.size) return lignes;
  const out = [];
  const placees = new Set();
  for (const l of lignes) {
    if (!vars.has(l.RubriqueId)) { out.push(l); continue; }
    if (placees.has(l.RubriqueId)) continue;
    placees.add(l.RubriqueId);
    out.push(vars.get(l.RubriqueId));
  }
  return out;
}

module.exports = { fusionnerVariables, MODES_CALCUL, MODES_SAISIE, BASES_RETENUE: ['NET_APRES_IMPOT', 'BRUT_IMPOSABLE'], mensualitePret, montantLigne, plafondExoneration, partSoumise, calculerAssiettes };
