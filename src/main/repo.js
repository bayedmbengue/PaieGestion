'use strict';
const calc = require('./calc');
const { hashPassword, verifyPassword, validatePassword } = require('./auth');
const { calcPartsTrimf } = require('./parts');
const conges = require('./conges');
const convention = require('./convention');
const treizieme = require('./treizieme');
const prets = require('./prets');
const compta = require('./compta');
const rubriques = require('./rubriques');

const str = (v, max) => { const s = String(v == null ? '' : v).trim(); return s ? s.slice(0, max) : null; };
const num = (v, def = 0) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
const isoDate = (v) => { const s = str(v, 10); return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
const frDate = (v) => { const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10); return s.split('-').reverse().join('/'); };
const veille = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) - 1)).toISOString().slice(0, 10);
const monthBounds = (annee, mois) => ({
  debut: `${annee}-${String(mois).padStart(2, '0')}-01`,
  fin: new Date(Date.UTC(annee, mois, 0)).toISOString().slice(0, 10),
});

async function audit(db, user, action, entite, entiteId, details) {
  try {
    await db.query(
      'INSERT INTO paie.JournalAudit (UtilisateurId, Action, Entite, EntiteId, Details) VALUES (@u, @a, @e, @i, @d)',
      { u: user ? user.id : null, a: action, e: entite, i: entiteId == null ? null : entiteId, d: details ? String(details).slice(0, 4000) : null });
  } catch (e) { console.error('[audit]', e.message); }
}

// ───────────────────────── Employés ─────────────────────────
const listEmployes = (db) => db.query(`
  SELECT e.Id, e.Matricule, e.Nom, e.Prenom, e.EstCadre, e.NombreParts, e.DateEmbauche,
         d.Libelle AS Departement, p.Libelle AS Poste, k.SalaireBase, k.TypeContrat, k.Categorie, k.Echelon
  FROM paie.Employe e
  LEFT JOIN paie.Departement d ON d.Id = e.DepartementId
  LEFT JOIN paie.Poste p ON p.Id = e.PosteId
  OUTER APPLY (SELECT TOP 1 SalaireBase, TypeContrat, Categorie, Echelon FROM paie.Contrat c
               WHERE c.EmployeId = e.Id AND c.EstActif = 1 ORDER BY c.DateDebut DESC) k
  WHERE e.Actif = 1 ORDER BY e.Nom, e.Prenom`);

// ───────── Prime d'ancienneté calculée par la convention : elle ne se saisit plus à la main
const MSG_PRIME_AUTO = "La prime d'ancienneté est calculée automatiquement selon la convention collective (Paramètres > Convention collective) : elle ne se saisit pas. Vérifiez la catégorie et la date d'ancienneté de l'employé.";
/** Vrai si l'entreprise a choisi une convention avec calcul automatique de la prime d'ancienneté. */
async function primeAncAuto(q) {
  try { const e = (await q('SELECT ConventionCode, PrimeAncienneteAuto FROM paie.Entreprise WHERE Id = 1'))[0]; return !!(e && e.ConventionCode && e.PrimeAncienneteAuto); } catch (err) { return false; }
}
/** Vrai si la rubrique `rid` est la prime d'ancienneté et que la convention la calcule. */
async function estPrimeAncAuto(q, rid) {
  try {
    const r = (await q("SELECT Code FROM paie.Rubrique WHERE Id = @r AND Code = N'PRIME_ANC'", { r: Number(rid) }))[0];
    return !!(r && r.Code === 'PRIME_ANC') && (await primeAncAuto(q));
  } catch (err) { return false; }
}
/** Aperçu de la prime d'ancienneté du mois en cours pour la fiche employé (null si le calcul n'est pas automatique). */
async function apercuPrimeAnc(db, e, categorie) {
  try {
    const q = (t, x) => db.query(t, x);
    const auj = new Date().toISOString().slice(0, 10);
    const c = await convention.enVigueur(q, auj);
    if (!c.convention || !c.primeAncienneteAuto || !c.regles.ANCIENNETE) return null;
    const depuis = e.DateAnciennete || e.DateEmbauche;
    const annees = convention.anneesCompletes(depuis, auj);
    const taux = convention.tauxAnciennete(c.regles.ANCIENNETE, annees);
    const cat = String(categorie || '').toUpperCase();
    if (c.regles.ANCIENNETE.base === 'SALAIRE_BASE') {
      const base = Number(e.SalaireBaseContrat) || 0;
      return { convention: c.convention.Libelle, depuis, annees, taux, categorie: cat, base, baseSalaire: true, montant: Math.round(base * taux / 100) };
    }
    const g = await convention.grille(q, c.convention.Id, auj);
    let base = g.get(cat) || 0;
    if (!base && cat) base = Number(((await db.query('SELECT SalaireMinimum FROM paie.Categorie WHERE Code = @c', { c: cat }))[0] || {}).SalaireMinimum) || 0;
    return { convention: c.convention.Libelle, depuis, annees, taux, categorie: cat, base, montant: Math.round(base * taux / 100) };
  } catch (err) { return null; }
}

async function getEmploye(db, id) {
  const e = (await db.query(`
    SELECT e.*, d.Libelle AS Departement, p.Libelle AS Poste
    FROM paie.Employe e LEFT JOIN paie.Departement d ON d.Id = e.DepartementId
    LEFT JOIN paie.Poste p ON p.Id = e.PosteId WHERE e.Id = @id`, { id }))[0];
  if (!e) throw new Error('Employé introuvable.');
  const k = (await db.query(`SELECT TOP 1 TypeContrat, SalaireBase, Categorie, Echelon FROM paie.Contrat
                             WHERE EmployeId = @id AND EstActif = 1 ORDER BY DateDebut DESC`, { id }))[0] || {};
  const primes = await db.query(`
    SELECT er.Id, er.RubriqueId, r.Code, r.Libelle, r.Type, r.ModeCalcul, er.Montant, er.Taux, er.DateDebut, er.DateFin, er.Commentaire
    FROM paie.EmployeRubrique er
    JOIN paie.Rubrique r ON r.Id = er.RubriqueId
    WHERE er.EmployeId = @id AND er.Actif = 1 AND (er.DateFin IS NULL OR er.DateFin >= CONVERT(date, GETDATE()))
    ORDER BY r.Ordre, er.DateDebut DESC`, { id });
  // Historique des contrats et avenants (le plus récent d'abord)
  const contrats = await db.query(`SELECT c.Id, c.TypeContrat, c.DateDebut, c.DateFin, c.SalaireBase, c.Categorie, c.Echelon, c.Motif, c.DateSaisie, u.NomComplet AS SaisiPar
    FROM paie.Contrat c LEFT JOIN paie.Utilisateur u ON u.Id = c.UtilisateurId
    WHERE c.EmployeId = @id AND c.EstActif = 1 ORDER BY c.DateDebut DESC, c.Id DESC`, { id });
  const primeAnciennete = await apercuPrimeAnc(db, { ...e, SalaireBaseContrat: k.SalaireBase }, k.Categorie);
  return { ...e, TypeContrat: k.TypeContrat || 'CDI', SalaireBase: k.SalaireBase || 0, Categorie: k.Categorie || '', Echelon: k.Echelon || '', primes, contrats, primeAnciennete };
}

async function lookupId(run, table, libelle) {
  const l = str(libelle, 100);
  if (!l) return null;
  const f = await run(`SELECT Id FROM paie.${table} WHERE Libelle = @l`, { l });
  if (f[0]) return f[0].Id;
  const sql = table === 'Departement'
    ? "INSERT INTO paie.Departement (Code, Libelle) OUTPUT INSERTED.Id VALUES ('D' + RIGHT(CONVERT(NVARCHAR(36), NEWID()), 12), @l)"
    : 'INSERT INTO paie.Poste (Libelle) OUTPUT INSERTED.Id VALUES (@l)';
  return (await run(sql, { l }))[0].Id;
}

/**
 * Contrat de l'employé. Un changement de type, de salaire, de catégorie ou de classe est :
 *  - soit un AVENANT (défaut) : le contrat en cours prend fin la veille de la date d'effet, un nouveau contrat commence
 *    à cette date — l'historique des salaires est conservé et chaque mois est payé avec le contrat alors en vigueur ;
 *  - soit une CORRECTION d'une erreur de saisie (d.Correction) : le contrat en cours est modifié sur place.
 * Renvoie null, ou { effet, retroactif } pour un avenant (retroactif = des mois déjà clôturés sont concernés : rappel possible).
 */
async function enregistrerContrat(run, id, { typeC, salaire, catCode, classeCode, embauche, d, user }) {
  const k = (await run('SELECT TOP 1 Id, TypeContrat, SalaireBase, Categorie, Echelon, DateDebut, HeuresMensuelles FROM paie.Contrat WHERE EmployeId=@id AND EstActif=1 ORDER BY DateDebut DESC, Id DESC', { id }))[0];
  const uid = user ? user.id : null;
  if (!k) {
    await run('INSERT INTO paie.Contrat (EmployeId, TypeContrat, DateDebut, SalaireBase, Categorie, Echelon, Motif, UtilisateurId) VALUES (@id,@t,@d,@s,@cat,@cl,@m,@u)',
      { id, t: typeC, d: embauche, s: salaire, cat: catCode, cl: classeCode, m: 'Embauche', u: uid });
    return null;
  }
  const change = k.TypeContrat !== typeC || Number(k.SalaireBase) !== salaire || (k.Categorie || null) !== (catCode || null) || (k.Echelon || null) !== (classeCode || null);
  if (!change) return null;
  if (d.Correction) {
    await run('UPDATE paie.Contrat SET TypeContrat=@t, SalaireBase=@s, Categorie=@cat, Echelon=@cl WHERE Id=@cid', { t: typeC, s: salaire, cat: catCode, cl: classeCode, cid: k.Id });
    await audit({ query: run }, user, 'CORRECTION_CONTRAT', 'Contrat', k.Id, `salaire ${Number(k.SalaireBase)} → ${salaire}, ${k.TypeContrat} → ${typeC}`);
    return null;
  }
  const effet = isoDate(d.DateEffet);
  if (!effet) throw new Error("Le contrat change : indiquez la date d'effet de l'avenant, ou précisez qu'il s'agit d'une correction d'erreur de saisie.");
  const debutActuel = isoDate(k.DateDebut instanceof Date ? k.DateDebut.toISOString() : k.DateDebut);
  if (effet <= debutActuel) throw new Error(`La date d'effet doit être postérieure au début du contrat en cours (${frDate(debutActuel)}). Pour modifier ce contrat lui-même, choisissez « correction d'une erreur de saisie ».`);
  await run('UPDATE paie.Contrat SET DateFin=@f WHERE Id=@cid', { f: veille(effet), cid: k.Id });
  await run(`INSERT INTO paie.Contrat (EmployeId, TypeContrat, DateDebut, SalaireBase, Categorie, Echelon, HeuresMensuelles, Motif, UtilisateurId)
    VALUES (@id,@t,@d,@s,@cat,@cl,@h,@m,@u)`,
  { id, t: typeC, d: effet, s: salaire, cat: catCode, cl: classeCode, h: Number(k.HeuresMensuelles) || 173.33, m: str(d.MotifAvenant, 200) || 'Avenant', u: uid });
  const r = (await run(`SELECT COUNT(*) AS n FROM paie.BulletinPaie b JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
    WHERE b.EmployeId = @id AND p.Cloturee = 1 AND (p.Annee * 12 + p.Mois) >= @k`, { id, k: Number(effet.slice(0, 4)) * 12 + Number(effet.slice(5, 7)) }))[0];
  await audit({ query: run }, user, 'AVENANT', 'Contrat', id, `à partir du ${frDate(effet)} : salaire ${Number(k.SalaireBase)} → ${salaire}${str(d.MotifAvenant, 200) ? ' — ' + str(d.MotifAvenant, 200) : ''}`);
  return { effet, retroactif: Number(r.n) > 0 };
}

async function saveEmploye(db, d, user) {
  const matricule = str(d.Matricule, 20), nom = str(d.Nom, 100), prenom = str(d.Prenom, 100);
  if (!matricule || !nom || !prenom) throw new Error('Matricule, nom et prénom sont obligatoires.');
  const embauche = isoDate(d.DateEmbauche);
  if (!embauche) throw new Error("La date d'embauche est obligatoire.");
  if (isoDate(d.DateAnciennete) && isoDate(d.DateAnciennete) > embauche) throw new Error("La date d'ancienneté ne peut pas être postérieure à la date d'embauche (elle sert à reprendre une ancienneté acquise avant).");
  const salaire = num(d.SalaireBase);
  if (salaire <= 0) throw new Error('Le salaire de base doit être supérieur à 0.');
  const parts = num(d.NombreParts, 1);
  if (parts < 1 || parts > 5 || Math.round(parts * 2) / 2 !== parts) throw new Error('Le nombre de parts doit être compris entre 1 et 5, par demi-part (1 ; 1,5 ; 2 ; …).');
  const sit = ['C', 'M', 'D', 'V'].includes(d.SituationFamiliale) ? d.SituationFamiliale : 'C';
  const mode = ['VIREMENT', 'ESPECES', 'CHEQUE', 'MOBILE'].includes(d.ModePaiement) ? d.ModePaiement : 'VIREMENT';
  const typeC = ['CDI', 'CDD', 'STAGE', 'JOURNALIER', 'CONSULTANT'].includes(d.TypeContrat) ? d.TypeContrat : 'CDI';

  try {
    return await db.tx(async (run) => {
      const p = {
        Matricule: matricule, Nom: nom.toUpperCase(), Prenom: prenom,
        Sexe: d.Sexe === 'M' || d.Sexe === 'F' ? d.Sexe : null,
        DateNaissance: isoDate(d.DateNaissance), CNI: str(d.NumeroCNI, 30), Tel: str(d.Telephone, 30), Adr: str(d.Adresse, 200),
        Sit: sit, Conj: sit === 'M' && d.ConjointTravaille ? 1 : 0, Enf: Math.max(0, Math.min(20, Math.trunc(num(d.NombreEnfants)))), Parts: parts, Cadre: d.EstCadre ? 1 : 0,
        Ipres: str(d.NumeroIPRES, 30), Css: str(d.NumeroCSS, 30), Mode: mode, Banque: str(d.Banque, 100), Compte: str(d.NumeroCompte, 40),
        Dep: await lookupId(run, 'Departement', d.Departement), Poste: await lookupId(run, 'Poste', d.Poste),
        Emb: embauche, Sortie: isoDate(d.DateSortie), Anc: isoDate(d.DateAnciennete) || null,
        // état 1024 : champs absents (import ancien format…) = valeur actuelle conservée
        NatSet: d.Nationalite === undefined ? 0 : 1, Nat: str(d.Nationalite, 50),
        PieceSet: d.TypePiece === undefined ? 0 : 1, Piece: str(d.TypePiece, 40),
        EssaiSet: d.FinEssai === undefined ? 0 : 1, Essai: d.FinEssai ? isoDate(d.FinEssai) : null,
        EchSet: d.EcheanceContrat === undefined ? 0 : 1, Ech: d.EcheanceContrat ? isoDate(d.EcheanceContrat) : null,
        EpSet: d.NombreEpouses === undefined ? 0 : 1, Ep: d.NombreEpouses === undefined || d.NombreEpouses === null || String(d.NombreEpouses).trim() === '' ? null : Math.max(0, Math.min(4, Math.trunc(num(d.NombreEpouses)))),
      };
      let id = d.Id ? Number(d.Id) : null;
      if (id) {
        await run(`UPDATE paie.Employe SET Matricule=@Matricule, Nom=@Nom, Prenom=@Prenom, Sexe=@Sexe, DateNaissance=@DateNaissance,
          NumeroCNI=@CNI, Telephone=@Tel, Adresse=@Adr, SituationFamiliale=@Sit, ConjointTravaille=@Conj, NombreEnfants=@Enf, NombreParts=@Parts, EstCadre=@Cadre,
          NumeroIPRES=@Ipres, NumeroCSS=@Css, ModePaiement=@Mode, Banque=@Banque, NumeroCompte=@Compte,
          DepartementId=@Dep, PosteId=@Poste, DateEmbauche=@Emb, DateSortie=@Sortie, DateAnciennete=@Anc,
          Nationalite = CASE WHEN @NatSet = 1 THEN @Nat ELSE Nationalite END, TypePiece = CASE WHEN @PieceSet = 1 THEN @Piece ELSE TypePiece END,
          NombreEpouses = CASE WHEN @EpSet = 1 THEN @Ep ELSE NombreEpouses END,
          FinEssai = CASE WHEN @EssaiSet = 1 THEN CAST(@Essai AS DATE) ELSE FinEssai END,
          EcheanceContrat = CASE WHEN @EchSet = 1 THEN CAST(@Ech AS DATE) ELSE EcheanceContrat END WHERE Id=@Id`, { ...p, Id: id });
      } else {
        id = (await run(`INSERT INTO paie.Employe (Matricule, Nom, Prenom, Sexe, DateNaissance, NumeroCNI, Telephone, Adresse,
          SituationFamiliale, ConjointTravaille, NombreEnfants, NombreParts, EstCadre, NumeroIPRES, NumeroCSS, ModePaiement, Banque, NumeroCompte,
          DepartementId, PosteId, DateEmbauche, DateSortie, DateAnciennete, Nationalite, TypePiece, NombreEpouses, FinEssai, EcheanceContrat)
          OUTPUT INSERTED.Id
          VALUES (@Matricule, @Nom, @Prenom, @Sexe, @DateNaissance, @CNI, @Tel, @Adr, @Sit, @Conj, @Enf, @Parts, @Cadre, @Ipres, @Css,
                  @Mode, @Banque, @Compte, @Dep, @Poste, @Emb, @Sortie, @Anc, @NatIns, @Piece, @Ep, CAST(@Essai AS DATE), CAST(@Ech AS DATE))`, { ...p, NatIns: p.Nat || 'Sénégalaise' }))[0].Id;
      }
      // Contrat actif : mis à jour sur place, ou créé
      // Catégorie et classe professionnelle (codes définis dans Paramètres) ; avertissement si le salaire est sous le minimum de la catégorie
      const catCode = str(d.Categorie, 20); const classeCode = str(d.Echelon, 20);
      let avertissement = null;
      if (catCode) {
        const cat = (await run('SELECT SalaireMinimum FROM paie.Categorie WHERE Code=@c', { c: catCode }))[0];
        if (!cat) throw new Error(`Catégorie inconnue : ${catCode}`);
        if (cat.SalaireMinimum != null && salaire < Number(cat.SalaireMinimum)) avertissement = `Le salaire de base est inférieur au minimum de la catégorie ${catCode} (${Number(cat.SalaireMinimum).toLocaleString('fr-FR')} FCFA).`;
      }
      if (classeCode && !(await run('SELECT Id FROM paie.ClasseProfessionnelle WHERE Code=@c', { c: classeCode }))[0]) throw new Error(`Classe professionnelle inconnue : ${classeCode}`);
      const avenant = await enregistrerContrat(run, id, { typeC, salaire, catCode, classeCode, embauche, d, user });
      // Sélection des rubriques du catalogue affectées à l'employé (préserve l'historique clôturé)
      if (Array.isArray(d.primes)) {
        const actives = await run(`SELECT Id FROM paie.EmployeRubrique
          WHERE EmployeId=@id AND Actif=1 AND (DateFin IS NULL OR DateFin >= CONVERT(date, GETDATE()))`, { id });
        const keepIds = new Set(d.primes.filter((pr) => pr.Id).map((pr) => Number(pr.Id)));
        for (const a of actives) {
          if (!keepIds.has(Number(a.Id))) await run('DELETE FROM paie.EmployeRubrique WHERE Id=@eid AND EmployeId=@id', { eid: a.Id, id });
        }
        for (const pr of d.primes) {
          const rid = Number(pr.RubriqueId);
          if (!rid) continue;
          if (!pr.Id && (await estPrimeAncAuto(run, rid))) throw new Error(MSG_PRIME_AUTO);
          const rInfo = (await run('SELECT ModeCalcul FROM paie.Rubrique WHERE Id=@r AND Actif=1 AND EstSysteme=0', { r: rid }))[0];
          if (!rInfo) continue;
          const isPct = rInfo.ModeCalcul === 'POURCENTAGE';
          const montant = isPct ? null : num(pr.Montant);
          const taux = isPct ? num(pr.Taux) : null;
          if ((isPct && !(taux > 0 && taux <= 100)) || (!isPct && !(montant > 0))) continue;
          const dDeb = isoDate(pr.DateDebut) || embauche;
          const dFin = isoDate(pr.DateFin);
          if (dFin && dFin < dDeb) throw new Error('La date de fin d\'une rubrique doit être postérieure ou égale à sa date de début.');
          if (pr.Id && keepIds.has(Number(pr.Id))) {
            await run(`UPDATE paie.EmployeRubrique SET RubriqueId=@r, Montant=@m, Taux=@t, DateDebut=@dd, DateFin=@df, Commentaire=@c
              WHERE Id=@eid AND EmployeId=@id`,
              { r: rid, m: montant, t: taux, dd: dDeb, df: dFin, c: str(pr.Commentaire, 200), eid: Number(pr.Id), id });
          } else {
            await run(`INSERT INTO paie.EmployeRubrique (EmployeId, RubriqueId, Montant, Taux, DateDebut, DateFin, Commentaire)
              VALUES (@id,@r,@m,@t,@dd,@df,@c)`,
              { id, r: rid, m: montant, t: taux, dd: dDeb, df: dFin, c: str(pr.Commentaire, 200) });
          }
        }
      }
      await audit({ query: (t, pp) => run(t, pp) }, user, d.Id ? 'MODIFICATION' : 'CREATION', 'Employe', id, `${matricule} ${nom}`);
      return { id, avertissement, avenant };
    });
  } catch (err) {
    if (err && (err.number === 2627 || err.number === 2601)) throw new Error('Ce matricule existe déjà.');
    throw err;
  }
}

async function deactivateEmploye(db, id, user) {
  await db.query('UPDATE paie.Employe SET Actif = 0, DateSortie = ISNULL(DateSortie, CONVERT(date, GETDATE())) WHERE Id = @id', { id });
  await audit(db, user, 'DESACTIVATION', 'Employe', id, null);
}

/** Rubriques saisissables ; la prime d'ancienneté est retirée quand la convention la calcule automatiquement. */
async function listRubriquesSaisie(db) {
  const rows = await db.query(
    "SELECT Id, Code, Libelle, Type, ModeCalcul, Majoration, TauxDefaut, Imposable, SoumisCotisation, SoumisCfceTrimf, PlafondExoneration, BaseRetenue, Echelonne FROM paie.Rubrique WHERE Actif = 1 AND Type IN (N'GAIN', N'RETENUE') AND EstSysteme = 0 AND Code <> N'SALBASE' ORDER BY Ordre, Id");
  if (!rows.some((r) => r.Code === 'PRIME_ANC') || !(await primeAncAuto((t, x) => db.query(t, x)))) return rows;
  return rows.filter((r) => r.Code !== 'PRIME_ANC');
}

// ───────────────────────── Rubriques de paie ─────────────────────────
const listRubriques = (db) => db.query(`
  SELECT r.Id, r.Code, r.Libelle, r.Type, r.ModeCalcul, r.Imposable, r.SoumisCotisation, r.SoumisCfceTrimf,
         r.PlafondExoneration, r.BaseRetenue, r.Echelonne, r.ProrataJours, r.Majoration, r.TauxDefaut, r.Ordre, r.CompteComptable, r.EstSysteme, r.Actif
  FROM paie.Rubrique r ORDER BY r.Ordre, r.Id`);

/** Plafond d'exonération mensuel (ParametreLegal EXO_<CODE> tenu synchronisé s'il existe déjà). */
async function syncExonerationParam(db, code, valeur) {
  const c = `EXO_${code}`;
  const ex = (await db.query('SELECT TOP 1 Id FROM paie.ParametreLegal WHERE Code = @c AND DateFin IS NULL ORDER BY DateDebut DESC', { c }))[0];
  if (ex) await db.query('UPDATE paie.ParametreLegal SET Valeur = @v WHERE Id = @id', { v: valeur || 0, id: ex.Id });
}

async function syncCompteRubrique(db, rubriqueId, type, compte) {
  if (!compte) return;
  const ex = (await db.query('SELECT RubriqueId, CompteDebit, CompteCredit FROM paie.CompteRubrique WHERE RubriqueId = @id', { id: rubriqueId }))[0];
  const deb = type === 'GAIN' || type === 'COTIS_PAT' ? compte : (ex ? ex.CompteDebit : null);
  const cre = type === 'GAIN' ? (ex ? ex.CompteCredit : null) : (type === 'COTIS_PAT' ? (ex ? ex.CompteCredit : null) : compte);
  if (ex) await db.query('UPDATE paie.CompteRubrique SET CompteDebit=@d, CompteCredit=@c WHERE RubriqueId=@id', { d: deb, c: cre, id: rubriqueId });
  else await db.query('INSERT INTO paie.CompteRubrique (RubriqueId, CompteDebit, CompteCredit) VALUES (@id,@d,@c)', { id: rubriqueId, d: deb, c: cre });
}

function exoValue(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error("Le plafond d'exonération doit être un montant positif (ou vide).");
  return n > 0 ? n : null;
}

/** Majoration (%) d'une rubrique calculée en heures : 0 à 300 ; null pour les autres modes. */
function majorationValue(mode, v) {
  if (mode !== 'HEURES') return null;
  const n = num(v, NaN);
  if (!Number.isFinite(n) || n < 0 || n > 300) throw new Error('Majoration des heures : un pourcentage entre 0 et 300.');
  return n;
}

/** Taux par défaut (%) d'une rubrique en pourcentage : vide = aucun ; sinon entre 0 et 100. */
function tauxDefautValue(mode, v) {
  if (mode !== 'POURCENTAGE' || v === undefined || v === null || String(v).trim() === '') return null;
  const t = Number(String(v).replace(',', '.'));
  if (!(t > 0 && t <= 100)) throw new Error('Le taux par défaut doit être compris entre 0 et 100 %.');
  return Math.round(t * 10000) / 10000;
}

async function saveRubrique(db, d, user) {
  const libelle = str(d.Libelle, 100);
  if (!libelle) throw new Error('Le libellé est obligatoire.');
  const ordre = Math.max(0, Math.min(9999, Math.trunc(num(d.Ordre, 100))));
  const compte = str(d.CompteComptable, 20);
  if (compte && !(await db.query('SELECT Compte FROM paie.PlanComptable WHERE Compte = @c AND Actif = 1', { c: compte }))[0]) {
    throw new Error(`Compte comptable inconnu ou inactif : ${compte} (ajoutez-le dans Comptabilité > Plan comptable).`);
  }
  if (d.Id) {
    const id = Number(d.Id);
    const cur = (await db.query('SELECT Code, Type, EstSysteme FROM paie.Rubrique WHERE Id = @id', { id }))[0];
    if (!cur) throw new Error('Rubrique introuvable.');
    const isSys = !!cur.EstSysteme || cur.Code === 'SALBASE' || !['GAIN', 'RETENUE'].includes(cur.Type);
    if (!isSys) {
      const gain = cur.Type === 'GAIN';
      const mode = rubriques.MODES_SAISIE.includes(d.ModeCalcul) ? d.ModeCalcul : 'FIXE';
      const imp = gain && d.Imposable ? 1 : 0;
      const cotis = gain && (d.SoumisCotisation !== undefined ? d.SoumisCotisation : d.Imposable) ? 1 : 0;
      const cfce = gain && (d.SoumisCfceTrimf !== undefined ? d.SoumisCfceTrimf : d.Imposable) ? 1 : 0;
      const plafond = gain ? exoValue(d.PlafondExoneration) : null;
      const baseRet = !gain && rubriques.BASES_RETENUE.includes(d.BaseRetenue) ? d.BaseRetenue : 'NET_APRES_IMPOT';
      const echel = !gain && d.Echelonne ? 1 : 0;
      if (mode === 'HEURES' && !gain) throw new Error('Le calcul en heures est réservé aux gains (heures supplémentaires).');
      const maj = majorationValue(mode, d.Majoration);
      const prorata = gain && d.ProrataJours && mode !== 'HEURES' ? 1 : 0;
      const tx = tauxDefautValue(mode, d.TauxDefaut);
      await db.query(`UPDATE paie.Rubrique
        SET Libelle=@l, ModeCalcul=@mc, Imposable=@i, SoumisCotisation=@s, SoumisCfceTrimf=@cf,
            PlafondExoneration=@pl, BaseRetenue=@br, Echelonne=@ec, ProrataJours=@pj, Majoration=@mj, TauxDefaut=@tx, Ordre=@o, CompteComptable=@cc, Actif=@a
        WHERE Id=@id`,
        { l: libelle, mc: mode, i: imp, s: cotis, cf: cfce, pl: plafond, br: baseRet, ec: echel, pj: prorata, mj: maj, tx, o: ordre, cc: compte, a: d.Actif === false ? 0 : 1, id });
      if (gain && d.PlafondExoneration !== undefined) await syncExonerationParam(db, cur.Code, plafond);
    } else {
      // rubrique système : seuls le libellé, l'ordre et le compte comptable sont modifiables
      await db.query('UPDATE paie.Rubrique SET Libelle=@l, Ordre=@o, CompteComptable=@cc WHERE Id=@id', { l: libelle, o: ordre, cc: compte, id });
    }
    await syncCompteRubrique(db, id, cur.Type, compte);
    await audit(db, user, 'MODIFICATION', 'Rubrique', id, libelle);
    return;
  }
  const code = String(d.Code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_]{2,30}$/.test(code)) throw new Error('Code : 2 à 30 caractères (lettres majuscules, chiffres, _).');
  if (!['GAIN', 'RETENUE'].includes(d.Type)) throw new Error('Seuls les gains et les retenues peuvent être créés.');
  const mode = rubriques.MODES_SAISIE.includes(d.ModeCalcul) ? d.ModeCalcul : 'FIXE';
  const gain = d.Type === 'GAIN';
  const imp = gain && d.Imposable ? 1 : 0;
  const cotis = gain && (d.SoumisCotisation !== undefined ? d.SoumisCotisation : d.Imposable) ? 1 : 0;
  const cfce = gain && (d.SoumisCfceTrimf !== undefined ? d.SoumisCfceTrimf : d.Imposable) ? 1 : 0;
  const plafond = gain ? exoValue(d.PlafondExoneration) : null;
  const baseRet = !gain && rubriques.BASES_RETENUE.includes(d.BaseRetenue) ? d.BaseRetenue : 'NET_APRES_IMPOT';
  const echel = !gain && d.Echelonne ? 1 : 0;
  if (mode === 'HEURES' && !gain) throw new Error('Le calcul en heures est réservé aux gains (heures supplémentaires).');
  const maj = majorationValue(mode, d.Majoration);
  const prorata = gain && d.ProrataJours && mode !== 'HEURES' ? 1 : 0;
  const tx = tauxDefautValue(mode, d.TauxDefaut);
  let newId = null;
  try {
    const ins = await db.query(`INSERT INTO paie.Rubrique
      (Code, Libelle, Type, ModeCalcul, Imposable, SoumisCotisation, SoumisCfceTrimf, PlafondExoneration, BaseRetenue, Echelonne, ProrataJours, Majoration, TauxDefaut, Ordre, CompteComptable, EstSysteme)
      OUTPUT INSERTED.Id
      VALUES (@c,@l,@t,@mc,@i,@s,@cf,@pl,@br,@ec,@pj,@mj,@tx,@o,@cc,0)`,
      { c: code, l: libelle, t: d.Type, mc: mode, i: imp, s: cotis, cf: cfce, pl: plafond, br: baseRet, ec: echel, pj: prorata, mj: maj, tx, o: ordre, cc: compte });
    newId = ins[0] ? ins[0].Id : null;
    if (newId && compte) await syncCompteRubrique(db, newId, d.Type, compte);
  } catch (err) {
    if (err && (err.number === 2627 || err.number === 2601)) throw new Error('Ce code de rubrique existe déjà.');
    throw err;
  }
  await audit(db, user, 'CREATION', 'Rubrique', newId, `${code} ${libelle}`);
}

// ───────────────────────── Affectations employé-rubrique ─────────────────────────
const listEmployeRubriques = (db, f = {}) => db.query(`
  SELECT er.Id, er.EmployeId, e.Matricule, e.Nom, e.Prenom,
         er.RubriqueId, r.Code AS RubriqueCode, r.Libelle AS Rubrique, r.Type, r.ModeCalcul, r.Echelonne, r.BaseRetenue,
         er.Montant, er.Taux, er.MontantPret, er.DureeMois, er.DateDebut, er.DateFin, er.Actif, er.Commentaire,
         -- prêt : total réellement retenu sur les bulletins (calculés) depuis le début du prêt ; reste = prêt - remboursé
         CASE WHEN er.MontantPret > 0 THEN (
           SELECT ISNULL(SUM(l.MontantRetenue), 0)
           FROM paie.LigneBulletin l
           JOIN paie.BulletinPaie b ON b.Id = l.BulletinId
           JOIN paie.PeriodePaie pp ON pp.Id = b.PeriodeId
           WHERE b.EmployeId = er.EmployeId AND l.RubriqueId = er.RubriqueId
             AND (pp.Annee * 12 + pp.Mois) >= (YEAR(er.DateDebut) * 12 + MONTH(er.DateDebut))
             AND (er.DateFin IS NULL OR (pp.Annee * 12 + pp.Mois) <= (YEAR(er.DateFin) * 12 + MONTH(er.DateFin)))
         ) + (SELECT ISNULL(SUM(x.Montant), 0) FROM paie.RemboursementPret x WHERE x.EmployeRubriqueId = er.Id) END AS Rembourse
  FROM paie.EmployeRubrique er
  JOIN paie.Employe e ON e.Id = er.EmployeId
  JOIN paie.Rubrique r ON r.Id = er.RubriqueId
  WHERE (@emp IS NULL OR er.EmployeId = @emp)
    AND (@rub IS NULL OR er.RubriqueId = @rub)
    AND (@actifOnly = 0 OR (er.Actif = 1 AND (er.DateFin IS NULL OR er.DateFin >= @today)))
  ORDER BY e.Nom, e.Prenom, r.Ordre, er.DateDebut DESC`,
  {
    emp: f.employeId ? Number(f.employeId) : null,
    rub: f.rubriqueId ? Number(f.rubriqueId) : null,
    actifOnly: f.actifOnly === false ? 0 : 1,
    today: new Date().toISOString().slice(0, 10),
  });

async function saveEmployeRubrique(db, d, user) {
  const emp = Number(d.EmployeId);
  const rub = Number(d.RubriqueId);
  if (!emp || !rub) throw new Error("L'employé et la rubrique sont obligatoires.");
  const debut = isoDate(d.DateDebut);
  let fin = isoDate(d.DateFin);
  if (!debut) throw new Error('La date de début est obligatoire.');
  if (fin && fin < debut) throw new Error('La date de fin doit être postérieure ou égale à la date de début.');

  const rInfo = (await db.query('SELECT Code, Libelle, Type, ModeCalcul, Echelonne, EstSysteme, Actif, TauxDefaut FROM paie.Rubrique WHERE Id = @id', { id: rub }))[0];
  if (rInfo && rInfo.Code === 'PRIME_ANC' && d.Actif !== false && (await primeAncAuto((t, x) => db.query(t, x)))) throw new Error(MSG_PRIME_AUTO);
  if (!rInfo || !rInfo.Actif || rInfo.EstSysteme || !['GAIN', 'RETENUE'].includes(rInfo.Type)) {
    throw new Error('Rubrique invalide, inactive ou système.');
  }
  const isPct = rInfo.ModeCalcul === 'POURCENTAGE';
  // Remboursement de prêt : montant total + durée en mois → mensualité automatique, fin d'affectation = dernier mois du prêt
  const isPret = !!rInfo.Echelonne && rInfo.Type === 'RETENUE';
  let montant = isPct ? null : num(d.Montant);
  // taux laissé vide : celui de la rubrique (taux par défaut), s'il est défini
  const taux = isPct ? (d.Taux == null || String(d.Taux).trim() === '' ? num(rInfo.TauxDefaut) : num(d.Taux)) : null;
  let montantPret = null;
  let dureeMois = null;
  if (isPret) {
    montantPret = Math.round(num(d.MontantPret));
    dureeMois = Math.trunc(num(d.DureeMois));
    if (!(montantPret > 0)) throw new Error('Le montant du prêt doit être supérieur à 0.');
    if (!(dureeMois >= 1) || dureeMois > 120) throw new Error('La durée de remboursement doit être comprise entre 1 et 120 mois.');
    if (montantPret < dureeMois) throw new Error('Le montant du prêt est trop faible pour cette durée (moins de 1 FCFA par mois).');
    montant = rubriques.mensualitePret(montantPret, dureeMois, 0);
    const y = Number(debut.slice(0, 4)); const m = Number(debut.slice(5, 7)) - 1 + dureeMois - 1;
    fin = monthBounds(y + Math.floor(m / 12), (m % 12) + 1).fin;
  } else {
    if (isPct && (!(taux > 0) || taux > 100)) throw new Error('Le taux doit être compris entre 0 et 100 %.');
    if (!isPct && !(montant > 0)) throw new Error('Le montant doit être supérieur à 0.');
  }

  const id = d.Id ? Number(d.Id) : null;
  const chev = await db.query(`SELECT TOP 1 Id FROM paie.EmployeRubrique
    WHERE EmployeId = @e AND RubriqueId = @r AND Actif = 1
      AND DateDebut <= ISNULL(CAST(@fin AS DATE), '9999-12-31') AND ISNULL(DateFin, '9999-12-31') >= CAST(@debut AS DATE)
      AND (@id IS NULL OR Id <> @id)`,
    { e: emp, r: rub, debut, fin, id });
  if (chev[0]) throw new Error('Une affectation active existe déjà pour cet employé et cette rubrique sur ces dates.');

  const com = str(d.Commentaire, 200);
  if (id) {
    await db.query(`UPDATE paie.EmployeRubrique
      SET EmployeId=@e, RubriqueId=@r, Montant=@m, Taux=@t, MontantPret=@mp, DureeMois=@dm, DateDebut=@debut, DateFin=@fin, Actif=@a, Commentaire=@c
      WHERE Id=@id`,
      { e: emp, r: rub, m: montant, t: taux, mp: montantPret, dm: dureeMois, debut, fin, a: d.Actif === false ? 0 : 1, c: com, id });
  } else {
    await db.query(`INSERT INTO paie.EmployeRubrique (EmployeId, RubriqueId, Montant, Taux, MontantPret, DureeMois, DateDebut, DateFin, Actif, Commentaire)
      VALUES (@e,@r,@m,@t,@mp,@dm,@debut,@fin,1,@c)`,
      { e: emp, r: rub, m: montant, t: taux, mp: montantPret, dm: dureeMois, debut, fin, c: com });
  }
  await audit(db, user, id ? 'MODIFICATION' : 'CREATION', 'EmployeRubrique', id, `emp ${emp} rub ${rInfo.Code} ${isPret ? 'prêt ' + montantPret + ' sur ' + dureeMois + ' mois' : (isPct ? taux + '%' : montant)}`);
}

async function closeEmployeRubrique(db, id, dateFin, user) {
  const fin = isoDate(dateFin);
  if (!fin) throw new Error('La date de fin est obligatoire (AAAA-MM-JJ).');
  const cur = (await db.query('SELECT DateDebut FROM paie.EmployeRubrique WHERE Id = @id', { id: Number(id) }))[0];
  if (!cur) throw new Error('Affectation introuvable.');
  if (fin < String(cur.DateDebut).slice(0, 10)) throw new Error('La date de fin ne peut pas être antérieure à la date de début.');
  await db.query('UPDATE paie.EmployeRubrique SET DateFin = @fin WHERE Id = @id', { fin, id: Number(id) });
  await audit(db, user, 'CLOTURE', 'EmployeRubrique', Number(id), `fin=${fin}`);
}

async function deleteEmployeRubrique(db, id, user) {
  await db.query('DELETE FROM paie.EmployeRubrique WHERE Id = @id', { id: Number(id) });
  await audit(db, user, 'SUPPRESSION', 'EmployeRubrique', Number(id), null);
}

// ───────────────────────── Périodes et variables ─────────────────────────
const MOIS_NOMS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const nomPeriode = (p) => `${MOIS_NOMS[Number(p.Mois) - 1]} ${p.Annee}`;

/**
 * Période de travail = la période OUVERTE (la plus ancienne s'il en reste plusieurs d'avant cette règle).
 * Elle seule peut être modifiée et calculée ; toutes les autres sont en lecture seule.
 * Pour modifier un mois passé : clôturer la période de travail, puis rouvrir ce mois (avec un motif).
 */
async function periodeOuverte(db) {
  const r = await db.query('SELECT TOP 1 Id, Annee, Mois FROM paie.PeriodePaie WHERE Cloturee = 0 ORDER BY Annee, Mois');
  return r[0] || null;
}

async function getOrCreatePeriode(db, annee, mois) {
  annee = Math.trunc(num(annee)); mois = Math.trunc(num(mois));
  if (annee < 2000 || annee > 2100 || mois < 1 || mois > 12) throw new Error('Période invalide.');
  let r = await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Annee=@a AND Mois=@m', { a: annee, m: mois });
  if (!r[0]) {
    const w = await periodeOuverte(db);
    if (w) throw new Error(`La période ${nomPeriode(w)} est ouverte : clôturez-la avant d'ouvrir ${nomPeriode({ Annee: annee, Mois: mois })}.`);
    // Les périodes se suivent : l'IR et la TRIMF se calculent en cumul sur l'année, un mois sauté ou ouvert après
    // un mois suivant fausserait la régularisation de décembre.
    const k = annee * 12 + mois;
    const voisins = (await db.query(`SELECT MAX(Annee * 12 + Mois) AS dernier FROM paie.PeriodePaie`))[0] || {};
    const dernier = voisins.dernier != null ? Number(voisins.dernier) : null;
    const nomK = (x) => nomPeriode({ Annee: Math.floor((x - 1) / 12), Mois: ((x - 1) % 12) + 1 });
    if (dernier != null && dernier > k) {
      throw new Error(`${nomPeriode({ Annee: annee, Mois: mois })} ne peut pas être ouverte : ${nomK(dernier)} existe déjà. Les mois se calculent dans l'ordre (IR en cumul sur l'année). `
        + "Pour des salaires versés avant l'utilisation de PaieGestion, utilisez « Reprise des cumuls ».");
    }
    if (dernier != null && dernier < k - 1) {
      throw new Error(`Ouvrez d'abord ${nomK(dernier + 1)} : les mois se calculent dans l'ordre, sans en sauter (IR en cumul sur l'année).`);
    }
    await db.query('INSERT INTO paie.PeriodePaie (Annee, Mois) VALUES (@a, @m)', { a: annee, m: mois });
    r = await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Annee=@a AND Mois=@m', { a: annee, m: mois });
  }
  return r[0];
}

async function findPeriode(db, annee, mois) {
  const r = await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Annee=@a AND Mois=@m', { a: Math.trunc(num(annee)), m: Math.trunc(num(mois)) });
  return r[0] || null;
}

async function cloturerPeriode(db, id, user) {
  await assertOuverte(db, id);
  const n = (await db.query('SELECT COUNT(*) AS n FROM paie.BulletinPaie WHERE PeriodeId=@id', { id }))[0].n;
  if (!n) throw new Error('Aucun bulletin à clôturer : calculez la paie avant de clôturer.');
  await require('./controles').assertClotureAutorisee(db, id);
  await db.query('UPDATE paie.PeriodePaie SET Cloturee=1, DateCloture=SYSDATETIME() WHERE Id=@id', { id });
  await audit(db, user, 'CLOTURE', 'PeriodePaie', id, `${n} bulletins`);
}

/** Rouvre une période clôturée (motif obligatoire, tracé). Impossible tant qu'une autre période est ouverte. */
async function rouvrirPeriode(db, id, motif, user) {
  const p = (await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id=@id', { id }))[0];
  if (!p) throw new Error('Période introuvable.');
  if (!p.Cloturee) throw new Error('Cette période est déjà ouverte.');
  const m = String(motif || '').trim();
  if (m.length < 5) throw new Error('Indiquez le motif de la réouverture (au moins 5 caractères).');
  const w = await periodeOuverte(db);
  if (w) throw new Error(`La période ${nomPeriode(w)} est ouverte : clôturez-la avant de rouvrir ${nomPeriode(p)}.`);
  await db.query('UPDATE paie.PeriodePaie SET Cloturee=0, DateCloture=NULL WHERE Id=@id', { id });
  const apres = await db.query('SELECT Annee, Mois FROM paie.PeriodePaie WHERE Cloturee=1 AND (Annee * 12 + Mois) > @k ORDER BY Annee, Mois', { k: p.Annee * 12 + p.Mois });
  await audit(db, user, 'REOUVERTURE', 'PeriodePaie', id, `${nomPeriode(p)} — motif : ${m}`);
  return { ...p, Cloturee: false, suivantes: (apres || []).map(nomPeriode) };
}

/** Une période ne peut être modifiée que si elle est ouverte ET si c'est la période de travail. */
async function assertOuverte(db, periodeId) {
  const p = (await db.query('SELECT Cloturee FROM paie.PeriodePaie WHERE Id=@id', { id: periodeId }))[0];
  if (!p) throw new Error('Période introuvable.');
  if (p.Cloturee) throw new Error('Cette période est clôturée : lecture seule. Pour la modifier, clôturez la période ouverte puis rouvrez celle-ci.');
  const w = await periodeOuverte(db);
  if (w && Number(w.Id) !== Number(periodeId)) throw new Error(`Seule la période ${nomPeriode(w)} (ouverte) peut être modifiée. Clôturez-la d'abord.`);
}

const listVariables = (db, periodeId) => db.query(`
  SELECT v.Id, v.EmployeId, e.Matricule, e.Nom, e.Prenom, r.Libelle AS Rubrique, r.Type, r.ModeCalcul, v.Montant, v.Quantite, v.Commentaire
  FROM paie.VariablePaie v JOIN paie.Employe e ON e.Id = v.EmployeId JOIN paie.Rubrique r ON r.Id = v.RubriqueId
  WHERE v.PeriodeId = @p ORDER BY e.Nom, e.Prenom, r.Ordre`, { p: periodeId });

async function saveVariable(db, d, user) {
  await assertOuverte(db, d.PeriodeId);
  const rInfo = (await db.query('SELECT ModeCalcul, Libelle FROM paie.Rubrique WHERE Id=@r AND Actif=1', { r: Number(d.RubriqueId) }))[0];
  if (!rInfo) throw new Error('Rubrique introuvable ou inactive.');
  if (await estPrimeAncAuto((t, x) => db.query(t, x), d.RubriqueId)) throw new Error(MSG_PRIME_AUTO);
  const enHeures = rInfo.ModeCalcul === 'HEURES';
  const quantite = enHeures ? num(d.Quantite) : null;
  if (enHeures && !(quantite > 0 && quantite <= 300)) throw new Error(`${rInfo.Libelle} : indiquez un nombre d'heures entre 0 et 300.`);
  if (!enHeures && num(d.Montant) <= 0) throw new Error('Le montant doit être supérieur à 0.');
  const deja = await db.query('SELECT COUNT(*) AS n FROM paie.VariablePaie WHERE EmployeId=@e AND PeriodeId=@p AND RubriqueId=@r',
    { e: Number(d.EmployeId), p: Number(d.PeriodeId), r: Number(d.RubriqueId) });
  if (deja[0] && Number(deja[0].n) > 0) throw new Error('Une variable existe déjà pour cette rubrique et cet employé ce mois-ci : une rubrique ne s\'utilise qu\'une fois par mois. Supprimez-la puis saisissez le montant voulu.');
  // Rubrique déjà affectée à l'employé sur ce mois ? Dans ce cas la variable la remplace (indiquée à l'utilisateur)
  const per = (await db.query('SELECT Annee, Mois FROM paie.PeriodePaie WHERE Id=@p', { p: Number(d.PeriodeId) }))[0];
  let remplace = null;
  if (per) {
    const { debut, fin } = monthBounds(per.Annee, per.Mois);
    const aff = await db.query(`SELECT TOP 1 er.Montant, er.Taux, er.MontantPret FROM paie.EmployeRubrique er
      WHERE er.EmployeId=@e AND er.RubriqueId=@r AND er.Actif=1 AND er.DateDebut<=@fin AND (er.DateFin IS NULL OR er.DateFin>=@debut)`,
      { e: Number(d.EmployeId), r: Number(d.RubriqueId), debut, fin });
    if (aff[0]) remplace = { Montant: aff[0].Montant != null ? Number(aff[0].Montant) : null, Taux: aff[0].Taux != null ? Number(aff[0].Taux) : null, Pret: Number(aff[0].MontantPret) > 0 };
  }
  await db.query('INSERT INTO paie.VariablePaie (EmployeId, PeriodeId, RubriqueId, Quantite, Montant, Commentaire) VALUES (@e,@p,@r,@q,@m,@c)',
    { e: Number(d.EmployeId), p: Number(d.PeriodeId), r: Number(d.RubriqueId), q: quantite, m: enHeures ? null : num(d.Montant), c: str(d.Commentaire, 200) });
  await audit(db, user, 'CREATION', 'VariablePaie', null, `emp ${d.EmployeId} rub ${d.RubriqueId} ${enHeures ? quantite + ' h' : d.Montant}`);
  return { remplace };
}

async function deleteVariable(db, id, periodeId, user) {
  await assertOuverte(db, periodeId);
  await db.query('DELETE FROM paie.VariablePaie WHERE Id=@id AND PeriodeId=@p', { id, p: periodeId });
  await audit(db, user, 'SUPPRESSION', 'VariablePaie', id, null);
}

// Jours travaillés par employé et par période (vide = mois complet) : proratisation des rubriques « ProrataJours »
const listPresences = (db, periodeId) => db.query(`
  SELECT pr.EmployeId, e.Matricule, e.Nom, e.Prenom, pr.JoursTravailles
  FROM paie.PresencePeriode pr JOIN paie.Employe e ON e.Id = pr.EmployeId
  WHERE pr.PeriodeId = @p ORDER BY e.Nom, e.Prenom`, { p: periodeId });

async function savePresence(db, d, user) {
  await assertOuverte(db, d.PeriodeId);
  const j = Math.round(num(d.JoursTravailles) * 2) / 2;
  if (!(j >= 0 && j <= 31)) throw new Error('Jours travaillés : un nombre entre 0 et 31 (demi-journées acceptées).');
  const k = { e: Number(d.EmployeId), p: Number(d.PeriodeId), j };
  await db.query(`MERGE paie.PresencePeriode AS t USING (SELECT @e AS EmployeId, @p AS PeriodeId) AS s
    ON t.EmployeId = s.EmployeId AND t.PeriodeId = s.PeriodeId
    WHEN MATCHED THEN UPDATE SET JoursTravailles = @j
    WHEN NOT MATCHED THEN INSERT (EmployeId, PeriodeId, JoursTravailles) VALUES (@e, @p, @j);`, k);
  await audit(db, user, 'MODIFICATION', 'PresencePeriode', null, `emp ${k.e} période ${k.p} : ${j} jours`);
}

async function deletePresence(db, employeId, periodeId, user) {
  await assertOuverte(db, periodeId);
  await db.query('DELETE FROM paie.PresencePeriode WHERE EmployeId=@e AND PeriodeId=@p', { e: employeId, p: periodeId });
  await audit(db, user, 'SUPPRESSION', 'PresencePeriode', null, `emp ${employeId} période ${periodeId}`);
}

// ───────────────────────── Reprise des cumuls de l'année ─────────────────────────
const listCumuls = (db, annee) => db.query(`
  SELECT c.EmployeId, e.Matricule, e.Nom, e.Prenom, c.Annee, c.JusquAuMois, c.NbMois, c.BrutImposable, c.BrutCfceTrimf,
         c.IrRetenu, c.TrimfRetenu, c.Commentaire
  FROM paie.CumulAnterieur c JOIN paie.Employe e ON e.Id = c.EmployeId
  WHERE c.Annee = @a ORDER BY e.Nom, e.Prenom`, { a: Number(annee) });

/** Valide et normalise une reprise de cumuls (lève une erreur lisible sinon). */
function normaliserCumul(d) {
  const annee = Math.trunc(num(d.Annee));
  const jusqu = Math.trunc(num(d.JusquAuMois));
  const nb = Math.trunc(num(d.NbMois));
  if (!(annee >= 2000 && annee <= 2100)) throw new Error('Année invalide.');
  if (!(jusqu >= 1 && jusqu <= 11)) throw new Error('« Arrêté à fin de » : un mois de janvier à novembre.');
  if (!(nb >= 1 && nb <= jusqu)) throw new Error(`Nombre de mois payés : entre 1 et ${jusqu}.`);
  // un montant laissé vide n'est jamais compris comme 0 : il doit être saisi (0 si aucun)
  const requis = (v) => (v === '' || v == null ? NaN : Number(v));
  const bi = requis(d.BrutImposable);
  const bcf = d.BrutCfceTrimf === '' || d.BrutCfceTrimf == null ? bi : requis(d.BrutCfceTrimf);
  const ir = requis(d.IrRetenu);
  const trimf = requis(d.TrimfRetenu);
  for (const [v, l] of [[bi, 'Brut imposable cumulé'], [bcf, 'Assiette CFCE/TRIMF cumulée'], [ir, 'IR déjà retenu'], [trimf, 'TRIMF déjà retenue']]) {
    if (!Number.isFinite(v) || v < 0) throw new Error(`${l} : un montant positif ou nul est attendu (0 si aucun).`);
  }
  return { annee, jusqu, nb, bi: Math.round(bi), bcf: Math.round(bcf), ir: Math.round(ir), trimf: Math.round(trimf), com: String(d.Commentaire || '').slice(0, 200) || null };
}

async function saveCumul(db, d, user) {
  const v = normaliserCumul(d);
  const emp = (await db.query('SELECT Id FROM paie.Employe WHERE Id=@e', { e: Number(d.EmployeId) }))[0];
  if (!emp) throw new Error('Employé introuvable.');
  await db.query(`MERGE paie.CumulAnterieur AS t USING (SELECT @e AS EmployeId, @a AS Annee) AS s
    ON t.EmployeId = s.EmployeId AND t.Annee = s.Annee
    WHEN MATCHED THEN UPDATE SET JusquAuMois=@j, NbMois=@n, BrutImposable=@bi, BrutCfceTrimf=@bcf, IrRetenu=@ir, TrimfRetenu=@tr, Commentaire=@c, SaisiLe=SYSDATETIME()
    WHEN NOT MATCHED THEN INSERT (EmployeId, Annee, JusquAuMois, NbMois, BrutImposable, BrutCfceTrimf, IrRetenu, TrimfRetenu, Commentaire)
      VALUES (@e, @a, @j, @n, @bi, @bcf, @ir, @tr, @c);`,
  { e: Number(d.EmployeId), a: v.annee, j: v.jusqu, n: v.nb, bi: v.bi, bcf: v.bcf, ir: v.ir, tr: v.trimf, c: v.com });
  await audit(db, user, 'MODIFICATION', 'CumulAnterieur', Number(d.EmployeId),
    `année ${v.annee}, mois 1-${v.jusqu} (${v.nb} payés) : brut imposable ${v.bi}, IR ${v.ir}, TRIMF ${v.trimf}`);
}

async function deleteCumul(db, employeId, annee, user) {
  await db.query('DELETE FROM paie.CumulAnterieur WHERE EmployeId=@e AND Annee=@a', { e: Number(employeId), a: Number(annee) });
  await audit(db, user, 'SUPPRESSION', 'CumulAnterieur', Number(employeId), `année ${annee}`);
}

/** Import en lot (collé depuis Excel) : une ligne = un employé repéré par son matricule. Les lignes valides sont importées, les autres signalées. */
async function importCumuls(db, d, user) {
  const emps = await db.query('SELECT Id, Matricule FROM paie.Employe');
  const parMat = new Map(emps.map((e) => [String(e.Matricule).trim().toLowerCase(), e.Id]));
  const erreurs = [];
  let importes = 0;
  for (const [i, l] of (d.lignes || []).entries()) {
    const mat = String(l.Matricule || '').trim();
    try {
      const id = parMat.get(mat.toLowerCase());
      if (!id) throw new Error(`matricule « ${mat} » introuvable`);
      await saveCumul(db, { ...l, EmployeId: id, Annee: d.Annee, JusquAuMois: d.JusquAuMois }, user);
      importes += 1;
    } catch (e) { erreurs.push({ ligne: i + 1, matricule: mat, message: e.message }); }
  }
  return { importes, erreurs };
}

// ───────────────────────── Calcul de la paie ─────────────────────────
async function loadParams(run, dateIso) {
  const rows = await run('SELECT Code, Valeur FROM paie.ParametreLegal WHERE DateDebut<=@d AND (DateFin IS NULL OR DateFin>=@d) ORDER BY DateDebut', { d: dateIso });
  const ir = await run('SELECT TrancheMin, TrancheMax, Taux FROM paie.BaremeIR WHERE DateDebut<=@d AND (DateFin IS NULL OR DateFin>=@d) ORDER BY TrancheMin', { d: dateIso });
  const tr = await run('SELECT SalaireMin, SalaireMax, Montant FROM paie.BaremeTRIMF WHERE DateDebut<=@d AND (DateFin IS NULL OR DateFin>=@d) ORDER BY SalaireMin', { d: dateIso });
  return calc.makeParams(rows, ir, tr);
}

async function unverifiedCount(db) {
  const r = await db.query(`SELECT (SELECT COUNT(*) FROM paie.ParametreLegal WHERE Verifie=0 AND DateFin IS NULL)
    + (SELECT COUNT(*) FROM paie.BaremeIR WHERE Verifie=0 AND DateFin IS NULL) AS n`);
  return r[0].n;
}

/** Libellé du 13ème mois : sa composition si elle tient sur la ligne, sinon le nombre de rubriques. */
function libelleTreizieme(base, parts, fraction) {
  const pr = fraction < 1 ? ` ; prorata ${String(Math.round(fraction * 1000) / 10).replace('.', ',')} % de l'année` : '';
  const complet = `${base} (${parts.join(' + ')}${pr})`;
  if (complet.length <= 100) return complet;
  return `${base} (${parts.length} rubriques${pr})`;
}

/** Libellé de ligne de bulletin limité à 100 caractères (taille de la colonne). */
const libelleCourt = (l) => { const t = String(l || ''); return t.length <= 100 ? t : `${t.slice(0, 99)}…`; };

/**
 * Calcule les bulletins d'une période. `employeIds` (facultatif) : ne recalcule que ces employés ;
 * les bulletins des autres restent tels quels (l'IR en cumul ne dépend que des mois précédents du même employé).
 */
async function calculerPeriode(db, periodeId, user, employeIds) {
  const choix = Array.isArray(employeIds) && employeIds.length ? new Set(employeIds.map(Number)) : null;
  const nonVerifies = await unverifiedCount(db);
  const avertissements = [];
  const count = await db.tx(async (run) => {
    const per = (await run('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id=@id', { id: periodeId }))[0];
    if (!per) throw new Error('Période introuvable.');
    if (per.Cloturee) throw new Error('Cette période est clôturée : recalcul impossible.');
    const travail = (await run('SELECT TOP 1 Id, Annee, Mois FROM paie.PeriodePaie WHERE Cloturee = 0 ORDER BY Annee, Mois'))[0];
    if (travail && Number(travail.Id) !== Number(per.Id)) throw new Error(`Seule la période ${nomPeriode(travail)} (ouverte) peut être calculée. Clôturez-la d'abord.`);
    const { debut, fin } = monthBounds(per.Annee, per.Mois);
    const p = await loadParams(run, debut);
    const rub = Object.fromEntries((await run('SELECT Id, Code, Libelle, Ordre FROM paie.Rubrique')).map((r) => [r.Code, r]));
    // Convention collective : prime d'ancienneté calculée automatiquement si l'entreprise l'a choisi
    const conv = await convention.enVigueur(run, fin);
    const regleAnc = conv.primeAncienneteAuto ? conv.regles.ANCIENNETE || null : null;
    let rubAnc = null; let grilleAnc = null; let minimumsCat = null;
    if (regleAnc) {
      rubAnc = (await run(`SELECT Id, Code, Libelle, Imposable, SoumisCotisation, SoumisCfceTrimf, PlafondExoneration, ProrataJours, Ordre
        FROM paie.Rubrique WHERE Code = N'PRIME_ANC'`))[0];
      if (!rubAnc) throw new Error("Rubrique « PRIME_ANC » (prime d'ancienneté) introuvable : elle sert au calcul automatique de la convention.");
      grilleAnc = await convention.grille(run, conv.convention.Id, fin);
      minimumsCat = new Map((await run('SELECT Code, SalaireMinimum FROM paie.Categorie WHERE SalaireMinimum > 0')).map((c) => [String(c.Code).toUpperCase(), Number(c.SalaireMinimum)]));
    }

    // 13ème mois : versé avec la paie du mois choisi par l'entreprise
    const cfgTreiz = await treizieme.lire(run);
    const moisTreiz = !!(cfgTreiz && cfgTreiz.actif && per.Mois === cfgTreiz.mois);
    let rubTreiz = null;
    if (moisTreiz) {
      rubTreiz = (await run(`SELECT Id, Code, Libelle, Imposable, SoumisCotisation, SoumisCfceTrimf, PlafondExoneration, Ordre
        FROM paie.Rubrique WHERE Code = N'TREIZIEME'`))[0];
      if (!rubTreiz) throw new Error("Rubrique « 13ème mois » introuvable : relancez l'application pour appliquer la mise à jour.");
    }
    let ctxPrets = null;   // retenues antérieures et remboursements des prêts, chargés au premier prêt rencontré
    let employes = await run(`
      SELECT e.Id, e.Matricule, e.Nom, e.Prenom, e.EstCadre, e.NombreParts, e.SituationFamiliale, e.ConjointTravaille, e.DateSortie,
             e.DateEmbauche, e.DateAnciennete, k.SalaireBase, k.HeuresMensuelles, k.Categorie
      FROM paie.Employe e
      CROSS APPLY (SELECT TOP 1 SalaireBase, HeuresMensuelles, Categorie FROM paie.Contrat c WHERE c.EmployeId = e.Id AND c.EstActif = 1
                   AND c.DateDebut <= @fin AND (c.DateFin IS NULL OR c.DateFin >= @debut) ORDER BY c.DateDebut DESC) k
      WHERE e.Actif = 1 AND e.DateEmbauche <= @fin AND (e.DateSortie IS NULL OR e.DateSortie >= @debut)`, { debut, fin });
    // Employés exclus de ce mois de paie : pas de salaire, pas de bulletin
    let exclus = [];
    try { exclus = (await run('SELECT EmployeId FROM paie.ExclusionPaie WHERE PeriodeId = @p', { p: periodeId })).map((x) => Number(x.EmployeId)); } catch (err) { exclus = []; }
    if (exclus.length) {
      const ex = new Set(exclus);
      for (const id of ex) await run('DELETE FROM paie.BulletinPaie WHERE EmployeId=@id AND PeriodeId=@per', { id, per: periodeId });
      if (choix && [...choix].every((id) => ex.has(id))) throw new Error("Les employés choisis sont exclus de ce mois de paie : réintégrez-les d'abord (Paie mensuelle > Exclus du mois).");
      employes = employes.filter((e) => !ex.has(Number(e.Id)));
    }
    if (choix) {
      employes = employes.filter((e) => choix.has(Number(e.Id)));
      if (!employes.length) throw new Error("Aucun des employés choisis n'est à payer ce mois-ci (inactif, sans contrat en cours, ou entré/sorti hors du mois).");
    }

    // Cumuls de l'année (bulletins des mois précédents) : base de la retenue d'IR et de TRIMF en cumul annuel
    const cumuls = new Map((await run(`
      SELECT b.EmployeId, COUNT(*) AS Nb, SUM(ISNULL(b.BrutImposable, b.Brut)) AS BrutImposable,
             SUM(ISNULL(b.BrutCfceTrimf, ISNULL(b.BrutImposable, b.Brut))) AS BrutCfceTrimf,
             SUM(b.ImpotRevenu) AS Ir, SUM(b.TRIMF) AS Trimf
      FROM paie.BulletinPaie b JOIN paie.PeriodePaie pp ON pp.Id = b.PeriodeId
      WHERE pp.Annee = @annee AND pp.Mois < @mois
        -- les mois couverts par une reprise de cumuls ne sont pas comptés deux fois
        AND pp.Mois > ISNULL((SELECT c.JusquAuMois FROM paie.CumulAnterieur c WHERE c.EmployeId = b.EmployeId AND c.Annee = pp.Annee AND c.JusquAuMois < @mois), 0)
      GROUP BY b.EmployeId`, { annee: per.Annee, mois: per.Mois }))
      .map((x) => [x.EmployeId, { nb: Number(x.Nb), brutImposable: Number(x.BrutImposable), brutCfceTrimf: Number(x.BrutCfceTrimf), ir: Number(x.Ir), trimf: Number(x.Trimf) }]));

    // Reprise des cumuls : paie de janvier au mois « JusquAuMois » versée avant l'utilisation de l'application
    for (const x of await run(`SELECT EmployeId, NbMois, BrutImposable, BrutCfceTrimf, IrRetenu, TrimfRetenu
      FROM paie.CumulAnterieur WHERE Annee = @annee AND JusquAuMois < @mois`, { annee: per.Annee, mois: per.Mois })) {
      const c = cumuls.get(x.EmployeId) || { nb: 0, brutImposable: 0, brutCfceTrimf: 0, ir: 0, trimf: 0 };
      c.nb += Number(x.NbMois); c.brutImposable += Number(x.BrutImposable); c.brutCfceTrimf += Number(x.BrutCfceTrimf);
      c.ir += Number(x.IrRetenu); c.trimf += Number(x.TrimfRetenu);
      cumuls.set(x.EmployeId, c);
    }

    // Jours travaillés du mois par employé (absent = mois complet, aucune proratisation)
    const presences = new Map((await run('SELECT EmployeId, JoursTravailles FROM paie.PresencePeriode WHERE PeriodeId = @per', { per: periodeId })).map((x) => [x.EmployeId, Number(x.JoursTravailles)]));

    for (const e of employes) {
      let lignes = await run(`
        SELECT r.Id AS RubriqueId, r.Code, r.Libelle, r.Type, r.ModeCalcul, r.Imposable, r.SoumisCotisation, r.SoumisCfceTrimf, r.PlafondExoneration, r.Ordre, r.ProrataJours,
               r.BaseRetenue, r.Majoration, er.Montant, er.Taux, er.MontantPret, er.DureeMois, er.DateDebut, NULL AS Quantite, 0 AS EstVariable, er.Id AS AffectationId
        FROM paie.EmployeRubrique er JOIN paie.Rubrique r ON r.Id = er.RubriqueId
        WHERE er.EmployeId=@id AND er.Actif=1 AND er.DateDebut<=@fin AND (er.DateFin IS NULL OR er.DateFin>=@debut)
        UNION ALL
        SELECT r.Id, r.Code, r.Libelle, r.Type, r.ModeCalcul, r.Imposable, r.SoumisCotisation, r.SoumisCfceTrimf, r.PlafondExoneration, r.Ordre, r.ProrataJours,
               r.BaseRetenue, r.Majoration, ISNULL(v.Montant,0) AS Montant, NULL AS Taux, NULL AS MontantPret, NULL AS DureeMois, NULL AS DateDebut, v.Quantite, 1 AS EstVariable, NULL AS AffectationId
        FROM paie.VariablePaie v JOIN paie.Rubrique r ON r.Id = v.RubriqueId
        WHERE v.EmployeId=@id AND v.PeriodeId=@per`, { id: e.Id, debut, fin, per: periodeId });

      // Une rubrique n'apparaît qu'une fois par mois : la variable du mois remplace le montant affecté
      lignes = rubriques.fusionnerVariables(lignes);

      // Prêts : la mensualité du mois (n/durée) remplace le montant, selon le reste dû (retenues des mois
      // précédents et remboursements anticipés déduits) ; hors durée du prêt ou prêt soldé, aucune retenue
      for (let i = lignes.length - 1; i >= 0; i--) {
        const l = lignes[i];
        if (!(Number(l.MontantPret) > 0)) continue;
        const dd = isoDate(l.DateDebut instanceof Date ? l.DateDebut.toISOString() : l.DateDebut);
        const idx = (per.Annee * 12 + per.Mois) - (Number(dd.slice(0, 4)) * 12 + Number(dd.slice(5, 7)));
        if (!ctxPrets) ctxPrets = { ret: await prets.retenuesAnterieures(run, per.Annee, per.Mois), rembs: await prets.tousRemboursements(run) };
        const rb = prets.remboursementsJusqua(ctxPrets.rembs.get(Number(l.AffectationId)) || [], fin);
        const reste = Number(l.MontantPret) - (ctxPrets.ret.get(Number(l.AffectationId)) || 0) - rb.total;
        const mens = prets.mensualite({ montant: l.MontantPret, duree: l.DureeMois, idx, reste, option: rb.option });
        if (mens <= 0) { lignes.splice(i, 1); continue; }
        l.Montant = mens; l.Libelle = `${l.Libelle} (${idx + 1}/${l.DureeMois})`;
      }
      // Prime d'ancienneté de la convention : remplace toute saisie manuelle de la rubrique PRIME_ANC
      if (regleAnc) {
        lignes = lignes.filter((l) => l.Code !== 'PRIME_ANC');
        const annees = convention.anneesCompletes(e.DateAnciennete || e.DateEmbauche, fin);
        const taux = convention.tauxAnciennete(regleAnc, annees);
        if (taux > 0) {
          const cat = String(e.Categorie || '').toUpperCase();
          const base = regleAnc.base === 'SALAIRE_BASE' ? Number(e.SalaireBase) : (grilleAnc.get(cat) || minimumsCat.get(cat) || 0);
          if (!(base > 0)) {
            avertissements.push(`${e.Matricule} ${e.Nom} ${e.Prenom} : prime d'ancienneté non calculée (${annees} ans) — ${cat ? `catégorie « ${cat} » absente de la grille` : 'aucune catégorie dans le contrat'}.`);
          } else {
            lignes.push({ RubriqueId: rubAnc.Id, Code: 'PRIME_ANC', Libelle: `${rubAnc.Libelle} (${annees} ans)`, Type: 'GAIN', ModeCalcul: 'AUTO',
              Imposable: rubAnc.Imposable, SoumisCotisation: rubAnc.SoumisCotisation, SoumisCfceTrimf: rubAnc.SoumisCfceTrimf, PlafondExoneration: rubAnc.PlafondExoneration,
              ProrataJours: rubAnc.ProrataJours, Ordre: rubAnc.Ordre, Montant: Math.round(base * taux / 100), Taux: null, BaseCalculee: base, TauxCalcule: taux });
          }
        }
      }
      // Acomptes versés à retenir sur cette paie : une ligne de retenue par acompte
      const acomptes = await run('SELECT DateVersement, Montant FROM paie.Acompte WHERE EmployeId = @id AND PeriodeId = @per ORDER BY DateVersement, Id', { id: e.Id, per: periodeId });
      if (acomptes.length) {
        if (!rub.AVANCE) throw new Error("Rubrique « AVANCE » introuvable : elle sert à retenir les acomptes.");
        for (const a of acomptes) {
          lignes.push({ RubriqueId: rub.AVANCE.Id, Code: 'AVANCE', Libelle: `Acompte versé le ${frDate(a.DateVersement)}`, Type: 'RETENUE', ModeCalcul: 'AUTO', BaseRetenue: 'NET_APRES_IMPOT', Ordre: rub.AVANCE.Ordre, Montant: Number(a.Montant), Taux: null });
        }
      }
      const sb = rub.SALBASE;
      lignes.unshift({ RubriqueId: sb.Id, Code: sb.Code, Libelle: sb.Libelle, Type: 'GAIN', ModeCalcul: 'AUTO', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, PlafondExoneration: 0, ProrataJours: true, Ordre: sb.Ordre, Montant: Number(e.SalaireBase), Taux: null });
      // 13ème mois : hors mois de versement, une affectation de la rubrique est ignorée ; au mois de versement,
      // un montant affecté à l'employé (forfait individuel) l'emporte, sinon calcul selon les paramètres
      if (cfgTreiz && cfgTreiz.actif && !moisTreiz) lignes = lignes.filter((l) => l.Code !== treizieme.CODE);
      if (moisTreiz) for (const l of lignes) if (l.Code === treizieme.CODE) l.Libelle = `${String(l.Libelle).replace(/\s*\(.*\)\s*$/, '')} (montant propre à l'agent)`;
      if (moisTreiz && !lignes.some((l) => l.Code === treizieme.CODE)) {
        const t = treizieme.calculer(cfgTreiz, { lignes, salaireBase: Number(e.SalaireBase), dateEmbauche: e.DateEmbauche, annee: per.Annee });
        if (t.montant > 0) {
          lignes.push({ RubriqueId: rubTreiz.Id, Code: treizieme.CODE, Type: 'GAIN', ModeCalcul: 'AUTO',
            // le libellé dit de quoi le montant est fait : le bulletin s'explique de lui-même
            Libelle: libelleTreizieme(rubTreiz.Libelle, cfgTreiz.mode === 'FORFAIT' ? ['forfait'] : t.parts, t.fraction),
            Imposable: rubTreiz.Imposable, SoumisCotisation: rubTreiz.SoumisCotisation, SoumisCfceTrimf: rubTreiz.SoumisCfceTrimf, PlafondExoneration: rubTreiz.PlafondExoneration,
            ProrataJours: false, Ordre: rubTreiz.Ordre, Montant: t.montant, Taux: null,
            BaseCalculee: t.fraction < 1 ? Math.round(t.montant / t.fraction) : null, TauxCalcule: t.fraction < 1 ? Math.round(t.fraction * 1000) / 10 : null });
        }
      }
      // Absences non rémunérées approuvées : retenue = salaire de base / diviseur x jours, qui réduit le brut
      const absences = await run(`SELECT c.DateDebut, c.DateFin, c.NombreJours FROM paie.Conge c
        JOIN paie.TypeConge t ON t.Id = c.TypeCongeId
        WHERE c.EmployeId = @id AND t.Remunere = 0 AND c.Statut IN (N'APPROUVE', N'PRIS') AND c.DateDebut <= @fin AND c.DateFin >= @debut`, { id: e.Id, debut, fin });
      const joursAbs = Math.round(absences.reduce((n, c) => n + conges.joursDansPeriode({ debut: c.DateDebut, fin: c.DateFin, nombreJours: c.NombreJours }, debut, fin), 0) * 10) / 10;
      if (joursAbs > 0) {
        if (!rub.ABS_NR) throw new Error("Rubrique « Absences non rémunérées » introuvable : relancez l'application.");
        const montantAbs = Math.min(Number(e.SalaireBase), Math.round(Number(e.SalaireBase) / p.get('ABSENCE_DIVISEUR') * joursAbs));
        lignes.splice(1, 0, { RubriqueId: rub.ABS_NR.Id, Code: 'ABS_NR', Libelle: `Absences non rémunérées (${joursAbs} j)`, Type: 'GAIN', ModeCalcul: 'AUTO', Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, PlafondExoneration: 0, Ordre: rub.ABS_NR.Ordre, Montant: -montantAbs, Taux: null });
      }
      const dSortie = isoDate(e.DateSortie instanceof Date ? e.DateSortie.toISOString() : e.DateSortie);
      const sortieMois = dSortie && dSortie >= debut && dSortie <= fin;
      const ass = rubriques.calculerAssiettes(lignes, Number(e.SalaireBase), p, { jours: presences.has(e.Id) ? presences.get(e.Id) : null, heuresMensuelles: Number(e.HeuresMensuelles) || null });
      const { gains, retenues } = ass;
      const r = calc.calculer({
        brut: ass.brut, brutCotisable: ass.brutCotisable, brutImposable: ass.brutImposable, brutCfceTrimf: ass.brutCfceTrimf,
        estCadre: !!e.EstCadre, parts: Number(e.NombreParts),
        partsTrimf: calcPartsTrimf({ situation: e.SituationFamiliale, conjointTravaille: !!e.ConjointTravaille }), autresRetenues: ass.autresRetenues,
        cumul: cumuls.get(e.Id) || null,
        // Départ dans le mois (solde de tout compte) ou décembre : régularisation de l'IR et de la TRIMF de l'année
        sortie: !!sortieMois, regularisation: !!sortieMois || per.Mois === 12,
      }, p);

      await run('DELETE FROM paie.BulletinPaie WHERE EmployeId=@id AND PeriodeId=@per', { id: e.Id, per: periodeId });
      const bid = (await run(`INSERT INTO paie.BulletinPaie (EmployeId, PeriodeId, SalaireBase, Brut, BaseImposable, BaseIPRES,
          TotalCotisSalariales, TotalCotisPatronales, ImpotRevenu, TRIMF, AutresRetenues, Net, CoutEmployeur, NombreParts, BrutImposable, BrutCfceTrimf)
        OUTPUT INSERTED.Id VALUES (@e,@per,@sb,@brut,@bi,@bip,@ts,@tp,@ir,@trimf,@ar,@net,@cout,@parts,@bimp,@bcf)`, {
        e: e.Id, per: periodeId, sb: Number(e.SalaireBase), brut: r.brut, bi: r.baseImposable, bip: r.baseIPRES,
        ts: r.totalCotisSal, tp: r.totalCotisPat, ir: r.ir, trimf: r.trimf, ar: r.autresRetenues, net: r.net, cout: r.coutEmployeur, parts: Number(e.NombreParts), bimp: r.brutImposable, bcf: r.brutCfceTrimf,
      }))[0].Id;

      const ins = (rubId, lib, ordre, base, taux, gain, ret, pat) => run(
        `INSERT INTO paie.LigneBulletin (BulletinId, RubriqueId, Libelle, Base, Taux, MontantGain, MontantRetenue, MontantPatronal, Ordre)
         VALUES (@b,@r,@l,@base,@taux,@g,@ret,@pat,@o)`, { b: bid, r: rubId, l: libelleCourt(lib), base, taux, g: gain, ret, pat, o: ordre });
      const cot = (code, base, paramTaux, sal, pat) => {
        if (!sal && !pat) return null;
        const ri = rub[code];
        return ins(ri.Id, ri.Libelle, ri.Ordre, base, p.get(paramTaux), 0, sal, pat);
      };
      for (const g of gains) await ins(g.RubriqueId, g.Libelle, g.Ordre, g.BaseCalculee, g.TauxCalcule, Number(g.Montant), 0, 0);
      await cot('IPRES_RG_SAL', r.baseIPRES, 'IPRES_RG_SAL', r.rgSal, 0);
      await cot('IPRES_RCC_SAL', null, 'IPRES_RCC_SAL', r.rccSal, 0);
      await cot('IPM_SAL', r.baseIPM, 'IPM_SAL', r.ipmSal, 0);
      const suffixe = sortieMois ? ' - régularisation de fin de contrat' : (per.Mois === 12 ? ' - régularisation annuelle' : '');
      if (r.ir !== 0) await ins(rub.IR.Id, rub.IR.Libelle + suffixe, rub.IR.Ordre, r.baseImposable, null, 0, r.ir, 0);
      if (r.trimf !== 0) await ins(rub.TRIMF.Id, rub.TRIMF.Libelle + suffixe, rub.TRIMF.Ordre, null, null, 0, r.trimf, 0);
      for (const t of retenues) await ins(t.RubriqueId, t.Libelle, t.Ordre, null, null, 0, Number(t.Montant), 0);
      await cot('IPRES_RG_PAT', r.baseIPRES, 'IPRES_RG_PAT', 0, r.rgPat);
      await cot('IPRES_RCC_PAT', null, 'IPRES_RCC_PAT', 0, r.rccPat);
      await cot('IPM_PAT', r.baseIPM, 'IPM_PAT', 0, r.ipmPat);
      await cot('CSS_PF_PAT', null, 'CSS_PF_PAT', 0, r.cssPf);
      await cot('CSS_ATMP_PAT', null, 'CSS_ATMP_PAT', 0, r.cssAtmp);
      await cot('CFCE_PAT', r.baseCfceTrimf, 'CFCE_PAT', 0, r.cfce);
    }
    return employes.length;
  });
  await audit(db, user, 'CALCUL', 'PeriodePaie', periodeId, choix ? `${count} bulletin(s) recalculé(s) (employés choisis)` : `${count} bulletins`);
  return { count, nonVerifies, avertissements };
}

const journal = (db, periodeId) => db.query(`
  SELECT b.Id, b.EmployeId, e.Matricule, e.Nom, e.Prenom, b.Brut, b.TotalCotisSalariales, b.ImpotRevenu, b.TRIMF,
         b.AutresRetenues, b.Net, b.TotalCotisPatronales, b.CoutEmployeur
  FROM paie.BulletinPaie b JOIN paie.Employe e ON e.Id = b.EmployeId
  WHERE b.PeriodeId = @p ORDER BY e.Nom, e.Prenom`, { p: periodeId });

/** Détail complet des bulletins d'une période (ou d'un seul bulletin) : sert au PDF et à l'écran de détail. */
/**
 * Cumuls de l'année, de janvier au mois du bulletin inclus : bulletins de l'application + reprise des cumuls
 * (paie versée avant PaieGestion, qui ne connaît que l'imposable, l'IR et la TRIMF). Map EmployeId → cumuls.
 */
async function cumulsAnnuels(db, per, employeIds) {
  const filtre = employeIds && employeIds.length ? `AND b.EmployeId IN (${employeIds.map((x) => Number(x)).join(',')})` : '';
  const out = new Map();
  const ajoute = (id, k, v) => { const c = out.get(id) || { mois: 0, Brut: 0, BaseImposable: 0, TotalCotisSalariales: 0, ImpotRevenu: 0, TRIMF: 0, Net: 0, reprise: false }; c[k] += Number(v || 0); out.set(id, c); };
  for (const r of await db.query(`SELECT b.EmployeId, COUNT(*) AS n, SUM(b.Brut) AS Brut, SUM(b.BaseImposable) AS BaseImposable, SUM(b.TotalCotisSalariales) AS Cot,
      SUM(b.ImpotRevenu) AS IR, SUM(b.TRIMF) AS TRIMF, SUM(b.Net) AS Net
    FROM paie.BulletinPaie b JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
    WHERE p.Annee = @a AND p.Mois <= @m ${filtre} GROUP BY b.EmployeId`, { a: per.Annee, m: per.Mois })) {
    ajoute(r.EmployeId, 'mois', r.n); ajoute(r.EmployeId, 'Brut', r.Brut); ajoute(r.EmployeId, 'BaseImposable', r.BaseImposable);
    ajoute(r.EmployeId, 'TotalCotisSalariales', r.Cot); ajoute(r.EmployeId, 'ImpotRevenu', r.IR); ajoute(r.EmployeId, 'TRIMF', r.TRIMF); ajoute(r.EmployeId, 'Net', r.Net);
  }
  for (const x of await db.query(`SELECT b.EmployeId, b.NbMois, b.BrutImposable, b.IrRetenu, b.TrimfRetenu FROM paie.CumulAnterieur b
    WHERE b.Annee = @a AND b.JusquAuMois < @m ${filtre}`, { a: per.Annee, m: per.Mois })) {
    if (!out.has(x.EmployeId)) continue;
    ajoute(x.EmployeId, 'mois', x.NbMois); ajoute(x.EmployeId, 'BaseImposable', x.BrutImposable); ajoute(x.EmployeId, 'ImpotRevenu', x.IrRetenu); ajoute(x.EmployeId, 'TRIMF', x.TrimfRetenu);
    out.get(x.EmployeId).reprise = true;
  }
  return out;
}

async function getBulletins(db, periodeId, bulletinId) {
  const per = (await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id=@id', { id: periodeId }))[0];
  if (!per) throw new Error('Période introuvable.');
  const entreprise = (await db.query('SELECT * FROM paie.Entreprise WHERE Id = 1'))[0] || { Nom: '' };
  const bulletins = await db.query(`
    SELECT b.*, e.Matricule, e.Nom, e.Prenom, e.DateEmbauche, e.SituationFamiliale, e.NombreEnfants, e.EstCadre,
           e.NumeroIPRES, e.NumeroCSS, e.ModePaiement, e.Banque, e.NumeroCompte, p.Libelle AS Poste, d.Libelle AS Departement,
           k.Categorie, k.Echelon, cat.Libelle AS CategorieLibelle, cl.Libelle AS ClasseLibelle
    FROM paie.BulletinPaie b JOIN paie.Employe e ON e.Id = b.EmployeId
    LEFT JOIN paie.Poste p ON p.Id = e.PosteId LEFT JOIN paie.Departement d ON d.Id = e.DepartementId
    -- catégorie et classe du contrat en vigueur à la fin du mois du bulletin (avenants)
    OUTER APPLY (SELECT TOP 1 c.Categorie, c.Echelon FROM paie.Contrat c WHERE c.EmployeId = e.Id AND c.EstActif = 1 AND c.DateDebut <= @fin ORDER BY c.DateDebut DESC) k
    LEFT JOIN paie.Categorie cat ON cat.Code = k.Categorie
    LEFT JOIN paie.ClasseProfessionnelle cl ON cl.Code = k.Echelon
    WHERE b.PeriodeId = @p AND (@b IS NULL OR b.Id = @b) ORDER BY e.Nom, e.Prenom`, { p: periodeId, b: bulletinId || null, fin: monthBounds(per.Annee, per.Mois).fin });
  const lignes = await db.query(`
    SELECT l.BulletinId, l.Libelle, l.Base, l.Taux, l.MontantGain, l.MontantRetenue, l.MontantPatronal,
           -- le « taux » d'une rubrique proratisée est un nombre de JOURS travaillés (affiché « 15 j » et non « 15 % »)
           CASE WHEN l.Taux IS NOT NULL AND l.MontantGain <> 0 AND (r.ProrataJours = 1 OR r.Code = N'SALBASE')
                 AND pr.JoursTravailles IS NOT NULL AND l.Taux = pr.JoursTravailles THEN 1 ELSE 0 END AS TauxEnJours
    FROM paie.LigneBulletin l JOIN paie.BulletinPaie b ON b.Id = l.BulletinId
    LEFT JOIN paie.Rubrique r ON r.Id = l.RubriqueId
    LEFT JOIN paie.PresencePeriode pr ON pr.EmployeId = b.EmployeId AND pr.PeriodeId = b.PeriodeId
    WHERE b.PeriodeId = @p AND (@b IS NULL OR b.Id = @b) ORDER BY l.BulletinId, l.Ordre, l.Id`, { p: periodeId, b: bulletinId || null });
  const soldes = new Map((await soldesAt(db, monthBounds(per.Annee, per.Mois).fin)).map((x) => [x.EmployeId, x]));
  const cumuls = await cumulsAnnuels(db, per, bulletinId ? bulletins.map((b) => b.EmployeId) : null);
  for (const b of bulletins) {
    b.lignes = lignes.filter((l) => l.BulletinId === b.Id); b.conge = soldes.get(b.EmployeId) || null;
    b.cumuls = cumuls.get(b.EmployeId) || null;
  }
  return { periode: per, entreprise, bulletins };
}

// ───────────────────────── Paramètres légaux ─────────────────────────
const TABLES = {
  param: { table: 'ParametreLegal', cols: { Code: 'str50', Libelle: 'str200', Valeur: 'num', DateDebut: 'date', DateFin: 'date', Source: 'str200', Verifie: 'bit' }, order: 'Code, DateDebut' },
  ir: { table: 'BaremeIR', cols: { TrancheMin: 'num', TrancheMax: 'numnull', Taux: 'num', DateDebut: 'date', DateFin: 'date', Verifie: 'bit' }, order: 'DateDebut, TrancheMin' },
  trimf: { table: 'BaremeTRIMF', cols: { SalaireMin: 'num', SalaireMax: 'numnull', Montant: 'num', DateDebut: 'date', DateFin: 'date', Verifie: 'bit' }, order: 'DateDebut, SalaireMin' },
};

async function listParams(db) {
  return {
    param: await db.query(`SELECT * FROM paie.ParametreLegal ORDER BY ${TABLES.param.order}`),
    ir: await db.query(`SELECT * FROM paie.BaremeIR ORDER BY ${TABLES.ir.order}`),
    trimf: await db.query(`SELECT * FROM paie.BaremeTRIMF ORDER BY ${TABLES.trimf.order}`),
  };
}

function coerce(kind, v) {
  switch (kind) {
    case 'num': { const n = Number(v); if (!Number.isFinite(n)) throw new Error('Valeur numérique invalide.'); return n; }
    case 'numnull': return v === '' || v == null ? null : coerce('num', v);
    case 'date': return v ? (isoDate(v) || (() => { throw new Error('Date invalide (AAAA-MM-JJ).'); })()) : null;
    case 'bit': return v ? 1 : 0;
    case 'str50': return str(v, 50);
    default: return str(v, 200);
  }
}

async function saveRow(db, kind, d, user) {
  const def = TABLES[kind];
  if (!def) throw new Error('Table inconnue.');   // jamais de SQL construit depuis une entrée libre
  const names = Object.keys(def.cols);
  const vals = {};
  for (const n of names) vals[n] = coerce(def.cols[n], d[n]);
  if (!vals.DateDebut) throw new Error('La date de début est obligatoire.');
  if (kind === 'param' && !vals.Code) throw new Error('Le code est obligatoire.');
  if (d.Id) {
    await db.query(`UPDATE paie.${def.table} SET ${names.map((n) => `${n}=@${n}`).join(', ')} WHERE Id=@Id`, { ...vals, Id: Number(d.Id) });
  } else {
    await db.query(`INSERT INTO paie.${def.table} (${names.join(',')}) VALUES (${names.map((n) => '@' + n).join(',')})`, vals);
  }
  await audit(db, user, d.Id ? 'MODIFICATION' : 'CREATION', def.table, d.Id || null, JSON.stringify(vals));
}

async function deleteRow(db, kind, id, user) {
  const def = TABLES[kind];
  if (!def) throw new Error('Table inconnue.');
  await db.query(`DELETE FROM paie.${def.table} WHERE Id=@id`, { id: Number(id) });
  await audit(db, user, 'SUPPRESSION', def.table, id, null);
}

// ───────────────────────── Entreprise ─────────────────────────
const getEntreprise = async (db) => (await db.query('SELECT * FROM paie.Entreprise WHERE Id = 1'))[0];
async function saveEntreprise(db, d, user) {
  const nom = str(d.Nom, 150);
  if (!nom) throw new Error("Le nom de l'entreprise est obligatoire.");
  await db.query(`UPDATE paie.Entreprise SET Nom=@n, Adresse=@a, Ville=@v, Telephone=@t, NINEA=@ni, NumeroIPRES=@i, NumeroCSS=@c WHERE Id=1`,
    { n: nom, a: str(d.Adresse, 200), v: str(d.Ville, 100), t: str(d.Telephone, 50), ni: str(d.NINEA, 50), i: str(d.NumeroIPRES, 50), c: str(d.NumeroCSS, 50) });
  await audit(db, user, 'MODIFICATION', 'Entreprise', 1, nom);
}

// ───────────────────────── Utilisateurs ─────────────────────────
const ROLES = ['ADMIN', 'GESTIONNAIRE', 'VALIDATEUR', 'COMPTABLE', 'LECTEUR'];
const needsAdmin = async (db) => (await db.query('SELECT COUNT(*) AS n FROM paie.Utilisateur'))[0].n === 0;
const listUsers = (db) => db.query(`SELECT u.Id, u.Login, u.NomComplet, r.Code AS Role, u.Actif, u.DernierLogin, u.DoitChangerMdp, u.TotpActif
  FROM paie.Utilisateur u JOIN paie.Role r ON r.Id = u.RoleId ORDER BY u.Login`);

function checkNewUser(d) {
  if (!/^[A-Za-z0-9._-]{3,50}$/.test(String(d.Login || ''))) throw new Error('Identifiant : 3 à 50 caractères (lettres, chiffres, . _ -).');
  if (!str(d.NomComplet, 150)) throw new Error('Le nom complet est obligatoire.');
  validatePassword(d.Password, d.Login);
}

async function createUser(db, d, user, { firstAdmin = false } = {}) {
  checkNewUser(d);
  const role = firstAdmin ? 'ADMIN' : d.Role;
  if (!ROLES.includes(role)) throw new Error('Rôle invalide.');
  const { hash, salt } = hashPassword(d.Password);
  try {
    // Compte créé par un administrateur : son titulaire choisit son propre mot de passe à la première connexion
    await db.query(`INSERT INTO paie.Utilisateur (Login, NomComplet, MotDePasseHash, Sel, RoleId, DoitChangerMdp)
      VALUES (@l, @n, @h, @s, (SELECT Id FROM paie.Role WHERE Code = @r), @c)`,
      { l: d.Login.trim(), n: str(d.NomComplet, 150), h: hash, s: salt, r: role, c: firstAdmin ? 0 : 1 });
  } catch (err) {
    if (err && (err.number === 2627 || err.number === 2601)) throw new Error('Cet identifiant existe déjà.');
    throw err;
  }
  await audit(db, user, 'CREATION', 'Utilisateur', null, `${d.Login} (${role})`);
}

async function setUserActive(db, id, actif, user) {
  if (!actif) {
    const admins = (await db.query(`SELECT COUNT(*) AS n FROM paie.Utilisateur u JOIN paie.Role r ON r.Id=u.RoleId
      WHERE r.Code='ADMIN' AND u.Actif=1 AND u.Id<>@id`, { id }))[0].n;
    const target = (await db.query('SELECT r.Code FROM paie.Utilisateur u JOIN paie.Role r ON r.Id=u.RoleId WHERE u.Id=@id', { id }))[0];
    if (target && target.Code === 'ADMIN' && admins === 0) throw new Error('Impossible de désactiver le dernier administrateur.');
  }
  await db.query('UPDATE paie.Utilisateur SET Actif=@a WHERE Id=@id', { a: actif ? 1 : 0, id });
  await audit(db, user, actif ? 'ACTIVATION' : 'DESACTIVATION', 'Utilisateur', id, null);
}

async function resetPassword(db, id, password, user) {
  const u = (await db.query('SELECT Login FROM paie.Utilisateur WHERE Id=@id', { id }))[0];
  if (!u) throw new Error('Utilisateur introuvable.');
  validatePassword(password, u.Login);
  const { hash, salt } = hashPassword(password);
  // Mot de passe provisoire : son titulaire devra le changer à la prochaine connexion
  await db.query('UPDATE paie.Utilisateur SET MotDePasseHash=@h, Sel=@s, DoitChangerMdp=1 WHERE Id=@id', { h: hash, s: salt, id });
  await audit(db, user, 'REINIT_MDP', 'Utilisateur', id, null);
}

/** Changement de son propre mot de passe : l'ancien est exigé, le nouveau doit respecter les règles et être différent. */
async function changePassword(db, user, ancien, nouveau) {
  const u = (await db.query('SELECT Id, Login, MotDePasseHash, Sel FROM paie.Utilisateur WHERE Id=@id AND Actif=1', { id: user.id }))[0];
  if (!u) throw new Error('Compte introuvable ou désactivé.');
  if (!verifyPassword(ancien, u.MotDePasseHash, u.Sel)) {
    await audit(db, user, 'ECHEC_CHANGEMENT_MDP', 'Utilisateur', u.Id, null);
    throw new Error('Mot de passe actuel incorrect.');
  }
  validatePassword(nouveau, u.Login);
  if (String(ancien) === String(nouveau)) throw new Error("Le nouveau mot de passe doit être différent de l'actuel.");
  const { hash, salt } = hashPassword(nouveau);
  await db.query('UPDATE paie.Utilisateur SET MotDePasseHash=@h, Sel=@s, DoitChangerMdp=0 WHERE Id=@id', { h: hash, s: salt, id: u.Id });
  await audit(db, user, 'CHANGEMENT_MDP', 'Utilisateur', u.Id, null);
}

/**
 * Connexion bloquée ? Vrai si l'identifiant a cumulé au moins `echecs` échecs pendant les `minutes` dernières minutes,
 * en ne comptant que ceux postérieurs à sa dernière connexion réussie, réinitialisation ou déblocage.
 */
async function connexionBloquee(db, login, { echecs, minutes }) {
  const r = (await db.query(`SELECT COUNT(*) AS n FROM paie.JournalAudit a
    WHERE a.Action = N'ECHEC_CONNEXION' AND a.Details = @d AND a.DateAction > DATEADD(MINUTE, -@m, SYSDATETIME())
      AND a.DateAction > ISNULL((SELECT MAX(j.DateAction) FROM paie.JournalAudit j JOIN paie.Utilisateur u ON u.Id = j.EntiteId
        WHERE j.Entite = N'Utilisateur' AND j.Action IN (N'CONNEXION', N'REINIT_MDP', N'DEBLOCAGE') AND u.Login = @l), '19000101')`,
  { d: `login=${login}`, m: minutes, l: login }))[0];
  return Number(r.n) >= echecs;
}

async function debloquerUtilisateur(db, id, user) {
  const u = (await db.query('SELECT Login FROM paie.Utilisateur WHERE Id=@id', { id }))[0];
  if (!u) throw new Error('Utilisateur introuvable.');
  await audit(db, user, 'DEBLOCAGE', 'Utilisateur', id, u.Login);
}

/** Journal d'audit filtré et paginé (du plus récent au plus ancien). */
async function listAudit(db, f) {
  const parPage = Math.min(Math.max(Number(f.parPage) || 50, 1), 50000);
  const page = Math.max(Number(f.page) || 1, 1);
  const p = {
    du: isoDate(f.du) || null, au: isoDate(f.au) || null,
    u: f.utilisateurId ? Number(f.utilisateurId) : null,
    a: f.action ? String(f.action).slice(0, 50) : null,
    t: f.texte ? `%${String(f.texte).slice(0, 100).replace(/[[%_]/g, '[$&]')}%` : null,
    off: (page - 1) * parPage, n: parPage,
  };
  const where = `WHERE (@du IS NULL OR a.DateAction >= @du) AND (@au IS NULL OR a.DateAction < DATEADD(DAY, 1, CAST(@au AS DATE)))
    AND (@u IS NULL OR a.UtilisateurId = @u) AND (@a IS NULL OR a.Action = @a)
    AND (@t IS NULL OR a.Details LIKE @t OR a.Entite LIKE @t OR a.Action LIKE @t)`;
  const total = Number((await db.query(`SELECT COUNT(*) AS n FROM paie.JournalAudit a ${where}`, p))[0].n);
  const rows = await db.query(`SELECT a.Id, a.DateAction, a.UtilisateurId, u.NomComplet AS Utilisateur, a.Action, a.Entite, a.EntiteId, a.Details, a.Avant, a.Apres
    FROM paie.JournalAudit a LEFT JOIN paie.Utilisateur u ON u.Id = a.UtilisateurId ${where}
    ORDER BY a.DateAction DESC, a.Id DESC OFFSET @off ROWS FETCH NEXT @n ROWS ONLY`, p);
  const actions = (await db.query('SELECT DISTINCT Action FROM paie.JournalAudit ORDER BY Action')).map((r) => r.Action);
  return { rows, total, page, parPage, actions };
}

// ───────────────────────── Catégories et classes professionnelles ─────────────────────────
/** Codes des catégories présentes dans la grille de la convention choisie (leur minimum se gère dans la grille). */
async function codesEnGrille(db) {
  try {
    return new Set((await db.query(`SELECT DISTINCT g.CategorieCode AS c FROM paie.GrilleSalaire g JOIN paie.Convention v ON v.Id = g.ConventionId
      JOIN paie.Entreprise e ON e.ConventionCode = v.Code AND e.Id = 1`)).map((r) => String(r.c).toUpperCase()));
  } catch (err) { return new Set(); }
}
const listCategories = async (db) => ({
  categories: await (async () => { const g = await codesEnGrille(db);
    return (await db.query('SELECT Id, Code, Libelle, SalaireMinimum, Actif FROM paie.Categorie ORDER BY Code')).map((c) => ({ ...c, EnGrille: g.has(String(c.Code).toUpperCase()) })); })(),
  classes: await db.query('SELECT Id, Code, Libelle, Actif FROM paie.ClasseProfessionnelle ORDER BY Code'),
});

async function saveCategorie(db, kind, d, user) {
  if (!['categorie', 'classe'].includes(kind)) throw new Error('Type inconnu.');
  const table = kind === 'categorie' ? 'Categorie' : 'ClasseProfessionnelle';
  const libelle = str(d.Libelle, 100);
  if (!libelle) throw new Error('Le libellé est obligatoire.');
  const min = kind === 'categorie' && d.SalaireMinimum !== '' && d.SalaireMinimum != null ? num(d.SalaireMinimum, NaN) : null;
  if (min !== null && (!Number.isFinite(min) || min < 0)) throw new Error('Le salaire minimum doit être un montant positif (ou vide).');
  if (d.Id && kind === 'categorie') {
    const cur = (await db.query('SELECT Code, SalaireMinimum FROM paie.Categorie WHERE Id=@id', { id: Number(d.Id) }))[0];
    if (cur && (await codesEnGrille(db)).has(String(cur.Code).toUpperCase()) && Number(cur.SalaireMinimum || 0) !== Number(min || 0)) {
      throw new Error(`Le salaire minimum de ${cur.Code} vient de la grille de la convention collective : il se modifie dans Paramètres > Convention collective > « Nouvelle grille », avec sa date d'effet. C'est ce montant de la grille qui sert au calcul de la prime d'ancienneté.`);
    }
  }
  if (d.Id) {
    if (kind === 'categorie') await db.query('UPDATE paie.Categorie SET Libelle=@l, SalaireMinimum=@m, Actif=@a WHERE Id=@id', { l: libelle, m: min, a: d.Actif ? 1 : 0, id: Number(d.Id) });
    else await db.query('UPDATE paie.ClasseProfessionnelle SET Libelle=@l, Actif=@a WHERE Id=@id', { l: libelle, a: d.Actif ? 1 : 0, id: Number(d.Id) });
  } else {
    const code = String(d.Code || '').trim().toUpperCase();
    if (!/^[A-Z0-9._-]{1,20}$/.test(code)) throw new Error('Code : 1 à 20 caractères (lettres, chiffres, . _ -).');
    try {
      if (kind === 'categorie') await db.query('INSERT INTO paie.Categorie (Code, Libelle, SalaireMinimum) VALUES (@c, @l, @m)', { c: code, l: libelle, m: min });
      else await db.query('INSERT INTO paie.ClasseProfessionnelle (Code, Libelle) VALUES (@c, @l)', { c: code, l: libelle });
    } catch (err) {
      if (err && (err.number === 2627 || err.number === 2601)) throw new Error('Ce code existe déjà.');
      throw err;
    }
  }
  await audit(db, user, d.Id ? 'MODIFICATION' : 'CREATION', table, d.Id || null, libelle);
}

// ───────────────────────── Congés et absences ─────────────────────────
const listTypesConge = (db) => db.query('SELECT Id, Code, Libelle, Remunere FROM paie.TypeConge ORDER BY Id');

async function saveTypeConge(db, d, user) {
  const libelle = str(d.Libelle, 100);
  if (!libelle) throw new Error('Le libellé est obligatoire.');
  if (d.Id) {
    await db.query('UPDATE paie.TypeConge SET Libelle=@l, Remunere=@r WHERE Id=@id', { l: libelle, r: d.Remunere ? 1 : 0, id: Number(d.Id) });
  } else {
    const code = String(d.Code || '').trim().toUpperCase();
    if (!/^[A-Z0-9_]{2,20}$/.test(code)) throw new Error('Code : 2 à 20 caractères (lettres majuscules, chiffres, _).');
    try { await db.query('INSERT INTO paie.TypeConge (Code, Libelle, Remunere) VALUES (@c,@l,@r)', { c: code, l: libelle, r: d.Remunere ? 1 : 0 }); }
    catch (err) { if (err && (err.number === 2627 || err.number === 2601)) throw new Error('Ce code existe déjà.'); throw err; }
  }
  await audit(db, user, d.Id ? 'MODIFICATION' : 'CREATION', 'TypeConge', d.Id || null, libelle);
}

const listConges = (db, f = {}) => db.query(`
  SELECT c.Id, c.EmployeId, e.Matricule, e.Nom, e.Prenom, t.Code AS TypeCode, t.Libelle AS Type, t.Remunere,
         c.DateDebut, c.DateFin, c.NombreJours, c.Statut
  FROM paie.Conge c JOIN paie.Employe e ON e.Id = c.EmployeId JOIN paie.TypeConge t ON t.Id = c.TypeCongeId
  WHERE (@annee IS NULL OR YEAR(c.DateDebut) = @annee) AND (@statut IS NULL OR c.Statut = @statut) AND (@emp IS NULL OR c.EmployeId = @emp)
  ORDER BY c.DateDebut DESC, c.Id DESC`,
  { annee: f.annee ? Number(f.annee) : null, statut: str(f.statut, 20), emp: f.employeId ? Number(f.employeId) : null });

async function paramConge(db, dateIso) {
  const r = await db.query(`SELECT TOP 1 Valeur FROM paie.ParametreLegal WHERE Code = N'CONGE_JOURS_PAR_MOIS'
    AND DateDebut <= @d AND (DateFin IS NULL OR DateFin >= @d) ORDER BY DateDebut DESC`, { d: dateIso });
  if (!r[0]) throw new Error('Paramètre manquant : CONGE_JOURS_PAR_MOIS (Paramètres > Paramètres légaux).');
  return Number(r[0].Valeur);
}

/** Soldes de congés payés de tous les employés actifs à une date. */
async function soldesAt(db, dateIso) {
  const rate = await paramConge(db, dateIso);
  const rows = await db.query(`
    SELECT e.Id AS EmployeId, e.Matricule, e.Nom, e.Prenom, e.DateEmbauche, e.DateAnciennete, e.SoldeCongesInitial, e.DateSoldeConges,
      ISNULL((SELECT SUM(c.NombreJours) FROM paie.Conge c JOIN paie.TypeConge t ON t.Id = c.TypeCongeId
              WHERE c.EmployeId = e.Id AND t.Code = N'ANNUEL' AND c.Statut IN (N'APPROUVE', N'PRIS')
                AND c.DateDebut >= ISNULL(e.DateSoldeConges, e.DateEmbauche) AND c.DateDebut <= @d), 0) AS Pris
    FROM paie.Employe e WHERE e.Actif = 1 AND e.DateEmbauche <= @d ORDER BY e.Nom, e.Prenom`, { d: dateIso });
  // Jours supplémentaires d'ancienneté (règle CONGE de la convention) : acquis à chaque anniversaire d'ancienneté
  let regleConge = null;
  try { regleConge = (await convention.enVigueur((t, x) => db.query(t, x), dateIso)).regles.CONGE || null; } catch (e) { regleConge = null; }
  return rows.map((e) => {
    const depuis = e.DateSoldeConges || e.DateEmbauche;
    const base = conges.calcSolde({ initial: e.SoldeCongesInitial, depuis, jusqu: dateIso, pris: e.Pris, joursParMois: rate });
    const supp = regleConge ? conges.supplementsAnciennete(e.DateAnciennete || e.DateEmbauche, depuis, dateIso, (n) => convention.joursSupplementairesAnciennete(regleConge, n)) : 0;
    return {
      EmployeId: e.EmployeId, Matricule: e.Matricule, Nom: e.Nom, Prenom: e.Prenom, Depuis: depuis, Initial: Number(e.SoldeCongesInitial),
      ...base, supplement: supp, acquis: Math.round((base.acquis + supp) * 10) / 10, solde: Math.round((base.solde + supp) * 10) / 10,
    };
  });
}

async function setSoldeInitial(db, employeId, solde, dateIso, user) {
  const v = Number(solde);
  if (!Number.isFinite(v)) throw new Error('Solde invalide.');
  const dt = isoDate(dateIso);
  if (!dt) throw new Error('La date de reprise est obligatoire (AAAA-MM-JJ).');
  await db.query('UPDATE paie.Employe SET SoldeCongesInitial=@s, DateSoldeConges=@d WHERE Id=@id', { s: v, d: dt, id: Number(employeId) });
  await audit(db, user, 'REPRISE_SOLDE_CONGES', 'Employe', Number(employeId), `${v} j au ${dt}`);
}

async function saveConge(db, d, user) {
  const debut = isoDate(d.DateDebut); const fin = isoDate(d.DateFin);
  if (!debut || !fin) throw new Error('Les dates de début et de fin sont obligatoires.');
  if (fin < debut) throw new Error('La date de fin doit être postérieure ou égale à la date de début.');
  const emp = Number(d.EmployeId); const type = Number(d.TypeCongeId);
  if (!emp || !type) throw new Error("L'employé et le type sont obligatoires.");
  const jours = num(d.NombreJours) > 0 ? num(d.NombreJours) : conges.joursOuvrables(debut, fin);
  if (jours <= 0) throw new Error('Le nombre de jours doit être supérieur à 0.');
  const statut = d.Statut === 'APPROUVE' ? 'APPROUVE' : 'DEMANDE';
  const chevauche = await db.query(`SELECT TOP 1 Id FROM paie.Conge WHERE EmployeId = @e AND Statut IN (N'DEMANDE', N'APPROUVE', N'PRIS')
    AND DateDebut <= @fin AND DateFin >= @debut AND (@id IS NULL OR Id <> @id)`, { e: emp, debut, fin, id: d.Id ? Number(d.Id) : null });
  if (chevauche[0]) throw new Error("Cet employé a déjà un congé ou une absence qui chevauche ces dates.");
  let avertissement = null;
  const t = (await db.query('SELECT Code FROM paie.TypeConge WHERE Id = @id', { id: type }))[0];
  if (t && t.Code === 'ANNUEL') {
    const s = (await soldesAt(db, debut)).find((x) => x.EmployeId === emp);
    if (s && jours > s.solde) avertissement = `Solde de congés insuffisant au ${debut.split('-').reverse().join('/')} : ${s.solde} jour(s) disponible(s) pour ${jours} jour(s) demandé(s).`;
  }
  if (d.Id) {
    const cur = (await db.query('SELECT Statut FROM paie.Conge WHERE Id = @id', { id: Number(d.Id) }))[0];
    if (!cur) throw new Error('Demande introuvable.');
    if (cur.Statut !== 'DEMANDE') throw new Error('Seule une demande en attente peut être modifiée.');
    await db.query('UPDATE paie.Conge SET EmployeId=@e, TypeCongeId=@t, DateDebut=@debut, DateFin=@fin, NombreJours=@j, Statut=@s WHERE Id=@id',
      { e: emp, t: type, debut, fin, j: jours, s: statut, id: Number(d.Id) });
  } else {
    await db.query('INSERT INTO paie.Conge (EmployeId, TypeCongeId, DateDebut, DateFin, NombreJours, Statut) VALUES (@e,@t,@debut,@fin,@j,@s)',
      { e: emp, t: type, debut, fin, j: jours, s: statut });
  }
  await audit(db, user, d.Id ? 'MODIFICATION' : 'CREATION', 'Conge', d.Id || null, `emp ${emp} ${debut} → ${fin} (${jours} j, ${statut})`);
  return { avertissement };
}

async function setStatutConge(db, id, statut, user) {
  if (!['APPROUVE', 'REFUSE'].includes(statut)) throw new Error('Statut invalide.');
  await db.query('UPDATE paie.Conge SET Statut = @s WHERE Id = @id', { s: statut, id: Number(id) });
  await audit(db, user, statut === 'APPROUVE' ? 'APPROBATION' : 'REFUS', 'Conge', Number(id), null);
}

async function deleteConge(db, id, user) {
  const cur = (await db.query('SELECT Statut FROM paie.Conge WHERE Id = @id', { id: Number(id) }))[0];
  if (!cur) throw new Error('Demande introuvable.');
  if (!['DEMANDE', 'REFUSE'].includes(cur.Statut)) throw new Error('Une demande approuvée ne peut pas être supprimée : refusez-la (annulation) d\'abord.');
  await db.query('DELETE FROM paie.Conge WHERE Id = @id', { id: Number(id) });
  await audit(db, user, 'SUPPRESSION', 'Conge', Number(id), null);
}

// ───────────────────────── Comptabilité ─────────────────────────
const listPlan = (db) => db.query('SELECT Compte, Libelle, Actif FROM paie.PlanComptable ORDER BY Compte');

async function savePlanCompte(db, d, user) {
  const libelle = str(d.Libelle, 150);
  if (!libelle) throw new Error('Le libellé est obligatoire.');
  const compte = String(d.Compte || '').trim();
  if (!/^[0-9]{1,20}$/.test(compte)) throw new Error('Un numéro de compte ne contient que des chiffres (20 maximum).');
  const ex = (await db.query('SELECT Compte FROM paie.PlanComptable WHERE Compte = @c', { c: compte }))[0];
  if (d.Nouveau && ex) throw new Error('Ce compte existe déjà.');
  if (ex) await db.query('UPDATE paie.PlanComptable SET Libelle=@l, Actif=@a WHERE Compte=@c', { l: libelle, a: d.Actif === false ? 0 : 1, c: compte });
  else await db.query('INSERT INTO paie.PlanComptable (Compte, Libelle) VALUES (@c, @l)', { c: compte, l: libelle });
  await audit(db, user, ex ? 'MODIFICATION' : 'CREATION', 'PlanComptable', null, `${compte} ${libelle}`);
}

const listComptesRubriques = (db) => db.query(`
  SELECT r.Id, r.Code, r.Libelle, r.Type, cr.CompteDebit, cr.CompteCredit
  FROM paie.Rubrique r LEFT JOIN paie.CompteRubrique cr ON cr.RubriqueId = r.Id WHERE r.Actif = 1 ORDER BY r.Ordre, r.Id`);

async function saveCompteRubrique(db, d, user) {
  const deb = str(d.CompteDebit, 20); const cre = str(d.CompteCredit, 20);
  for (const c of [deb, cre]) {
    if (c && !(await db.query('SELECT Compte FROM paie.PlanComptable WHERE Compte = @c AND Actif = 1', { c }))[0]) throw new Error(`Compte inconnu ou inactif : ${c} (ajoutez-le au plan comptable).`);
  }
  const id = Number(d.RubriqueId);
  const ex = (await db.query('SELECT RubriqueId FROM paie.CompteRubrique WHERE RubriqueId = @id', { id }))[0];
  if (ex) await db.query('UPDATE paie.CompteRubrique SET CompteDebit=@d, CompteCredit=@c WHERE RubriqueId=@id', { d: deb, c: cre, id });
  else await db.query('INSERT INTO paie.CompteRubrique (RubriqueId, CompteDebit, CompteCredit) VALUES (@id,@d,@c)', { id, d: deb, c: cre });
  await db.query('UPDATE paie.Rubrique SET CompteComptable = @cc WHERE Id = @id', { cc: deb || cre || null, id });
  await audit(db, user, 'MODIFICATION', 'CompteRubrique', id, `${deb || '-'} / ${cre || '-'}`);
}

const PARAMS_COMPTA_CLES = ['COMPTE_REMUNERATION_DUE', 'CODE_JOURNAL', 'COMPTE_GAIN_DEFAUT', 'COMPTE_RETENUE_DEFAUT', 'COMPTE_COTIS_SAL_DEFAUT',
  'COMPTE_IMPOT_DEFAUT', 'COMPTE_CHARGE_PAT_DEFAUT', 'COMPTE_ORGANISME_PAT_DEFAUT',
  'COMPTE_PROV_CONGE_CHARGE', 'COMPTE_PROV_CONGE', 'COMPTE_PROV_CONGE_SOC', 'COMPTE_PROV_CONGE_SOC_DETTE'];
const listParamsCompta = (db) => db.query('SELECT Cle, Valeur FROM paie.ParametreCompta ORDER BY Cle');

async function saveParamCompta(db, cle, valeur, user) {
  if (!PARAMS_COMPTA_CLES.includes(cle)) throw new Error('Paramètre inconnu.');
  const v = str(valeur, 200);
  if (!v) throw new Error('La valeur est obligatoire.');
  if (cle !== 'CODE_JOURNAL' && !(await db.query('SELECT Compte FROM paie.PlanComptable WHERE Compte = @c AND Actif = 1', { c: v }))[0]) throw new Error(`Compte inconnu ou inactif : ${v}`);
  const ex = (await db.query('SELECT Cle FROM paie.ParametreCompta WHERE Cle = @k', { k: cle }))[0];
  if (ex) await db.query('UPDATE paie.ParametreCompta SET Valeur=@v WHERE Cle=@k', { v, k: cle });
  else await db.query('INSERT INTO paie.ParametreCompta (Cle, Valeur) VALUES (@k,@v)', { k: cle, v });
  await audit(db, user, 'MODIFICATION', 'ParametreCompta', null, `${cle} = ${v}`);
}

/** Écritures comptables de paie d'une période (une écriture globale équilibrée). */
async function ecrituresPeriode(db, periodeId) {
  const per = (await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id = @id', { id: periodeId }))[0];
  if (!per) throw new Error('Période introuvable.');
  const rows = await db.query(`
    SELECT r.Code, r.Libelle, r.Type, cr.CompteDebit, cr.CompteCredit,
           SUM(l.MontantGain) AS Gain, SUM(l.MontantRetenue) AS Ret, SUM(l.MontantPatronal) AS Pat
    FROM paie.LigneBulletin l JOIN paie.BulletinPaie b ON b.Id = l.BulletinId JOIN paie.Rubrique r ON r.Id = l.RubriqueId
    LEFT JOIN paie.CompteRubrique cr ON cr.RubriqueId = r.Id
    WHERE b.PeriodeId = @p GROUP BY r.Code, r.Libelle, r.Type, r.Ordre, cr.CompteDebit, cr.CompteCredit ORDER BY r.Ordre`, { p: periodeId });
  if (!rows.length) return { periode: per, vide: true, lignes: [], totalDebit: 0, totalCredit: 0, equilibre: true, sansCompte: [] };
  const net = (await db.query('SELECT ISNULL(SUM(Net), 0) AS n FROM paie.BulletinPaie WHERE PeriodeId = @p', { p: periodeId }))[0].n;
  const params = Object.fromEntries((await listParamsCompta(db)).map((x) => [x.Cle, x.Valeur]));
  const plan = Object.fromEntries((await listPlan(db)).map((x) => [x.Compte, x.Libelle]));
  const e = compta.buildEcritures({ rows, netTotal: Number(net), params, plan });
  const { fin } = monthBounds(per.Annee, per.Mois);
  return { periode: per, date: fin, journal: params.CODE_JOURNAL || 'OD', piece: `PAIE-${per.Annee}-${String(per.Mois).padStart(2, '0')}`, ...e };
}

/**
 * Écritures avec options : cumul de janvier au mois de la période, regroupement par compte.
 * opts = { cumul: bool, regroupe: bool }
 */
async function ecrituresOptions(db, periodeId, opts = {}) {
  // analytique : charges ventilées par service (src/main/comptaExport.js)
  const lire = opts.analytique ? (id) => require('./comptaExport').ecrituresAnalytiques(db, id) : (id) => ecrituresPeriode(db, id);
  let e = await lire(periodeId);
  if (opts.cumul) {
    const per = e.periode;
    const pers = await db.query('SELECT Id FROM paie.PeriodePaie WHERE Annee = @a AND Mois <= @m ORDER BY Mois', { a: per.Annee, m: per.Mois });
    const liste = [];
    for (const p of pers) { const x = Number(p.Id) === Number(periodeId) ? e : await lire(Number(p.Id)); if (!x.vide) liste.push(x); }
    if (!liste.length) return e;
    const c = compta.cumulerEcritures(liste);
    e = { ...e, ...c, vide: false, cumul: true, nbMois: liste.length, piece: `PAIE-${per.Annee}-01-${String(per.Mois).padStart(2, '0')}` };
  }
  if (opts.consolide && !e.vide) {
    // une ligne par numéro de compte, sections analytiques confondues
    const plan = Object.fromEntries((await listPlan(db)).map((x) => [x.Compte, x.Libelle]));
    e = { ...e, ...compta.consoliderParCompte(e.lignes, plan), consolide: true, regroupe: false, analytique: false };
  } else if (opts.regroupe && !e.vide) {
    const plan = Object.fromEntries((await listPlan(db)).map((x) => [x.Compte, x.Libelle]));
    e = { ...e, ...compta.regrouperParCompte(e.lignes, plan), regroupe: true };
  }
  return e;
}

async function reversementsPeriode(db, periodeId) {
  const rows = await db.query(`SELECT r.Code, SUM(l.MontantRetenue) AS Ret, SUM(l.MontantPatronal) AS Pat
    FROM paie.LigneBulletin l JOIN paie.BulletinPaie b ON b.Id = l.BulletinId JOIN paie.Rubrique r ON r.Id = l.RubriqueId
    WHERE b.PeriodeId = @p GROUP BY r.Code`, { p: periodeId });
  return compta.regrouperReversements(rows);
}

const virementsPeriode = (db, periodeId) => db.query(`
  SELECT e.Matricule, e.Nom, e.Prenom, e.ModePaiement, e.Banque, e.NumeroCompte, b.Net
  FROM paie.BulletinPaie b JOIN paie.Employe e ON e.Id = b.EmployeId WHERE b.PeriodeId = @p ORDER BY e.Nom, e.Prenom`, { p: periodeId });

module.exports = {
  cumulsAnnuels,
  audit, monthBounds,
  listEmployes, getEmploye, saveEmploye, deactivateEmploye, listRubriquesSaisie,
  listRubriques, saveRubrique, listEmployeRubriques, saveEmployeRubrique, closeEmployeRubrique, deleteEmployeRubrique,
  listCategories, saveCategorie, listTypesConge, saveTypeConge, listConges, saveConge, setStatutConge, deleteConge, soldesAt, setSoldeInitial,
  listPlan, savePlanCompte, listComptesRubriques, saveCompteRubrique, listParamsCompta, saveParamCompta, ecrituresPeriode, ecrituresOptions, reversementsPeriode, virementsPeriode, getOrCreatePeriode, findPeriode, cloturerPeriode, listVariables, saveVariable, deleteVariable, periodeOuverte, assertOuverte, rouvrirPeriode, listPresences, savePresence, deletePresence, listCumuls, saveCumul, deleteCumul, importCumuls,
  calculerPeriode, journal, getBulletins, unverifiedCount, loadParams, frDate,
  listParams, saveRow, deleteRow, getEntreprise, saveEntreprise,
  ROLES, needsAdmin, listUsers, createUser, setUserActive, resetPassword, changePassword, connexionBloquee, debloquerUtilisateur, listAudit,
};
