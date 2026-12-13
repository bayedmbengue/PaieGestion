'use strict';
/**
 * Prêts et avances échelonnés : mensualité du mois, échéancier, remboursement anticipé, solde.
 *
 * La mensualité d'un mois dépend de ce qui reste dû au début du mois :
 *   reste = montant du prêt − retenues des bulletins des mois précédents − remboursements faits jusqu'à la fin du mois.
 *  - mois 1 à n−1 : la mensualité prévue (montant / durée, arrondie à l'unité inférieure), sans dépasser le reste ;
 *  - dernier mois de la durée : tout le reste (un mois sans bulletin, par exemple exclu, est ainsi rattrapé) ;
 *  - après un remboursement anticipé « baisse de la mensualité » : reste / mois restants, arrondi à l'unité supérieure ;
 *  - reste nul : plus aucune retenue (prêt soldé).
 * Sans remboursement anticipé ni mois sauté, le résultat est celui de rubriques.mensualitePret.
 */
const iso = (v) => (v == null ? null : String(v instanceof Date ? v.toISOString() : v).slice(0, 10));
const indexMois = (d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;   // janvier 2026 = 2026*12
const nomMois = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const libMois = (k) => `${nomMois[k % 12]} ${Math.floor(k / 12)}`;

/** Mensualité retenue au mois idx (0 = premier mois du prêt). */
function mensualite({ montant, duree, idx, reste, option }) {
  const m = Math.round(Number(montant) || 0); const d = Math.trunc(Number(duree) || 0); const r = Math.max(0, Math.round(Number(reste) || 0));
  if (!(m > 0) || !(d > 0) || idx < 0 || idx >= d || r <= 0) return 0;
  if (idx === d - 1) return r;
  if (option === 'MENSUALITE') return Math.min(r, Math.ceil(r / (d - idx)));
  return Math.min(r, Math.floor(m / d));
}

/** Total des remboursements (anticipés, solde) faits jusqu'à la date incluse, et option du dernier. */
function remboursementsJusqua(rembs, date) {
  const faits = (rembs || []).filter((x) => iso(x.DateOperation) <= date).sort((a, b) => (iso(a.DateOperation) < iso(b.DateOperation) ? -1 : 1));
  return { total: faits.reduce((s, x) => s + Number(x.Montant), 0), option: faits.length ? faits[faits.length - 1].Option_ || 'DUREE' : 'DUREE' };
}

/**
 * Échéancier complet d'un prêt : mois passés (montant réellement retenu) et mois à venir (projection).
 * pret : { MontantPret, DureeMois, DateDebut } ; retenues : [{ k: indexMois, montant }] ; rembs : remboursements.
 * k0 = mois de la période ouverte (les mois avant sont « passés »).
 */
function echeancier(pret, retenues, rembs, k0) {
  const m = Math.round(Number(pret.MontantPret)); const d = Math.trunc(Number(pret.DureeMois));
  const debut = indexMois(iso(pret.DateDebut));
  const parMois = new Map(); for (const r of retenues || []) parMois.set(r.k, (parMois.get(r.k) || 0) + Number(r.montant));
  const lignes = []; let retenu = 0;
  for (let i = 0; i < d; i++) {
    const k = debut + i;
    const fin = new Date(Date.UTC(Math.floor(k / 12), (k % 12) + 1, 0)).toISOString().slice(0, 10);
    const rb = remboursementsJusqua(rembs, fin);
    const resteDebut = Math.max(0, m - retenu - rb.total);
    let montant; let statut;
    if (k < k0) { montant = parMois.get(k) || 0; statut = montant > 0 ? 'Retenue' : (resteDebut > 0 ? 'Non retenue' : 'Soldé'); }
    else { montant = mensualite({ montant: m, duree: d, idx: i, reste: resteDebut, option: rb.option }); statut = montant > 0 ? (k === k0 ? 'Ce mois' : 'À venir') : 'Soldé'; }
    retenu += montant;
    lignes.push({ n: i + 1, k, mois: libMois(k), montant, statut, reste: Math.max(0, m - retenu - rb.total) });
  }
  const totRemb = (rembs || []).reduce((s, x) => s + Number(x.Montant), 0);
  const dejaRetenu = [...parMois.entries()].filter(([k]) => k < k0).reduce((s, [, v]) => s + v, 0);
  return { lignes, montant: m, duree: d, retenu: dejaRetenu, rembourse: totRemb, reste: Math.max(0, m - dejaRetenu - totRemb) };
}

// ───────────────────────── Base de données ─────────────────────────
const repo = new Proxy({}, { get: (_, k) => require('./repo')[k] });   // chargement différé (repo utilise aussi ce module)

async function remboursements(q, ids) {
  if (!ids.length) return [];
  try {
    return await q(`SELECT Id, EmployeRubriqueId, DateOperation, Montant, Type, Option_, Commentaire, CreeLe FROM paie.RemboursementPret
      WHERE EmployeRubriqueId IN (${ids.map(Number).join(',')}) ORDER BY DateOperation, Id`);
  } catch (e) { if (/RemboursementPret/.test(String(e.message))) return []; throw e; }
}

/** Tous les remboursements (calcul de la paie), par affectation ; [] si la migration 14 n'est pas appliquée. */
async function tousRemboursements(q) {
  try {
    const m = new Map();
    for (const x of await q('SELECT EmployeRubriqueId, DateOperation, Montant, Option_ FROM paie.RemboursementPret')) {
      const k = Number(x.EmployeRubriqueId); if (!m.has(k)) m.set(k, []); m.get(k).push(x);
    }
    return m;
  } catch (e) { if (/RemboursementPret/.test(String(e.message))) return new Map(); throw e; }
}

/** Retenues de prêt sur les bulletins des mois ANTÉRIEURS à la période (k < kPeriode), par affectation. */
async function retenuesAnterieures(q, annee, mois) {
  const rows = await q(`SELECT er.Id, ISNULL(SUM(l.MontantRetenue), 0) AS r
    FROM paie.EmployeRubrique er
    JOIN paie.BulletinPaie b ON b.EmployeId = er.EmployeId
    JOIN paie.PeriodePaie pp ON pp.Id = b.PeriodeId
    JOIN paie.LigneBulletin l ON l.BulletinId = b.Id AND l.RubriqueId = er.RubriqueId
    WHERE er.MontantPret > 0 AND (pp.Annee * 12 + pp.Mois) < (@a * 12 + @m)
      AND (pp.Annee * 12 + pp.Mois) >= (YEAR(er.DateDebut) * 12 + MONTH(er.DateDebut))
    GROUP BY er.Id`, { a: annee, m: mois });
  return new Map(rows.map((x) => [Number(x.Id), Number(x.r)]));
}

async function chargerPret(db, id) {
  const p = (await db.query(`SELECT er.Id, er.EmployeId, er.RubriqueId, er.MontantPret, er.DureeMois, er.Montant, er.DateDebut, er.DateFin, er.Actif,
      e.Matricule, e.Nom, e.Prenom, r.Libelle AS Rubrique
    FROM paie.EmployeRubrique er JOIN paie.Employe e ON e.Id = er.EmployeId JOIN paie.Rubrique r ON r.Id = er.RubriqueId
    WHERE er.Id = @id AND er.MontantPret > 0`, { id: Number(id) }))[0];
  if (!p) throw new Error('Prêt introuvable.');
  return p;
}

/** Échéancier d'un prêt (affectation) à la date du jour, avec la liste de ses remboursements. */
async function detail(db, id) {
  const p = await chargerPret(db, id);
  const ret = await db.query(`SELECT pp.Annee, pp.Mois, SUM(l.MontantRetenue) AS m
    FROM paie.LigneBulletin l JOIN paie.BulletinPaie b ON b.Id = l.BulletinId JOIN paie.PeriodePaie pp ON pp.Id = b.PeriodeId
    WHERE b.EmployeId = @e AND l.RubriqueId = @r AND (pp.Annee * 12 + pp.Mois) >= (YEAR(CAST(@d AS DATE)) * 12 + MONTH(CAST(@d AS DATE)))
    GROUP BY pp.Annee, pp.Mois`, { e: p.EmployeId, r: p.RubriqueId, d: iso(p.DateDebut) });
  const rembs = await remboursements((t, x) => db.query(t, x), [p.Id]);
  const ouverte = await repo.periodeOuverte(db);
  const k0 = ouverte ? Number(ouverte.Annee) * 12 + Number(ouverte.Mois) - 1 : indexMois(new Date().toISOString().slice(0, 10));
  const e = echeancier(p, ret.map((x) => ({ k: Number(x.Annee) * 12 + Number(x.Mois) - 1, montant: x.m })), rembs, k0);
  return { pret: { ...p, DateDebut: iso(p.DateDebut), DateFin: iso(p.DateFin) }, ...e, remboursements: rembs, moisOuvert: libMois(k0) };
}

/**
 * Remboursement anticipé (partiel) ou solde du prêt, payé directement par l'agent (hors bulletin).
 * option : DUREE (même mensualité, le prêt finit plus tôt) ou MENSUALITE (même fin, mensualités plus basses).
 * La date doit tomber dans la période ouverte ou après : les bulletins déjà clôturés ne changent pas.
 */
async function rembourser(db, { id, type, montant, date, option, commentaire }, user) {
  const p = await chargerPret(db, id);
  const ouverte = await repo.periodeOuverte(db);
  const d = iso(date);
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error("Indiquez la date de l'opération.");
  if (ouverte && d < `${ouverte.Annee}-${String(ouverte.Mois).padStart(2, '0')}-01`) {
    throw new Error(`La date doit être dans la période ouverte (${libMois(Number(ouverte.Annee) * 12 + Number(ouverte.Mois) - 1)}) ou après : les mois clôturés ne changent pas.`);
  }
  const det = await detail(db, id);
  if (det.reste <= 0) throw new Error('Ce prêt est déjà soldé.');
  const t = type === 'SOLDE' ? 'SOLDE' : 'ANTICIPE';
  const opt = option === 'MENSUALITE' ? 'MENSUALITE' : 'DUREE';
  const mt = t === 'SOLDE' ? det.reste : Math.round(Number(montant));
  if (!(mt > 0)) throw new Error('Indiquez un montant supérieur à 0.');
  if (t === 'ANTICIPE' && mt >= det.reste) throw new Error(`Le montant couvre tout le reste dû (${det.reste} FCFA) : utilisez « Solder le prêt ».`);
  await db.query(`INSERT INTO paie.RemboursementPret (EmployeRubriqueId, DateOperation, Montant, Type, Option_, Commentaire, UtilisateurId)
    VALUES (@id, @d, @m, @t, @o, @c, @u)`, { id: p.Id, d, m: mt, t, o: opt, c: commentaire ? String(commentaire).slice(0, 200) : null, u: user ? user.id : null });
  await repo.audit(db, user, t === 'SOLDE' ? 'SOLDE_PRET' : 'REMBOURSEMENT_PRET', 'EmployeRubrique', p.Id,
    `${p.Matricule} ${p.Nom} : ${t === 'SOLDE' ? 'solde' : 'remboursement anticipé'} de ${mt} FCFA le ${d}${t === 'ANTICIPE' ? ` (${opt === 'DUREE' ? 'durée raccourcie' : 'mensualité réduite'})` : ''}`);
  return detail(db, id);
}

/** Annule un remboursement saisi par erreur (s'il n'est pas dans un mois clôturé). */
async function annulerRemboursement(db, rembId, user) {
  const r = (await db.query('SELECT Id, EmployeRubriqueId, DateOperation, Montant FROM paie.RemboursementPret WHERE Id = @id', { id: Number(rembId) }))[0];
  if (!r) throw new Error('Remboursement introuvable.');
  const ouverte = await repo.periodeOuverte(db);
  if (ouverte && iso(r.DateOperation) < `${ouverte.Annee}-${String(ouverte.Mois).padStart(2, '0')}-01`) throw new Error('Ce remboursement concerne un mois clôturé : il ne peut plus être annulé.');
  await db.query('DELETE FROM paie.RemboursementPret WHERE Id = @id', { id: r.Id });
  await repo.audit(db, user, 'SUPPRESSION', 'RemboursementPret', r.Id, `remboursement de ${r.Montant} FCFA du ${iso(r.DateOperation)} annulé`);
  return detail(db, r.EmployeRubriqueId);
}

module.exports = { tousRemboursements, mensualite, echeancier, remboursementsJusqua, remboursements, retenuesAnterieures, detail, rembourser, annulerRemboursement, indexMois };
