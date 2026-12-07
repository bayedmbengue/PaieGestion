'use strict';
/**
 * Conventions collectives : règles datées (JSON) et grilles de salaires, choisies au niveau de l'entreprise.
 * Les calculs lisent toujours la règle EN VIGUEUR à la date considérée : une révision de convention n'affecte pas les mois
 * antérieurs. Ce module contient aussi les calculs purs qui en découlent (taux de prime d'ancienneté, ancienneté).
 */
const TYPES = {
  ANCIENNETE: "Prime d'ancienneté", CONGE: 'Congés payés', LICENCIEMENT: 'Indemnité de licenciement',
  RETRAITE: 'Départ à la retraite', PREAVIS: 'Préavis', DECES: 'Décès du travailleur',
};

const iso = (v) => (v instanceof Date ? v.toISOString() : String(v || '')).slice(0, 10);

/** Années complètes d'ancienneté entre `depuis` et `au` (AAAA-MM-JJ). */
function anneesCompletes(depuis, au) {
  const a = iso(depuis); const b = iso(au);
  if (!a || !b || b < a) return 0;
  let n = Number(b.slice(0, 4)) - Number(a.slice(0, 4));
  if (b.slice(5) < a.slice(5)) n--;
  return Math.max(0, n);
}

/**
 * Taux (%) de prime d'ancienneté pour `annees` années complètes.
 * Mode CUMUL : tauxDebut à « debutAnnees » ans, puis chaque année y > debutAnnees ajoute les points du palier en vigueur
 *   (palier = { deAnnee, points } : points ajoutés pour chaque année à partir de « deAnnee »).
 * Mode TAUX_X_ANNEES : taux = points du palier de l'année atteinte x années.
 * plafondAnnees : au-delà, l'ancienneté n'augmente plus le taux.
 */
function tauxAnciennete(regle, annees) {
  if (!regle) return 0;
  const debut = Number(regle.debutAnnees) || 0;
  let n = Math.floor(Number(annees) || 0);
  if (n < debut) return 0;
  if (Number(regle.plafondAnnees) > 0) n = Math.min(n, Number(regle.plafondAnnees));
  const paliers = (regle.paliers || []).map((p) => ({ de: Number(p.deAnnee), pts: Number(p.points) })).sort((x, y) => x.de - y.de);
  const pointsAn = (y) => { let pts = 0; for (const p of paliers) if (y >= p.de) pts = p.pts; return pts; };
  if (regle.mode === 'TAUX_X_ANNEES') return Math.round(pointsAn(n) * n * 100) / 100;
  let t = Number(regle.tauxDebut) || 0;
  for (let y = debut + 1; y <= n; y++) t += pointsAn(y);
  return Math.round(t * 100) / 100;
}

/** Jours de congé supplémentaires dus à l'ancienneté (le plus élevé des seuils atteints). */
function joursSupplementairesAnciennete(regle, annees) {
  let j = 0;
  for (const s of (regle && regle.supplementsAnciennete) || []) if (annees >= Number(s.apresAnnees)) j = Math.max(j, Number(s.jours));
  return j;
}

/** Contrôle d'une règle avant enregistrement (structure minimale selon son type). */
function validerRegle(type, valeur) {
  if (!TYPES[type]) throw new Error('Type de règle inconnu.');
  let v;
  try { v = typeof valeur === 'string' ? JSON.parse(valeur) : valeur; } catch (e) { throw new Error(`Règle illisible (JSON) : ${e.message}`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('La règle doit être un objet JSON.');
  const nombre = (x, nom) => { if (!(Number.isFinite(Number(x)) && Number(x) >= 0)) throw new Error(`${nom} : nombre positif attendu.`); };
  if (type === 'ANCIENNETE') {
    if (!['GRILLE', 'SALAIRE_BASE'].includes(v.base)) throw new Error('Prime d\'ancienneté : « base » doit valoir GRILLE ou SALAIRE_BASE.');
    if (!['CUMUL', 'TAUX_X_ANNEES'].includes(v.mode || 'CUMUL')) throw new Error('Prime d\'ancienneté : « mode » doit valoir CUMUL ou TAUX_X_ANNEES.');
    nombre(v.debutAnnees, 'debutAnnees'); nombre(v.tauxDebut || 0, 'tauxDebut');
    if (!Array.isArray(v.paliers)) throw new Error('Prime d\'ancienneté : « paliers » doit être une liste.');
    v.paliers.forEach((p) => { nombre(p.deAnnee, 'deAnnee'); nombre(p.points, 'points'); });
  }
  if (type === 'LICENCIEMENT' || type === 'RETRAITE') {
    if (!Array.isArray(v.tranches) || !v.tranches.length) throw new Error('« tranches » doit être une liste non vide.');
    v.tranches.forEach((t) => { nombre(t.pct, 'pct'); if (t.jusquA != null) nombre(t.jusquA, 'jusquA'); });
  }
  if (type === 'CONGE') nombre(v.joursParMois, 'joursParMois');
  return v;
}

/** Règle de convention résumée en une ligne lisible (fiche de validation, écran de la convention). */
function resumeRegle(type, v) {
  const pct = (x) => `${String(x).replace('.', ',')}\u00a0%`;
  if (type === 'ANCIENNETE') {
    const pal = (v.paliers || []).map((p) => `+${p.points} pt/an dès la ${p.deAnnee}e année`).join(', ');
    return `${pct(v.tauxDebut)} après ${v.debutAnnees} ans, ${pal}${v.plafondAnnees ? `, plafond ${v.plafondAnnees} ans` : ''} ; base : ${v.base === 'GRILLE' ? 'salaire de la grille de la catégorie' : 'salaire de base'}`;
  }
  if (type === 'LICENCIEMENT' || type === 'RETRAITE') {
    let prev = 0;
    const t = (v.tranches || []).map((x) => { const s = x.jusquA ? `${prev + 1}-${x.jusquA} ans : ${pct(x.pct)}` : `au-delà de ${prev} ans : ${pct(x.pct)}`; prev = x.jusquA || prev; return s; }).join(' ; ');
    const extra = type === 'RETRAITE' && v.primeMoisBrut && (v.primeMoisBrut.cadre || v.primeMoisBrut.nonCadre) ? ` + prime ${v.primeMoisBrut.cadre} mois (cadres) / ${v.primeMoisBrut.nonCadre} mois (non-cadres)` : '';
    const eco = type === 'LICENCIEMENT' && v.economiqueMoisBrut ? ` ; économique : + ${v.economiqueMoisBrut} mois de brut` : '';
    return `${t} du salaire moyen des 12 derniers mois, par année${extra}${eco}`;
  }
  if (type === 'CONGE') return `${v.joursParMois}\u00a0j ouvrables/mois${(v.supplementsAnciennete || []).length ? ' ; + ' + v.supplementsAnciennete.map((s) => `${s.jours}\u00a0j après ${s.apresAnnees}\u00a0ans`).join(', ') : ''}`;
  if (type === 'PREAVIS') return `${v.nonCadreMois} mois (non-cadres), ${v.cadreMois} mois (cadres)`;
  if (type === 'DECES') return `indemnité égale à celle de départ à la retraite (après ${v.ancienneteMinAnnees} an) + ${v.fraisFunerairesMoisBrut} mois de brut (frais funéraires)`;
  return JSON.stringify(v);
}

// ───────────────────────── Accès à la base ─────────────────────────
/** Convention de l'entreprise et ses règles en vigueur à `date`. run(sql, params). */
async function enVigueur(run, date) {
  const ent = (await run('SELECT ConventionCode, PrimeAncienneteAuto FROM paie.Entreprise WHERE Id = 1'))[0] || {};
  if (!ent.ConventionCode) return { convention: null, regles: {}, primeAncienneteAuto: false };
  const conv = (await run('SELECT Id, Code, Libelle FROM paie.Convention WHERE Code = @c', { c: ent.ConventionCode }))[0];
  if (!conv) return { convention: null, regles: {}, primeAncienneteAuto: false };
  const rows = await run(`SELECT Type, Valeur, DateDebut, Source, Verifie FROM paie.RegleConvention
    WHERE ConventionId = @id AND DateDebut <= @d AND (DateFin IS NULL OR DateFin >= @d) ORDER BY DateDebut`, { id: conv.Id, d: date });
  const regles = {};   // tri par date : si deux versions se chevauchent, la plus récente l'emporte
  for (const r of rows) {
    try { regles[r.Type] = { ...JSON.parse(r.Valeur), _source: r.Source, _depuis: iso(r.DateDebut), _verifie: !!r.Verifie }; } catch (e) { /* règle illisible : ignorée */ }
  }
  // Base de calcul choisie par l'entreprise : elle s'applique à toutes les versions de la règle
  const baseEnt = await baseAnciennete(run);
  if (baseEnt && regles.ANCIENNETE) regles.ANCIENNETE.base = baseEnt;
  return { convention: conv, regles, primeAncienneteAuto: !!ent.PrimeAncienneteAuto };
}

/** Base de la prime d'ancienneté choisie par l'entreprise (GRILLE, SALAIRE_BASE) ou null = celle de la règle. */
async function baseAnciennete(run) {
  try {
    const b = ((await run('SELECT PrimeAncienneteBase FROM paie.Entreprise WHERE Id = 1'))[0] || {}).PrimeAncienneteBase;
    return b === 'GRILLE' || b === 'SALAIRE_BASE' ? b : null;
  } catch (e) { return null; }   // migration 11 absente
}

/** Montants de la grille en vigueur à `date` pour une convention : Map code catégorie → montant. */
async function grille(run, conventionId, date) {
  const rows = await run(`SELECT CategorieCode, Montant FROM paie.GrilleSalaire
    WHERE ConventionId = @id AND DateDebut <= @d AND (DateFin IS NULL OR DateFin >= @d) ORDER BY DateDebut`, { id: conventionId, d: date });
  return new Map(rows.map((r) => [String(r.CategorieCode).toUpperCase(), Number(r.Montant)]));
}

/** Pour l'écran : conventions, règles (toutes versions), grille complète, choix de l'entreprise. */
async function detail(db) {
  const ent = (await db.query('SELECT ConventionCode, PrimeAncienneteAuto FROM paie.Entreprise WHERE Id = 1'))[0] || {};
  const conventions = await db.query('SELECT Id, Code, Libelle, Secteur, Reference FROM paie.Convention WHERE Actif = 1 ORDER BY Libelle');
  const conv = conventions.find((c) => c.Code === ent.ConventionCode) || null;
  const baseEnt = await baseAnciennete((t, x) => db.query(t, x));
  const regles = conv ? (await db.query(`SELECT Id, Type, Valeur, DateDebut, DateFin, Source, Verifie FROM paie.RegleConvention
    WHERE ConventionId = @id ORDER BY Type, DateDebut DESC`, { id: conv.Id })).map((r) => {
    const v = JSON.parse(r.Valeur);
    const eff = r.Type === 'ANCIENNETE' && baseEnt ? { ...v, base: baseEnt } : v;   // affichage de la base réellement appliquée
    return { ...r, Valeur: v, Resume: resumeRegle(r.Type, eff) };
  }) : [];
  const grilles = conv ? await db.query(`SELECT g.Id, g.CategorieCode, c.Libelle, g.Montant, g.DateDebut, g.DateFin, g.Source
    FROM paie.GrilleSalaire g LEFT JOIN paie.Categorie c ON c.Code = g.CategorieCode WHERE g.ConventionId = @id ORDER BY g.DateDebut DESC, g.CategorieCode`, { id: conv.Id }) : [];
  return { conventions, conventionCode: ent.ConventionCode || null, primeAncienneteAuto: !!ent.PrimeAncienneteAuto, primeAncienneteBase: baseEnt, regles, grilles, types: TYPES };
}

async function choisir(db, { conventionCode, primeAncienneteAuto, primeAncienneteBase }, user, audit) {
  const code = conventionCode ? String(conventionCode) : null;
  if (code && !(await db.query('SELECT 1 AS x FROM paie.Convention WHERE Code = @c AND Actif = 1', { c: code })).length) throw new Error('Convention inconnue.');
  await db.query('UPDATE paie.Entreprise SET ConventionCode = @c, PrimeAncienneteAuto = @a WHERE Id = 1', { c: code, a: code && primeAncienneteAuto ? 1 : 0 });
  if (primeAncienneteBase !== undefined) {
    const b = ['GRILLE', 'SALAIRE_BASE'].includes(primeAncienneteBase) ? primeAncienneteBase : null;
    await db.query('UPDATE paie.Entreprise SET PrimeAncienneteBase = @b WHERE Id = 1', { b });
  }
  await audit(db, user, 'MODIFICATION', 'Convention', null, `${code || 'aucune'} ; prime d'ancienneté automatique : ${code && primeAncienneteAuto ? 'oui' : 'non'}${primeAncienneteBase ? ` ; base : ${primeAncienneteBase === 'SALAIRE_BASE' ? 'salaire de base' : 'grille'}` : ''}`);
}

/** Nouvelle version d'une règle à partir d'une date : la version en cours se termine la veille. */
async function enregistrerRegle(db, { type, valeur, dateDebut, source }, user, audit) {
  const v = validerRegle(type, valeur);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(dateDebut || '')) ? dateDebut : null;
  if (!d) throw new Error("Indiquez la date d'effet de la règle.");
  const ent = (await db.query('SELECT ConventionCode FROM paie.Entreprise WHERE Id = 1'))[0];
  const conv = ent && (await db.query('SELECT Id FROM paie.Convention WHERE Code = @c', { c: ent.ConventionCode }))[0];
  if (!conv) throw new Error("Choisissez d'abord la convention de l'entreprise.");
  await db.tx(async (run) => {
    const cur = (await run(`SELECT TOP 1 Id, DateDebut FROM paie.RegleConvention WHERE ConventionId=@c AND Type=@t AND DateFin IS NULL ORDER BY DateDebut DESC`, { c: conv.Id, t: type }))[0];
    if (cur && iso(cur.DateDebut) >= d) throw new Error(`La date d'effet doit être postérieure à celle de la règle en vigueur (${iso(cur.DateDebut).split('-').reverse().join('/')}).`);
    if (cur) await run("UPDATE paie.RegleConvention SET DateFin = DATEADD(DAY, -1, CAST(@d AS DATE)) WHERE Id = @id", { d, id: cur.Id });
    await run('INSERT INTO paie.RegleConvention (ConventionId, Type, Valeur, DateDebut, Source, Verifie) VALUES (@c, @t, @v, @d, @s, 0)',
      { c: conv.Id, t: type, v: JSON.stringify(v), d, s: String(source || '').trim().slice(0, 300) || null });
  });
  await audit(db, user, 'MODIFICATION', 'RegleConvention', conv.Id, `${type} à partir du ${d}`);
}

async function marquerVerifiee(db, id, verifie, user, audit) {
  await db.query('UPDATE paie.RegleConvention SET Verifie = @v WHERE Id = @id', { v: verifie ? 1 : 0, id });
  await audit(db, user, 'MODIFICATION', 'RegleConvention', id, verifie ? 'vérifiée' : 'à vérifier');
}

/** Nouvelle grille à partir d'une date : { dateDebut, source, montants: { code: montant } }. Met aussi à jour le minimum des catégories. */
async function enregistrerGrille(db, { dateDebut, source, montants }, user, audit) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(dateDebut || '')) ? dateDebut : null;
  if (!d) throw new Error("Indiquez la date d'effet de la grille.");
  const lignes = Object.entries(montants || {}).map(([c, m]) => [String(c).toUpperCase(), Math.round(Number(m) * 100) / 100]).filter(([, m]) => m > 0);
  if (!lignes.length) throw new Error('Indiquez au moins un montant.');
  const ent = (await db.query('SELECT ConventionCode FROM paie.Entreprise WHERE Id = 1'))[0];
  const conv = ent && (await db.query('SELECT Id FROM paie.Convention WHERE Code = @c', { c: ent.ConventionCode }))[0];
  if (!conv) throw new Error("Choisissez d'abord la convention de l'entreprise.");
  await db.tx(async (run) => {
    for (const [code, m] of lignes) {
      const cur = (await run('SELECT TOP 1 Id, DateDebut FROM paie.GrilleSalaire WHERE ConventionId=@c AND CategorieCode=@k AND DateFin IS NULL ORDER BY DateDebut DESC', { c: conv.Id, k: code }))[0];
      if (cur && iso(cur.DateDebut) >= d) throw new Error(`Catégorie ${code} : une grille existe déjà à partir du ${iso(cur.DateDebut).split('-').reverse().join('/')}. La date d'effet doit être postérieure ; si cette grille a été saisie par erreur, supprimez-la d'abord (« Supprimer cette grille »).`);
      if (cur) await run('UPDATE paie.GrilleSalaire SET DateFin = DATEADD(DAY, -1, CAST(@d AS DATE)) WHERE Id = @id', { d, id: cur.Id });
      await run('INSERT INTO paie.GrilleSalaire (ConventionId, CategorieCode, Montant, DateDebut, Source) VALUES (@c, @k, @m, @d, @s)',
        { c: conv.Id, k: code, m, d, s: String(source || '').trim().slice(0, 200) || null });
      if (d <= new Date().toISOString().slice(0, 10)) await run('UPDATE paie.Categorie SET SalaireMinimum = @m WHERE Code = @k', { m, k: code });
    }
  });
  await audit(db, user, 'MODIFICATION', 'GrilleSalaire', conv.Id, `${lignes.length} catégorie(s) à partir du ${d}`);
}

/** Convention choisie par l'entreprise (ou erreur). */
async function conventionChoisie(db) {
  const ent = (await db.query('SELECT ConventionCode FROM paie.Entreprise WHERE Id = 1'))[0];
  const conv = ent && (await db.query('SELECT Id FROM paie.Convention WHERE Code = @c', { c: ent.ConventionCode }))[0];
  if (!conv) throw new Error("Choisissez d'abord la convention de l'entreprise.");
  return conv;
}

/**
 * Supprime la grille la plus récente (saisie par erreur) : la grille précédente redevient en vigueur.
 * Les bulletins déjà calculés ne changent pas ; recalculez les mois ouverts concernés.
 */
async function supprimerGrille(db, { dateDebut }, user, audit) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(dateDebut || '')) ? dateDebut : null;
  if (!d) throw new Error('Grille introuvable.');
  const conv = await conventionChoisie(db);
  const der = (await db.query('SELECT MAX(DateDebut) AS d FROM paie.GrilleSalaire WHERE ConventionId = @c', { c: conv.Id }))[0];
  if (!der || iso(der.d) !== d) throw new Error('Seule la grille la plus récente peut être supprimée.');
  const n = Number((await db.query('SELECT COUNT(DISTINCT DateDebut) AS n FROM paie.GrilleSalaire WHERE ConventionId = @c', { c: conv.Id }))[0].n);
  if (n < 2) throw new Error("C'est la seule grille de la convention : elle ne peut pas être supprimée.");
  await db.tx(async (run) => {
    const codes = (await run('SELECT CategorieCode FROM paie.GrilleSalaire WHERE ConventionId = @c AND DateDebut = @d', { c: conv.Id, d })).map((r) => r.CategorieCode);
    await run('DELETE FROM paie.GrilleSalaire WHERE ConventionId = @c AND DateDebut = @d', { c: conv.Id, d });
    for (const k of codes) {
      const prev = (await run('SELECT TOP 1 Id, Montant FROM paie.GrilleSalaire WHERE ConventionId = @c AND CategorieCode = @k ORDER BY DateDebut DESC', { c: conv.Id, k }))[0];
      if (!prev) continue;
      await run('UPDATE paie.GrilleSalaire SET DateFin = NULL WHERE Id = @id', { id: prev.Id });
      await run('UPDATE paie.Categorie SET SalaireMinimum = @m WHERE Code = @k', { m: prev.Montant, k });
    }
  });
  await audit(db, user, 'SUPPRESSION', 'GrilleSalaire', conv.Id, `grille du ${d}`);
}

/** Supprime la version la plus récente d'une règle (saisie par erreur) : la version précédente redevient en vigueur. */
async function supprimerRegle(db, id, user, audit) {
  const r = (await db.query('SELECT Id, ConventionId, Type, DateDebut FROM paie.RegleConvention WHERE Id = @id', { id }))[0];
  if (!r) throw new Error('Règle introuvable.');
  const versions = await db.query('SELECT Id, DateDebut FROM paie.RegleConvention WHERE ConventionId = @c AND Type = @t ORDER BY DateDebut DESC', { c: r.ConventionId, t: r.Type });
  if (versions[0].Id !== r.Id) throw new Error('Seule la version la plus récente peut être supprimée.');
  if (versions.length < 2) throw new Error("C'est la seule version de cette règle : modifiez-la avec « Nouvelle version ».");
  await db.tx(async (run) => {
    await run('DELETE FROM paie.RegleConvention WHERE Id = @id', { id: r.Id });
    await run('UPDATE paie.RegleConvention SET DateFin = NULL WHERE Id = @id', { id: versions[1].Id });
  });
  await audit(db, user, 'SUPPRESSION', 'RegleConvention', r.ConventionId, `${r.Type} du ${iso(r.DateDebut)}`);
}

module.exports = { supprimerGrille, supprimerRegle, TYPES, resumeRegle, anneesCompletes, tauxAnciennete, joursSupplementairesAnciennete, validerRegle, enVigueur, grille, detail, choisir, enregistrerRegle, marquerVerifiee, enregistrerGrille };
