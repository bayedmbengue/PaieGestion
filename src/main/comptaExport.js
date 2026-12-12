'use strict';
/**
 * Comptabilité : ventilation analytique et export vers Sage 100.
 *
 * Analytique : la section d'un salarié est le code de son service (Département). Les charges (comptes de classe 6)
 * sont ventilées par section ; les comptes de tiers (42, 43, 44…) restent globaux. L'écriture reste équilibrée
 * (chaque section est équilibrée par construction).
 *
 * Sage 100 : import par « format paramétrable » (Structure > Formats import/export paramétrables), fichier texte
 * séparé par des points-virgules, une ligne par écriture, sans ligne d'en-tête, dans cet ordre :
 *   Code journal ; Date (JJMMAA) ; N° de pièce ; N° compte général ; Libellé écriture ; Débit ; Crédit ; Section analytique
 * Montants en FCFA sans décimale. Encodage Windows (ANSI), attendu par Sage.
 */
const compta = require('./compta');

const r2 = (x) => Math.round(Number(x || 0) * 100) / 100;

async function ecrituresAnalytiques(db, periodeId) {
  const repo = require('./repo');
  const per = (await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id = @id', { id: periodeId }))[0];
  if (!per) throw new Error('Période introuvable.');
  const rows = await db.query(`
    SELECT ISNULL(d.Code, N'') AS Section, r.Code, r.Libelle, r.Type, cr.CompteDebit, cr.CompteCredit,
           SUM(l.MontantGain) AS Gain, SUM(l.MontantRetenue) AS Ret, SUM(l.MontantPatronal) AS Pat
    FROM paie.LigneBulletin l JOIN paie.BulletinPaie b ON b.Id = l.BulletinId JOIN paie.Rubrique r ON r.Id = l.RubriqueId
    JOIN paie.Employe e ON e.Id = b.EmployeId LEFT JOIN paie.Departement d ON d.Id = e.DepartementId
    LEFT JOIN paie.CompteRubrique cr ON cr.RubriqueId = r.Id
    WHERE b.PeriodeId = @p
    GROUP BY ISNULL(d.Code, N''), r.Code, r.Libelle, r.Type, r.Ordre, cr.CompteDebit, cr.CompteCredit ORDER BY r.Ordre`, { p: periodeId });
  if (!rows.length) return { periode: per, vide: true, lignes: [], totalDebit: 0, totalCredit: 0, equilibre: true, sansCompte: [] };
  const nets = await db.query(`SELECT ISNULL(d.Code, N'') AS Section, ISNULL(SUM(b.Net), 0) AS n FROM paie.BulletinPaie b
    JOIN paie.Employe e ON e.Id = b.EmployeId LEFT JOIN paie.Departement d ON d.Id = e.DepartementId
    WHERE b.PeriodeId = @p GROUP BY ISNULL(d.Code, N'')`, { p: periodeId });
  const params = Object.fromEntries((await repo.listParamsCompta(db)).map((x) => [x.Cle, x.Valeur]));
  const plan = Object.fromEntries((await repo.listPlan(db)).map((x) => [x.Compte, x.Libelle]));
  const sections = [...new Set(rows.map((r) => r.Section))];
  const acc = new Map();
  const sansCompte = new Set();
  for (const s of sections) {
    const e = compta.buildEcritures({ rows: rows.filter((r) => r.Section === s), netTotal: Number((nets.find((n) => n.Section === s) || {}).n || 0), params, plan });
    e.sansCompte.forEach((x) => sansCompte.add(x));
    for (const l of e.lignes) {
      const section = String(l.compte).startsWith('6') ? s : '';   // charges ventilées, tiers globaux
      const k = `${l.compte}|${l.libelle}|${section}`;
      const x = acc.get(k) || { ...l, section, debit: 0, credit: 0 };
      x.debit = r2(x.debit + l.debit); x.credit = r2(x.credit + l.credit);
      acc.set(k, x);
    }
  }
  // un compte de tiers mouvementé des deux côtés dans plusieurs sections : compensé
  const lignes = [...acc.values()].map((l) => {
    if (l.section || !(l.debit && l.credit)) return l;
    const solde = r2(l.debit - l.credit);
    return { ...l, debit: solde > 0 ? solde : 0, credit: solde < 0 ? -solde : 0 };
  }).filter((l) => l.debit || l.credit)
    .sort((a, b) => (b.debit > 0) - (a.debit > 0) || a.compte.localeCompare(b.compte) || a.section.localeCompare(b.section) || a.libelle.localeCompare(b.libelle));
  const totalDebit = r2(lignes.reduce((t, l) => t + l.debit, 0));
  const totalCredit = r2(lignes.reduce((t, l) => t + l.credit, 0));
  const fin = new Date(Date.UTC(per.Annee, per.Mois, 0)).toISOString().slice(0, 10);
  return { periode: per, date: fin, journal: params.CODE_JOURNAL || 'OD', piece: `PAIE-${per.Annee}-${String(per.Mois).padStart(2, '0')}`,
    lignes, totalDebit, totalCredit, equilibre: Math.abs(totalDebit - totalCredit) < 0.005, sansCompte: [...sansCompte], analytique: true };
}

/** Texte compatible Windows-1252 (caractères hors de ce jeu remplacés). */
function ansi(texte) {
  const t = String(texte)
    .replace(/[‘’]/g, "'").replace(/[“”«»]/g, '"').replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
    .replace(/[–—]/g, '-').replace(/[  ]/g, ' ');
  return Buffer.from(t.replace(/[^\u0000-ÿ]/g, '?'), 'latin1');
}

/** Fichier pour le format paramétrable de Sage 100 (voir l'en-tête du module). */
function versSage(e) {
  const d = String(e.date || '').slice(0, 10);
  const date = `${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(2, 4)}`;
  const champ = (s, n) => String(s == null ? '' : s).replace(/[;\r\n]/g, ' ').slice(0, n);
  const montant = (x) => (x ? String(Math.round(Number(x))) : '');
  const lignes = e.lignes.map((l) => [champ(e.journal, 6), date, champ(e.piece, 13), champ(l.compte, 13), champ(l.libelle, 35),
    montant(l.debit), montant(l.credit), champ(l.section || '', 13)].join(';'));
  return ansi(lignes.join('\r\n') + '\r\n');
}

/**
 * Provision pour congés payés à une date (clôture d'exercice) : pour chaque salarié actif,
 * solde de jours × salaire moyen des 12 derniers mois / (jours acquis par mois × 12), plus les charges patronales
 * estimées au taux moyen observé sur les 12 derniers mois de paie. Écriture proposée (comptes modifiables
 * dans Comptabilité > Comptes et paramètres) :
 *   Débit 6611 (charge) / Crédit 4282 (dettes provisionnées pour congés à payer) ;
 *   Débit 6641 (charges sociales) / Crédit 4386 (organismes sociaux, charges à payer).
 */
async function provisionConges(db, date) {
  const repo = require('./repo');
  const ind = require('./indemnites');
  const d = String(date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('Date de la provision invalide.');
  const jpm = Number(((await db.query(`SELECT TOP 1 Valeur FROM paie.ParametreLegal WHERE Code = N'CONGE_JOURS_PAR_MOIS'
    AND DateDebut <= @d AND (DateFin IS NULL OR DateFin >= @d) ORDER BY DateDebut DESC`, { d }))[0] || { Valeur: 2 }).Valeur);
  const k = Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const t = (await db.query(`SELECT ISNULL(SUM(b.TotalCotisPatronales), 0) AS pat, ISNULL(SUM(b.Brut), 0) AS brut FROM paie.BulletinPaie b
    JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId WHERE (p.Annee * 12 + p.Mois) BETWEEN @k - 11 AND @k`, { k }))[0];
  const tauxCharges = Number(t.brut) > 0 ? Math.round(Number(t.pat) / Number(t.brut) * 10000) / 100 : 0;
  const soldes = await repo.soldesAt(db, d);
  const lignes = [];
  for (const s of soldes) {
    const jours = Math.max(0, Number(s.solde) || 0);
    if (!jours) continue;
    const sm = await ind.salaireMoyen(db, s.EmployeId, d);
    const provision = Math.round(sm.moyenne * jours / (jpm * 12));
    lignes.push({ employeId: s.EmployeId, matricule: s.Matricule, nom: `${s.Nom} ${s.Prenom}`, jours, salaireMoyen: sm.moyenne, provision, charges: Math.round(provision * tauxCharges / 100) });
  }
  const total = lignes.reduce((x, l) => x + l.provision, 0);
  const charges = lignes.reduce((x, l) => x + l.charges, 0);
  const params = Object.fromEntries((await repo.listParamsCompta(db)).map((x) => [x.Cle, x.Valeur]));
  const c = (cle, defaut) => params[cle] || defaut;
  const ecriture = [
    { compte: c('COMPTE_PROV_CONGE_CHARGE', '6611'), libelle: 'Provision pour congés payés', debit: total, credit: 0 },
    { compte: c('COMPTE_PROV_CONGE', '4282'), libelle: 'Dettes provisionnées pour congés à payer', debit: 0, credit: total },
    { compte: c('COMPTE_PROV_CONGE_SOC', '6641'), libelle: 'Charges sociales sur congés à payer', debit: charges, credit: 0 },
    { compte: c('COMPTE_PROV_CONGE_SOC_DETTE', '4386'), libelle: 'Organismes sociaux — charges à payer sur congés', debit: 0, credit: charges },
  ].filter((l) => l.debit || l.credit);
  return { date: d, joursParMois: jpm, tauxCharges, lignes, total, charges,
    ecriture: { date: d, journal: params.CODE_JOURNAL || 'OD', piece: `PROVCP-${d.slice(0, 4)}`, lignes: ecriture } };
}

module.exports = { ecrituresAnalytiques, versSage, ansi, provisionConges };
