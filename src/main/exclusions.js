'use strict';
/**
 * Employés exclus d'un mois de paie : ils ne perçoivent pas de salaire ce mois-là, aucun bulletin n'est calculé
 * (suspension du contrat, congé sans solde, mise à disposition…). L'exclusion vaut pour une période ; elle ne
 * se pose et ne se retire que sur la période ouverte. Le bulletin éventuellement déjà calculé est supprimé.
 */
const repo = require('./repo');

/** Exclusions d'une période (null si la migration 13 n'est pas appliquée : aucune). */
async function lister(q, periodeId) {
  try {
    return await q(`SELECT x.Id, x.EmployeId, e.Matricule, e.Nom, e.Prenom, x.Motif, x.CreeLe, u.Login AS Par
      FROM paie.ExclusionPaie x JOIN paie.Employe e ON e.Id = x.EmployeId LEFT JOIN paie.Utilisateur u ON u.Id = x.UtilisateurId
      WHERE x.PeriodeId = @p ORDER BY e.Nom, e.Prenom`, { p: Number(periodeId) });
  } catch (err) {
    if (/ExclusionPaie/.test(String(err.message))) return [];
    throw err;
  }
}

async function exclure(db, { periodeId, employeIds, motif }, user) {
  const per = Number(periodeId);
  const ids = [...new Set((employeIds || []).map(Number).filter(Boolean))];
  const m = String(motif || '').trim().slice(0, 200);
  if (!ids.length) throw new Error('Choisissez au moins un employé.');
  if (!m) throw new Error("Indiquez le motif (ex. suspension du contrat, congé sans solde).");
  await repo.assertOuverte(db, per);
  let n = 0;
  await db.tx(async (run) => {
    for (const id of ids) {
      const deja = (await run('SELECT Id FROM paie.ExclusionPaie WHERE PeriodeId = @p AND EmployeId = @e', { p: per, e: id }))[0];
      if (deja) continue;
      await run('INSERT INTO paie.ExclusionPaie (PeriodeId, EmployeId, Motif, UtilisateurId) VALUES (@p, @e, @m, @u)', { p: per, e: id, m, u: user ? user.id : null });
      await run('DELETE FROM paie.BulletinPaie WHERE PeriodeId = @p AND EmployeId = @e', { p: per, e: id });
      n++;
    }
  });
  await repo.audit(db, user, 'EXCLUSION', 'PeriodePaie', per, `${n} employé(s) exclu(s) du mois : ${m}`);
  return { exclus: n };
}

async function reintegrer(db, { periodeId, employeId }, user) {
  const per = Number(periodeId);
  await repo.assertOuverte(db, per);
  await db.query('DELETE FROM paie.ExclusionPaie WHERE PeriodeId = @p AND EmployeId = @e', { p: per, e: Number(employeId) });
  await repo.audit(db, user, 'REINTEGRATION', 'PeriodePaie', per, `employé ${employeId} réintégré dans la paie du mois`);
}

module.exports = { lister, exclure, reintegrer };
