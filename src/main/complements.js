'use strict';
/**
 * Compléments de paie :
 *  - rappel de salaire après un avenant rétroactif ;
 *  - acomptes versés en cours de mois, retenus automatiquement sur la paie choisie ;
 *  - calcul du salaire brut à partir d'un net souhaité.
 */
const repo = require('./repo');
const calc = require('./calc');
const { calcPartsTrimf } = require('./parts');

const MOIS_ABR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const isoOf = (v) => (v instanceof Date ? v.toISOString() : String(v || '')).slice(0, 10);
const fmt = (n) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0)).replace(/[  ]/g, ' ');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ───────────────────────── Rappel de salaire ─────────────────────────
/**
 * Rappel dû après le DERNIER avenant d'un employé : pour chaque mois clôturé depuis la date d'effet et payé avec l'ancien
 * salaire, rappel = salaire de base réellement payé ce mois-là (prorata et absences compris) x (nouveau / ancien − 1).
 * Les primes calculées en pourcentage du salaire de base ne sont pas reprises.
 */
async function calculerRappel(db, employeId) {
  const ks = await db.query(`SELECT TOP 2 Id, DateDebut, SalaireBase FROM paie.Contrat WHERE EmployeId=@e AND EstActif=1 ORDER BY DateDebut DESC, Id DESC`, { e: employeId });
  const travail = await repo.periodeOuverte(db);
  if (ks.length < 2) return { lignes: [], total: 0, periode: travail, contrat: null, motif: 'Aucun avenant pour cet employé.' };
  const [cur, prev] = ks;
  const effet = isoOf(cur.DateDebut);
  const nouveau = Number(cur.SalaireBase);
  const rows = await db.query(`
    SELECT p.Annee, p.Mois, b.SalaireBase,
           SUM(CASE WHEN r.Code IN (N'SALBASE', N'ABS_NR') THEN l.MontantGain ELSE 0 END) AS BasePayee
    FROM paie.BulletinPaie b JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
    JOIN paie.LigneBulletin l ON l.BulletinId = b.Id JOIN paie.Rubrique r ON r.Id = l.RubriqueId
    WHERE b.EmployeId = @e AND p.Cloturee = 1 AND (p.Annee * 12 + p.Mois) >= @k
    GROUP BY p.Annee, p.Mois, b.SalaireBase ORDER BY p.Annee, p.Mois`, { e: employeId, k: Number(effet.slice(0, 4)) * 12 + Number(effet.slice(5, 7)) });
  const lignes = [];
  for (const x of rows) {
    const ancien = Number(x.SalaireBase);
    if (!(ancien > 0) || ancien === nouveau) continue;             // mois déjà payé au nouveau salaire
    const basePayee = Number(x.BasePayee) || 0;
    lignes.push({ Annee: x.Annee, Mois: x.Mois, ancien, nouveau, basePayee, rappel: Math.round(basePayee * (nouveau / ancien - 1)) });
  }
  const total = lignes.reduce((t, l) => t + l.rappel, 0);
  const deja = travail ? (await db.query(`SELECT COUNT(*) AS n FROM paie.VariablePaie v JOIN paie.Rubrique r ON r.Id = v.RubriqueId
    WHERE v.EmployeId=@e AND v.PeriodeId=@p AND r.Code = N'RAPPEL_SAL'`, { e: employeId, p: travail.Id }))[0].n > 0 : false;
  return { lignes, total, periode: travail, deja, contrat: { effet, ancien: Number(prev.SalaireBase), nouveau } };
}

/** Ajoute le rappel calculé aux variables de la période de paie ouverte (rubrique RAPPEL_SAL). */
async function appliquerRappel(db, employeId, user) {
  const r = await calculerRappel(db, employeId);
  if (!r.contrat) throw new Error(r.motif);
  if (!r.periode) throw new Error("Aucune période de paie ouverte : ouvrez le mois en cours dans « Paie mensuelle », puis recommencez.");
  if (r.total < 0) throw new Error('Le salaire a baissé avec effet rétroactif : aucun rappel automatique. Saisissez la retenue correspondante dans les variables du mois.');
  if (!r.total) throw new Error('Aucun rappel à verser : aucun mois clôturé n\'a été payé avec l\'ancien salaire.');
  const rub = (await db.query("SELECT Id FROM paie.Rubrique WHERE Code = N'RAPPEL_SAL'"))[0];
  if (!rub) throw new Error('Rubrique « Rappel de salaire » introuvable : exécutez la migration 09.');
  const mois = r.lignes.map((l) => `${MOIS_ABR[l.Mois - 1]} ${l.Annee}`);
  const commentaire = `Rappel ${mois[0]}${mois.length > 1 ? ' à ' + mois.at(-1) : ''} (${fmt(r.contrat.ancien)} → ${fmt(r.contrat.nouveau)})`;
  await repo.saveVariable(db, { PeriodeId: r.periode.Id, EmployeId: employeId, RubriqueId: rub.Id, Montant: r.total, Commentaire: commentaire }, user);
  return { total: r.total, periode: r.periode, commentaire };
}

// ───────────────────────── Acomptes ─────────────────────────
const MODES = ['ESPECES', 'VIREMENT', 'CHEQUE', 'MOBILE'];

const listAcomptes = (db, periodeId) => db.query(`
  SELECT a.Id, a.EmployeId, e.Matricule, e.Nom, e.Prenom, a.DateVersement, a.Montant, a.ModePaiement, a.Commentaire, a.PeriodeId
  FROM paie.Acompte a JOIN paie.Employe e ON e.Id = a.EmployeId
  WHERE a.PeriodeId = @p ORDER BY a.DateVersement, e.Nom`, { p: periodeId });

async function verifierPeriodeTravail(db, periodeId) {
  const p = (await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id=@id', { id: periodeId }))[0];
  if (!p) throw new Error('Période introuvable.');
  if (p.Cloturee) throw new Error('Cette période est clôturée : les acomptes ne peuvent plus être modifiés.');
  return p;
}

async function saveAcompte(db, d, user) {
  const p = await verifierPeriodeTravail(db, Number(d.PeriodeId));
  const montant = Math.round(Number(d.Montant) || 0);
  if (!(montant > 0)) throw new Error("Le montant de l'acompte doit être supérieur à 0.");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(d.DateVersement || '')) ? d.DateVersement : null;
  if (!date) throw new Error('Indiquez la date du versement.');
  const mode = MODES.includes(d.ModePaiement) ? d.ModePaiement : 'ESPECES';
  const e = (await db.query(`SELECT e.Id, e.Nom, e.Prenom, k.SalaireBase FROM paie.Employe e
    OUTER APPLY (SELECT TOP 1 SalaireBase FROM paie.Contrat c WHERE c.EmployeId = e.Id AND c.EstActif = 1 ORDER BY c.DateDebut DESC) k
    WHERE e.Id=@id AND e.Actif=1`, { id: Number(d.EmployeId) }))[0];
  if (!e) throw new Error('Employé introuvable ou inactif.');
  const deja = Number((await db.query('SELECT ISNULL(SUM(Montant), 0) AS t FROM paie.Acompte WHERE EmployeId=@e AND PeriodeId=@p', { e: e.Id, p: p.Id }))[0].t);
  await db.query(`INSERT INTO paie.Acompte (EmployeId, PeriodeId, DateVersement, Montant, ModePaiement, Commentaire, UtilisateurId)
    VALUES (@e, @p, @d, @m, @mo, @c, @u)`, { e: e.Id, p: p.Id, d: date, m: montant, mo: mode, c: String(d.Commentaire || '').trim().slice(0, 200) || null, u: user ? user.id : null });
  await repo.audit(db, user, 'CREATION', 'Acompte', e.Id, `${e.Nom} ${e.Prenom} : ${montant} le ${date}`);
  const total = deja + montant;
  // Avertissement (sans blocage) : acomptes du mois supérieurs à la moitié du salaire de base
  const avertissement = Number(e.SalaireBase) > 0 && total > Number(e.SalaireBase) / 2
    ? `Les acomptes du mois de ${e.Nom} ${e.Prenom} (${fmt(total)} FCFA) dépassent la moitié de son salaire de base.` : null;
  return { avertissement };
}

async function deleteAcompte(db, id, user) {
  const a = (await db.query('SELECT Id, PeriodeId, EmployeId, Montant FROM paie.Acompte WHERE Id=@id', { id }))[0];
  if (!a) throw new Error('Acompte introuvable.');
  await verifierPeriodeTravail(db, a.PeriodeId);
  await db.query('DELETE FROM paie.Acompte WHERE Id=@id', { id });
  await repo.audit(db, user, 'SUPPRESSION', 'Acompte', a.EmployeId, `${Number(a.Montant)}`);
}

/** Reçu d'acompte à faire signer par le salarié (HTML imprimé en PDF). */
async function recuAcompte(db, id) {
  const a = (await db.query(`SELECT a.DateVersement, a.Montant, a.ModePaiement, a.Commentaire, e.Matricule, e.Nom, e.Prenom, p.Annee, p.Mois
    FROM paie.Acompte a JOIN paie.Employe e ON e.Id = a.EmployeId JOIN paie.PeriodePaie p ON p.Id = a.PeriodeId WHERE a.Id=@id`, { id }))[0];
  if (!a) throw new Error('Acompte introuvable.');
  const ent = (await db.query('SELECT * FROM paie.Entreprise WHERE Id = 1'))[0] || { Nom: '' };
  const MODE = { ESPECES: 'Espèces', VIREMENT: 'Virement', CHEQUE: 'Chèque', MOBILE: 'Mobile money' };
  const date = isoOf(a.DateVersement).split('-').reverse().join('/');
  const recu = `<section class="r"><header><div><h1>${esc(ent.Nom)}</h1><div class="s">${esc([ent.Adresse, ent.Ville].filter(Boolean).join(', '))}</div></div><h2>REÇU D'ACOMPTE SUR SALAIRE</h2></header>
    <p>Je soussigné(e) <b>${esc(a.Nom)} ${esc(a.Prenom)}</b>, matricule <b>${esc(a.Matricule)}</b>, reconnais avoir reçu le <b>${esc(date)}</b>
    la somme de <b>${fmt(a.Montant)} FCFA</b> (${esc(MODE[a.ModePaiement] || a.ModePaiement)}) à titre d'acompte sur mon salaire de
    <b>${esc(MOIS[a.Mois - 1])} ${esc(a.Annee)}</b>. Cette somme sera retenue sur mon bulletin de paie de ce mois.</p>
    ${a.Commentaire ? `<p>Observation : ${esc(a.Commentaire)}</p>` : ''}
    <table><tr><td>Signature du salarié<br><br><br></td><td>Pour l'employeur<br><br><br></td></tr></table></section>`;
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Reçu d'acompte</title><style>
    @page { size: A4; margin: 15mm; } body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; color: #111; }
    header { display: flex; justify-content: space-between; border-bottom: 2px solid #087F5B; padding-bottom: 8px; margin-bottom: 18px; }
    h1 { font-size: 16px; margin: 0; color: #087F5B; } h2 { font-size: 14px; margin: 0; } .s { color: #444; font-size: 10px; }
    p { line-height: 1.7; } table { width: 100%; margin-top: 30px; border-collapse: collapse; } td { width: 50%; border: 1px solid #999; padding: 8px; vertical-align: top; }
    .r { margin-bottom: 40px; padding-bottom: 30px; border-bottom: 1px dashed #999; }
  </style></head><body>${recu}${recu.replace('<section class="r">', '<section class="r" style="border:0">')}</body></html>`;
}

// ───────────────────────── Du net au brut ─────────────────────────
/**
 * Salaire de base (brut imposable et soumis aux cotisations) qui donne le net souhaité, pour un salarié sans cumul
 * antérieur dans l'année (IR et TRIMF annualisés sur le mois). `nonImposable` = indemnités exonérées (transport…)
 * ajoutées au brut et au net mais hors de toutes les assiettes.
 */
async function brutDepuisNet(db, d) {
  const cible = Math.round(Number(d.net) || 0);
  if (!(cible > 0)) throw new Error('Indiquez le net à payer souhaité.');
  const nonImposable = Math.max(0, Math.round(Number(d.nonImposable) || 0));
  if (nonImposable >= cible) throw new Error('Les indemnités non imposables doivent être inférieures au net souhaité.');
  const parts = Math.min(5, Math.max(1, Number(d.parts) || 1));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(d.date || '')) ? d.date : new Date().toISOString().slice(0, 10);
  const p = await repo.loadParams((t, x) => db.query(t, x), date);
  const partsTrimf = calcPartsTrimf({ situation: d.situation, conjointTravaille: !!d.conjointTravaille });
  const simuler = (base) => calc.calculer({
    brut: base + nonImposable, brutCotisable: base, brutImposable: base, brutCfceTrimf: base,
    estCadre: !!d.estCadre, parts, partsTrimf,
  }, p);
  // Le net croît avec le salaire de base : recherche par dichotomie du plus petit salaire qui atteint le net souhaité
  let lo = 0; let hi = Math.max(1000, cible * 4);
  while (simuler(hi).net < cible) hi *= 2;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (simuler(mid).net >= cible) hi = mid; else lo = mid;
  }
  const r = simuler(hi);
  return {
    salaireBase: hi, nonImposable, brut: r.brut, net: r.net, ecart: r.net - cible,
    cotisationsSalariales: r.totalCotisSal, ir: r.ir, trimf: r.trimf, chargesPatronales: r.totalCotisPat, coutEmployeur: r.coutEmployeur,
    detail: { ipresRg: r.rgSal, ipresCadre: r.rccSal, ipm: r.ipmSal },
  };
}

module.exports = { calculerRappel, appliquerRappel, listAcomptes, saveAcompte, deleteAcompte, recuAcompte, brutDepuisNet };
