'use strict';
/**
 * Séparation des tâches : validation de la paie par une seconde personne.
 *
 *  - La validation devient OBLIGATOIRE dès qu'il existe au moins un utilisateur actif de rôle VALIDATEUR.
 *  - Chaque calcul enregistre qui a calculé ; il annule une validation antérieure (les bulletins ont changé).
 *  - Valider : droit « valider » (VALIDATEUR ou ADMIN), jamais la personne qui a fait le dernier calcul,
 *    période ouverte, au moins un bulletin, aucun contrôle bloquant (net négatif).
 *  - Clôture et export de l'ordre de virement : refusés tant que la période n'est pas validée.
 *  - Rejeter : le validateur renvoie la paie avec un motif (tracé) ; elle doit être corrigée, recalculée puis revalidée.
 */
const controles = require('./controles');

const audit = (...a) => require('./repo').audit(...a);

async function obligatoire(db) {
  const r = (await db.query(`SELECT COUNT(*) AS n FROM paie.Utilisateur u JOIN paie.Role r ON r.Id = u.RoleId
    WHERE r.Code = N'VALIDATEUR' AND u.Actif = 1`))[0];
  return Number(r.n) > 0;
}

async function etat(db, periodeId) {
  const p = (await db.query(`SELECT p.Id, p.Annee, p.Mois, p.Cloturee, p.CalculeeLe, p.CalculeePar, p.ValideeLe, p.ValideePar,
      uc.NomComplet AS CalculeeParNom, uv.NomComplet AS ValideeParNom,
      (SELECT COUNT(*) FROM paie.BulletinPaie b WHERE b.PeriodeId = p.Id) AS NbBulletins
    FROM paie.PeriodePaie p
    LEFT JOIN paie.Utilisateur uc ON uc.Id = p.CalculeePar
    LEFT JOIN paie.Utilisateur uv ON uv.Id = p.ValideePar
    WHERE p.Id = @id`, { id: periodeId }))[0];
  if (!p) throw new Error('Période introuvable.');
  const oblig = await obligatoire(db);
  const statut = Number(p.NbBulletins) === 0 ? 'NON_CALCULEE' : p.ValideeLe ? 'VALIDEE' : 'A_VALIDER';
  return {
    periodeId: p.Id, obligatoire: oblig, statut, cloturee: !!p.Cloturee, nbBulletins: Number(p.NbBulletins),
    calculeeLe: p.CalculeeLe, calculeePar: p.CalculeePar, calculeeParNom: p.CalculeeParNom || null,
    valideeLe: p.ValideeLe, valideePar: p.ValideePar, valideeParNom: p.ValideeParNom || null,
  };
}

/** Après un calcul : qui a calculé, et la validation éventuelle est annulée. */
async function apresCalcul(db, periodeId, user) {
  const avant = (await db.query('SELECT ValideeLe FROM paie.PeriodePaie WHERE Id = @id', { id: periodeId }))[0];
  await db.query('UPDATE paie.PeriodePaie SET CalculeeLe = SYSDATETIME(), CalculeePar = @u, ValideeLe = NULL, ValideePar = NULL WHERE Id = @id',
    { id: periodeId, u: user ? user.id : null });
  if (avant && avant.ValideeLe) await audit(db, user, 'ANNULATION_VALIDATION', 'PeriodePaie', periodeId, 'nouveau calcul après validation');
}

async function valider(db, periodeId, user) {
  const e = await etat(db, periodeId);
  if (e.cloturee) throw new Error('Cette période est déjà clôturée.');
  if (!e.nbBulletins) throw new Error("Aucun bulletin à valider : la paie n'a pas encore été calculée.");
  if (e.statut === 'VALIDEE') throw new Error(`Paie déjà validée par ${e.valideeParNom || 'un validateur'}.`);
  if (user && e.calculeePar && Number(e.calculeePar) === Number(user.id)) {
    throw new Error("Vous avez calculé cette paie : sa validation doit être faite par une autre personne (séparation des tâches).");
  }
  const c = await controles.controlesPeriode(db, periodeId);
  if (c.bloquants) throw new Error(`Validation impossible : ${c.bloquants} bulletin(s) à net négatif. La paie doit être corrigée et recalculée.`);
  await db.query('UPDATE paie.PeriodePaie SET ValideeLe = SYSDATETIME(), ValideePar = @u WHERE Id = @id', { id: periodeId, u: user ? user.id : null });
  await audit(db, user, 'VALIDATION', 'PeriodePaie', periodeId, `${e.nbBulletins} bulletins${c.alertes ? `, ${c.alertes} alerte(s) acceptée(s)` : ''}`);
  return etat(db, periodeId);
}

async function rejeter(db, periodeId, motif, user) {
  const m = String(motif || '').trim();
  if (m.length < 5) throw new Error('Indiquez le motif du rejet (au moins 5 caractères) : il sera lu par la personne qui calcule la paie.');
  const e = await etat(db, periodeId);
  if (e.cloturee) throw new Error('Cette période est déjà clôturée.');
  await db.query('UPDATE paie.PeriodePaie SET ValideeLe = NULL, ValideePar = NULL WHERE Id = @id', { id: periodeId });
  await audit(db, user, 'REJET_PAIE', 'PeriodePaie', periodeId, m.slice(0, 500));
  return { ...(await etat(db, periodeId)), dernierRejet: m };
}

/** Dernier rejet non suivi d'un calcul : affiché à la personne qui calcule. */
async function dernierRejet(db, periodeId) {
  const r = (await db.query(`SELECT TOP 1 a.DateAction, a.Details, u.NomComplet FROM paie.JournalAudit a
    LEFT JOIN paie.Utilisateur u ON u.Id = a.UtilisateurId
    WHERE a.Entite = N'PeriodePaie' AND a.EntiteId = @id AND a.Action = N'REJET_PAIE'
      AND a.DateAction > ISNULL((SELECT CalculeeLe FROM paie.PeriodePaie WHERE Id = @id), '19000101')
    ORDER BY a.DateAction DESC`, { id: periodeId }))[0];
  return r ? { date: r.DateAction, motif: r.Details, par: r.NomComplet } : null;
}

/** Garde pour la clôture et l'export des virements. */
async function assertValidee(db, periodeId, action = 'clôturer') {
  const e = await etat(db, periodeId);
  if (e.obligatoire && e.statut !== 'VALIDEE') {
    throw new Error(`Impossible de ${action} : la paie doit d'abord être validée par un validateur (bouton « Valider la paie »).`);
  }
  return e;
}

module.exports = { obligatoire, etat, apresCalcul, valider, rejeter, dernierRejet, assertValidee };
