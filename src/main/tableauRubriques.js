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

const finDuMois = (d) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * Montant en vigueur pour le mois de la date : affectation active à la date, ou commencée plus tard dans le même mois
 * (la plus récente l'emporte). Indexé « employé|rubrique ».
 */
async function actives(db, date) {
  const rows = await db.query(`SELECT Id, EmployeId, RubriqueId, Montant, Taux, DateDebut, DateFin, Commentaire
    FROM paie.EmployeRubrique WHERE Actif = 1 AND DateDebut <= CAST(@f AS DATE) AND (DateFin IS NULL OR DateFin >= CAST(@d AS DATE))
    ORDER BY DateDebut`, { d: date, f: finDuMois(date) });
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
 * À partir de la date d'effet, l'agent a exactement la valeur indiquée :
 *  - l'affectation en cours à la date d'effet est clôturée la veille (ou corrigée si elle commence à cette date) ;
 *  - les affectations qui commencent après la date d'effet sont remplacées (supprimées) ;
 *  - les mois antérieurs ne changent pas.
 * Chaque changement est enregistré dans sa propre transaction : une erreur n'en laisse aucune trace et n'empêche pas les autres.
 */
async function appliquer(db, { dateEffet, changements }, user) {
  const d = iso(dateEffet);
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error("Indiquez la date d'effet des modifications.");
  const rubs = new Map((await rubriques(db)).map((r) => [r.Id, r]));
  const vues = await actives(db, d);
  const res = { crees: 0, modifies: 0, retires: 0, inchanges: 0, erreurs: [] };
  for (const c of changements || []) {
    const emp = Number(c.EmployeId); const rid = Number(c.RubriqueId);
    const r = rubs.get(rid);
    try {
      if (!emp || !r) throw new Error('Agent ou rubrique invalide pour ce tableau.');
      const v = c.valeur === '' || c.valeur == null ? 0 : Number(c.valeur);
      if (!Number.isFinite(v) || v < 0) throw new Error('Valeur invalide (nombre positif attendu).');
      if (r.ModeCalcul === 'POURCENTAGE' && v > 100) throw new Error('Le taux doit être compris entre 0 et 100 %.');
      const champ = r.ModeCalcul === 'POURCENTAGE' ? 'Taux' : 'Montant';
      const vue = vues.get(`${emp}|${rid}`);
      if (vue ? Number(vue[champ]) === v : !v) { res.inchanges++; continue; }
      const action = await db.tx(async (run) => {
        const t = { query: run };   // les fonctions du dépôt s'exécutent dans la transaction
        const lignes = await run(`SELECT Id, Montant, Taux, DateDebut, DateFin, Commentaire FROM paie.EmployeRubrique
          WHERE EmployeId = @e AND RubriqueId = @r AND Actif = 1 AND (DateFin IS NULL OR DateFin >= CAST(@d AS DATE)) ORDER BY DateDebut`,
        { e: emp, r: rid, d });
        const avant = lignes.filter((x) => iso(x.DateDebut) < d);
        const cur = avant[avant.length - 1] || null;           // en cours à la date d'effet, commencée avant
        const aPartir = lignes.filter((x) => iso(x.DateDebut) >= d);   // commencées à la date d'effet ou après
        const commentaire = (cur || aPartir[0] || {}).Commentaire || null;
        for (const x of aPartir) await repo.deleteEmployeRubrique(t, x.Id, user);
        if (cur) await repo.closeEmployeRubrique(t, cur.Id, veille(d), user);
        if (!v) return 'retrait';
        // une fin prévue (ex. indemnité jusqu'au 30/06) est conservée pour la nouvelle valeur
        const fin = cur && cur.DateFin ? iso(cur.DateFin) : null;
        await repo.saveEmployeRubrique(t, { EmployeId: emp, RubriqueId: rid, [champ]: v, DateDebut: d, DateFin: fin, Commentaire: commentaire }, user);
        return cur || aPartir.length ? 'modif' : 'creation';
      });
      if (action === 'retrait') res.retires++; else if (action === 'modif') res.modifies++; else res.crees++;
    } catch (e) {
      res.erreurs.push({ EmployeId: emp, RubriqueId: rid, rubrique: r ? r.Libelle : String(rid), erreur: e.message });
    }
  }
  return res;
}

module.exports = { rubriques, lire, appliquer, dateEffetDefaut, veille, finDuMois };
