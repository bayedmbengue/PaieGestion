'use strict';
/**
 * Tableau « rubriques par agent » : un agent par ligne, une rubrique par colonne, le montant mensuel affecté
 * (ou le taux pour une rubrique en pourcentage). Sert à l'écran de saisie en masse et à l'import Excel/CSV.
 *
 * Une modification prend effet à une date (par défaut le 1er jour de la période ouverte) et garde l'historique :
 *  - affectation commencée avant la date d'effet : elle est clôturée la veille, une nouvelle commence à la date d'effet ;
 *  - affectation commencée à la date d'effet ou après : corrigée sur place ;
 *  - valeur retirée (0 ou case vidée à l'écran) : affectation clôturée la veille de la date d'effet (ou supprimée si
 *    elle commençait à cette date ou après).
 */
const repo = require('./repo');

const MODES = ['FIXE', 'VARIABLE', 'POURCENTAGE'];

/** Rubriques proposées dans le tableau : saisissables, en montant ou en %, hors heures et prêts échelonnés. */
async function rubriques(db) {
  return (await repo.listRubriquesSaisie(db))
    .filter((r) => MODES.includes(r.ModeCalcul || 'FIXE') && !(r.Echelonne && r.Type === 'RETENUE'));
}

const iso = (v) => (v == null ? null : String(v instanceof Date ? v.toISOString() : v).slice(0, 10));
const veille = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/** Date d'effet par défaut : 1er jour de la période ouverte (sinon du mois en cours). */
async function dateEffetDefaut(db) {
  const p = await repo.periodeOuverte(db);
  return p ? `${p.Annee}-${String(p.Mois).padStart(2, '0')}-01` : `${new Date().toISOString().slice(0, 7)}-01`;
}

/** Affectations actives à la date, indexées « employé|rubrique » (la plus récente si plusieurs). */
async function actives(db, date) {
  const rows = await db.query(`SELECT Id, EmployeId, RubriqueId, Montant, Taux, DateDebut, DateFin, Commentaire
    FROM paie.EmployeRubrique WHERE Actif = 1 AND DateDebut <= @d AND (DateFin IS NULL OR DateFin >= @d) ORDER BY DateDebut`, { d: date });
  const m = new Map();
  for (const r of rows) m.set(`${r.EmployeId}|${r.RubriqueId}`, r);
  return m;
}

/** Lecture du tableau à une date. */
async function lire(db, date) {
  const d = iso(date) || (await dateEffetDefaut(db));
  const [emps, rubs, act] = await Promise.all([repo.listEmployes(db), rubriques(db), actives(db, d)]);
  const valeurs = {};
  for (const a of act.values()) {
    const r = rubs.find((x) => x.Id === a.RubriqueId);
    if (!r) continue;
    (valeurs[a.EmployeId] = valeurs[a.EmployeId] || {})[a.RubriqueId] = r.ModeCalcul === 'POURCENTAGE' ? Number(a.Taux) : Number(a.Montant);
  }
  return {
    date: d,
    employes: emps.map((e) => ({ Id: e.Id, Matricule: e.Matricule, Nom: e.Nom, Prenom: e.Prenom })),
    rubriques: rubs.map((r) => ({ Id: r.Id, Code: r.Code, Libelle: r.Libelle, Type: r.Type, Pourcentage: r.ModeCalcul === 'POURCENTAGE' })),
    valeurs,
  };
}

/**
 * Applique des changements [{ EmployeId, RubriqueId, valeur }] (valeur null ou 0 = retirer) à la date d'effet.
 * Chaque changement est indépendant : une erreur n'empêche pas les autres.
 */
async function appliquer(db, { dateEffet, changements }, user) {
  const d = iso(dateEffet);
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error("Indiquez la date d'effet des modifications.");
  const rubs = new Map((await rubriques(db)).map((r) => [r.Id, r]));
  const act = await actives(db, d);
  const res = { crees: 0, modifies: 0, retires: 0, inchanges: 0, erreurs: [] };
  for (const c of changements || []) {
    const emp = Number(c.EmployeId); const rid = Number(c.RubriqueId);
    const r = rubs.get(rid);
    try {
      if (!emp || !r) throw new Error('Agent ou rubrique invalide pour ce tableau.');
      const v = c.valeur === '' || c.valeur == null ? 0 : Number(c.valeur);
      if (!Number.isFinite(v) || v < 0) throw new Error('Valeur invalide (nombre positif attendu).');
      if (r.ModeCalcul === 'POURCENTAGE' && v > 100) throw new Error('Le taux doit être compris entre 0 et 100 %.');
      const cur = act.get(`${emp}|${rid}`);
      const champ = r.ModeCalcul === 'POURCENTAGE' ? 'Taux' : 'Montant';
      if (!v) {
        if (!cur) { res.inchanges++; continue; }
        if (iso(cur.DateDebut) >= d) await repo.deleteEmployeRubrique(db, cur.Id, user);
        else await repo.closeEmployeRubrique(db, cur.Id, veille(d), user);
        res.retires++;
        continue;
      }
      if (cur && Number(cur[champ]) === v) { res.inchanges++; continue; }
      if (cur && iso(cur.DateDebut) >= d) {
        await repo.saveEmployeRubrique(db, { Id: cur.Id, EmployeId: emp, RubriqueId: rid, [champ]: v, DateDebut: iso(cur.DateDebut), DateFin: iso(cur.DateFin), Commentaire: cur.Commentaire }, user);
        res.modifies++;
        continue;
      }
      const finOrig = cur ? iso(cur.DateFin) : null;   // fin d'origine, lue avant la clôture
      if (cur) await repo.closeEmployeRubrique(db, cur.Id, veille(d), user);
      try {
        await repo.saveEmployeRubrique(db, { EmployeId: emp, RubriqueId: rid, [champ]: v, DateDebut: d, DateFin: finOrig, Commentaire: cur ? cur.Commentaire : null }, user);
      } catch (e) {
        // la nouvelle valeur est refusée : l'ancienne affectation est rouverte telle qu'elle était
        if (cur) await db.query('UPDATE paie.EmployeRubrique SET DateFin = @f WHERE Id = @id', { f: finOrig, id: cur.Id });
        throw e;
      }
      if (cur) res.modifies++; else res.crees++;
    } catch (e) {
      res.erreurs.push({ EmployeId: emp, RubriqueId: rid, rubrique: r ? r.Libelle : String(rid), erreur: e.message });
    }
  }
  return res;
}

module.exports = { rubriques, lire, appliquer, dateEffetDefaut, veille };
