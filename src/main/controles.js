'use strict';
/**
 * Contrôles de cohérence d'une période de paie, affichés sur l'écran Paie et vérifiés à la clôture.
 *   - bloquant : net à payer négatif (la clôture est refusée) ;
 *   - alerte   : net nul, salaire de base inférieur au SMIG mensuel (paramètre légal SMIG_MENSUEL).
 */
async function smig(db, periodeId) {
  try {
    const r = (await db.query(`SELECT TOP 1 v.Valeur FROM paie.ParametreLegal v JOIN paie.PeriodePaie p ON p.Id = @p
      WHERE v.Code = N'SMIG_MENSUEL' AND v.DateDebut <= DATEFROMPARTS(p.Annee, p.Mois, 1)
        AND (v.DateFin IS NULL OR v.DateFin >= DATEFROMPARTS(p.Annee, p.Mois, 1)) ORDER BY v.DateDebut DESC`, { p: periodeId }))[0];
    return r ? Number(r.Valeur) : null;
  } catch (e) { return null; }
}

async function controlesPeriode(db, periodeId) {
  const rows = await db.query(`SELECT b.EmployeId, e.Matricule, e.Nom, e.Prenom, b.SalaireBase, b.Brut, b.Net
    FROM paie.BulletinPaie b JOIN paie.Employe e ON e.Id = b.EmployeId WHERE b.PeriodeId = @p ORDER BY e.Nom, e.Prenom`, { p: periodeId });
  const seuil = await smig(db, periodeId);
  const out = [];
  const qui = (r) => ({ employeId: r.EmployeId, matricule: r.Matricule, nom: `${r.Nom} ${r.Prenom}` });
  const fcfa = (n) => Math.round(Number(n)).toLocaleString('fr-FR').replace(/ | /g, ' ');
  for (const r of rows) {
    const net = Number(r.Net);
    if (net < 0) out.push({ niveau: 'bloquant', code: 'NET_NEGATIF', ...qui(r), message: `Net à payer négatif (${fcfa(net)} FCFA) : réduisez les retenues (prêt, acompte) ou reportez-en une partie.` });
    else if (net === 0) out.push({ niveau: 'alerte', code: 'NET_NUL', ...qui(r), message: 'Net à payer nul : vérifiez les absences et les retenues.' });
    if (seuil && Number(r.SalaireBase) > 0 && Number(r.SalaireBase) < seuil) {
      out.push({ niveau: 'alerte', code: 'SOUS_SMIG', ...qui(r), message: `Salaire de base (${fcfa(r.SalaireBase)}) inférieur au SMIG mensuel (${fcfa(seuil)} FCFA), sauf temps partiel.` });
    }
  }
  return { smig: seuil, bloquants: out.filter((x) => x.niveau === 'bloquant').length, alertes: out.filter((x) => x.niveau === 'alerte').length, liste: out };
}

/** Refuse la clôture tant qu'un contrôle bloquant subsiste. */
async function assertClotureAutorisee(db, periodeId) {
  const c = await controlesPeriode(db, periodeId);
  if (c.bloquants) {
    const noms = c.liste.filter((x) => x.niveau === 'bloquant').slice(0, 5).map((x) => x.nom).join(', ');
    throw new Error(`Clôture impossible : ${c.bloquants} bulletin(s) à net négatif (${noms}${c.bloquants > 5 ? '…' : ''}). Corrigez-les puis recalculez.`);
  }
  return c;
}

module.exports = { controlesPeriode, assertClotureAutorisee };
