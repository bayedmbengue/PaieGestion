'use strict';
/**
 * Piste d'audit détaillée : pour les modifications sensibles, l'enregistrement est lu AVANT et APRÈS l'opération ;
 * seuls les champs qui ont changé sont écrits dans le journal d'audit (colonnes Avant / Apres, en JSON).
 *   ex. Employé 12 : { NumeroCompte: "SN012…001" → "SN012…947", Banque: "CBAO" → "SGBS" }
 * Une lecture qui échoue n'empêche jamais l'opération elle-même.
 */
const SUIVI = {
  'emp:save': {
    entite: 'Employe', id: (d) => d && d.Id,
    lire: async (db, id) => (await db.query(`SELECT e.Matricule, e.Nom, e.Prenom, e.SituationFamiliale, e.NombreEnfants, e.NombreParts, e.EstCadre,
        e.ModePaiement, e.Banque, e.NumeroCompte, e.NumeroCNI, e.DateEmbauche, e.DateSortie, e.Actif,
        c.TypeContrat, c.SalaireBase, c.Categorie, c.Echelon
      FROM paie.Employe e OUTER APPLY (SELECT TOP 1 TypeContrat, SalaireBase, Categorie, Echelon FROM paie.Contrat WHERE EmployeId = e.Id AND EstActif = 1 ORDER BY DateDebut DESC) c
      WHERE e.Id = @id`, { id }))[0],
  },
  'emprub:save': {
    entite: 'EmployeRubrique', id: (d) => d && d.Id,
    lire: async (db, id) => (await db.query(`SELECT a.EmployeId, r.Code AS Rubrique, a.Montant, a.Taux, a.MontantPret, a.DureeMois, a.DateDebut, a.DateFin, a.Actif
      FROM paie.EmployeRubrique a JOIN paie.Rubrique r ON r.Id = a.RubriqueId WHERE a.Id = @id`, { id }))[0],
  },
  'rub:save': {
    entite: 'Rubrique', id: (d) => d && d.Id,
    lire: async (db, id) => (await db.query(`SELECT Code, Libelle, Type, ModeCalcul, Imposable, SoumisCotisation, SoumisCfceTrimf, PlafondExoneration,
        ProrataJours, Majoration, TauxDefaut, CompteComptable, Actif FROM paie.Rubrique WHERE Id = @id`, { id }))[0],
  },
  'params:save': {
    entite: (kind) => ({ param: 'ParametreLegal', ir: 'BaremeIR', trimf: 'BaremeTRIMF' }[kind]), id: (kind, d) => d && d.Id,
    lire: async (db, id, kind) => {
      const t = { param: 'ParametreLegal', ir: 'BaremeIR', trimf: 'BaremeTRIMF' }[kind];
      return t ? (await db.query(`SELECT * FROM paie.${t} WHERE Id = @id`, { id }))[0] : null;
    },
  },
  'users:setActive': {
    entite: 'Utilisateur', id: (id) => id,
    lire: async (db, id) => (await db.query('SELECT u.Login, u.NomComplet, r.Code AS Role, u.Actif FROM paie.Utilisateur u JOIN paie.Role r ON r.Id = u.RoleId WHERE u.Id = @id', { id }))[0],
  },
};

const norm = (v) => {
  if (v === undefined || v === null || v === '') return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Math.round(v * 10000) / 10000;
  const n = Number(v);
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(n) && /^-?\d+(\.\d+)?$/.test(v.trim())) return Math.round(n * 10000) / 10000;
  return String(v);
};

/** Champs modifiés : { avant: {champ: v}, apres: {champ: v} } ; null si rien n'a changé. */
function difference(a, b) {
  if (!a || !b) return null;
  const avant = {}; const apres = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'Id') continue;
    const x = norm(a[k]); const y = norm(b[k]);
    if (x !== y) { avant[k] = x; apres[k] = y; }
  }
  return Object.keys(avant).length ? { avant, apres } : null;
}

async function ecrire(db, user, entite, id, diff) {
  await db.query(`INSERT INTO paie.JournalAudit (UtilisateurId, Action, Entite, EntiteId, Details, Avant, Apres)
    VALUES (@u, N'MODIFICATION_DETAIL', @e, @i, @d, @av, @ap)`, {
    u: user ? user.id : null, e: entite, i: Number(id),
    d: Object.keys(diff.avant).join(', ').slice(0, 4000), av: JSON.stringify(diff.avant), ap: JSON.stringify(diff.apres),
  });
}

/** Enveloppe un gestionnaire de canal suivi : lecture avant, opération, lecture après, trace des écarts. */
function envelopper(canal, fn, getDb, getUser, journal = null) {
  const s = SUIVI[canal];
  if (!s) return fn;
  return async (...args) => {
    const db = getDb();
    const id = Number(canal === 'params:save' ? s.id(args[0], args[1]) : s.id(args[0]));
    const extra = canal === 'params:save' ? args[0] : undefined;
    let avant = null;
    if (id) { try { avant = await s.lire(db, id, extra); } catch (e) { avant = null; } }
    const resultat = await fn(...args);
    if (id && avant) {
      try {
        const apres = await s.lire(db, id, extra);
        const d = difference(avant, apres);
        const entite = typeof s.entite === 'function' ? s.entite(extra) : s.entite;
        if (d) await ecrire(db, getUser(), entite, id, d);
      } catch (e) { if (journal) journal.erreur(`[audit détaillé ${canal}]`, e.message); }
    }
    return resultat;
  };
}

module.exports = { SUIVI, difference, envelopper, ecrire };
