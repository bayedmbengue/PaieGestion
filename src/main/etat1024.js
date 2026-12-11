'use strict';
/**
 * État 1024 (DGID) : état récapitulatif annuel des salaires et des impôts sur salaires versés.
 *   1. En-tête : effectifs sénégalais / étrangers (hommes, femmes), salaires versés et CFCE par nationalité,
 *      commissions, honoraires et redevances (art. 185 CGI) saisis.
 *   2. Versements mensuels : IR, TRIMF et CFCE de chaque mois (d'après les bulletins), date de versement,
 *      numéro de quittance et observations saisis ; ligne d'ajustement saisie.
 *   3. Une ligne par salarié : identité, situation, parts, période de travail, salaire annuel, avantages en nature,
 *      total brut, IR, TRIMF, CFCE, indemnités pour frais d'emploi (part non imposable du brut).
 */
const { fmtMoney } = require('./rapports');

const r2 = (x) => Math.round(Number(x || 0) * 100) / 100;
const MOIS_MAJ = ['JANVIER', 'FEVRIER', 'MARS', 'AVRIL', 'MAI', 'JUIN', 'JUILLET', 'AOUT', 'SEPTEMBRE', 'OCTOBRE', 'NOVEMBRE', 'DECEMBRE'];
const AJUSTEMENT = 13;

/** Sénégalais si la nationalité est vide ou contient « sénégal ». */
const estSenegalais = (nat) => !nat || /s[ée]n[ée]gal/i.test(String(nat));
const civilite = (sexe, sit) => (sexe === 'F' ? (sit === 'M' || sit === 'V' || sit === 'D' ? 'MME' : 'MLLE') : sexe === 'M' ? 'M.' : '');

async function lire(db, annee) {
  const employes = await db.query(`
    SELECT e.Id AS EmployeId, e.Matricule, e.Nom, e.Prenom, e.Sexe, e.Nationalite, e.TypePiece, e.NumeroCNI, e.Adresse,
           e.SituationFamiliale, e.NombreEnfants, e.NombreEpouses,
           MAX(b.NombreParts) AS NombreParts, COUNT(b.Id) AS NbMois,
           SUM(b.Brut) AS Brut, SUM(ISNULL(b.BrutImposable, b.Brut)) AS BrutImposable,
           SUM(b.ImpotRevenu) AS IR, SUM(b.TRIMF) AS TRIMF, SUM(ISNULL(lb.Cfce, 0)) AS CFCE, SUM(ISNULL(lb.Avantages, 0)) AS Avantages
    FROM paie.BulletinPaie b
    JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
    JOIN paie.Employe e ON e.Id = b.EmployeId
    OUTER APPLY (
      SELECT SUM(CASE WHEN r.Code = N'CFCE_PAT' THEN l.MontantPatronal ELSE 0 END) AS Cfce,
             SUM(CASE WHEN r.Code = N'AVANTAGE_NAT' OR r.Code LIKE N'AV[_]NAT%' OR cr.CompteDebit LIKE N'6617%' THEN l.MontantGain ELSE 0 END) AS Avantages
      FROM paie.LigneBulletin l JOIN paie.Rubrique r ON r.Id = l.RubriqueId
      LEFT JOIN paie.CompteRubrique cr ON cr.RubriqueId = r.Id
      WHERE l.BulletinId = b.Id
    ) lb
    WHERE p.Annee = @annee
    GROUP BY e.Id, e.Matricule, e.Nom, e.Prenom, e.Sexe, e.Nationalite, e.TypePiece, e.NumeroCNI, e.Adresse,
             e.SituationFamiliale, e.NombreEnfants, e.NombreEpouses
    ORDER BY e.Nom, e.Prenom`, { annee });
  const mois = await db.query(`
    SELECT p.Mois, SUM(b.ImpotRevenu) AS IR, SUM(b.TRIMF) AS TRIMF, SUM(ISNULL(lb.Cfce, 0)) AS CFCE
    FROM paie.BulletinPaie b JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
    OUTER APPLY (SELECT SUM(l.MontantPatronal) AS Cfce FROM paie.LigneBulletin l JOIN paie.Rubrique r ON r.Id = l.RubriqueId
                 WHERE l.BulletinId = b.Id AND r.Code = N'CFCE_PAT') lb
    WHERE p.Annee = @annee GROUP BY p.Mois ORDER BY p.Mois`, { annee });
  const versements = await db.query(`SELECT Mois, DateVersement, NumeroQuittance, Observations, MontantIR, MontantTRIMF, MontantCFCE
    FROM paie.VersementFiscal WHERE Annee = @annee ORDER BY Mois`, { annee });
  const e = (await db.query('SELECT CommissionsHonoraires FROM paie.Etat1024 WHERE Annee = @annee', { annee }))[0];
  return { employes, mois, versements, commissions: e ? Number(e.CommissionsHonoraires) : 0 };
}

/** Lignes du tableau mensuel (12 mois + ajustement), avec les saisies de date, quittance et observations. */
function lignesMois(raw) {
  const parMois = new Map(raw.mois.map((m) => [Number(m.Mois), m]));
  const saisies = new Map(raw.versements.map((v) => [Number(v.Mois), v]));
  const out = [];
  for (let m = 1; m <= AJUSTEMENT; m += 1) {
    const s = saisies.get(m) || {};
    const c = m === AJUSTEMENT ? { IR: s.MontantIR, TRIMF: s.MontantTRIMF, CFCE: s.MontantCFCE } : parMois.get(m) || {};
    const ir = r2(c.IR); const trimf = r2(c.TRIMF); const cfce = r2(c.CFCE);
    out.push({
      Mois: m, MoisLib: m === AJUSTEMENT ? 'AJUSTEMENT' : MOIS_MAJ[m - 1],
      DateVersement: s.DateVersement ? String(s.DateVersement instanceof Date ? s.DateVersement.toISOString() : s.DateVersement).slice(0, 10) : '',
      Global: r2(ir + trimf + cfce), IR: ir, TRIMF: trimf, CFCE: cfce,
      Quittance: s.NumeroQuittance || '', Observations: s.Observations != null && s.Observations !== '' ? s.Observations : (m === AJUSTEMENT ? '' : 'RAS'),
      calcule: m !== AJUSTEMENT && parMois.has(m),
    });
  }
  return out;
}

function lignesSalaries(raw) {
  return raw.employes.map((e, i) => {
    const brut = r2(e.Brut); const imposable = r2(e.BrutImposable); const avantages = r2(e.Avantages);
    return {
      Ordre: i + 1, Matricule: e.Matricule, TypePiece: e.TypePiece || '', NumeroPiece: e.NumeroCNI || '',
      Civilite: civilite(e.Sexe, e.SituationFamiliale), Prenom: e.Prenom, Nom: e.Nom, Adresse: e.Adresse || '',
      Nationalite: estSenegalais(e.Nationalite) ? 'S' : 'E', Sexe: e.Sexe || '', Situation: e.SituationFamiliale || '',
      Enfants: Number(e.NombreEnfants || 0), Epouses: e.NombreEpouses == null ? '' : Number(e.NombreEpouses),
      Parts: Number(e.NombreParts || 1), Periode: Number(e.NbMois || 0),
      SalaireAnnuel: r2(imposable - avantages), Avantages: avantages, TotalBrut: imposable,
      IR: r2(e.IR), TRIMF: r2(e.TRIMF), CFCE: r2(e.CFCE), FraisEmploi: r2(Math.max(0, brut - imposable)),
    };
  });
}

/** Rapport au format commun (affichage, CSV, PDF). */
function build(raw, f, meta = {}) {
  const sal = lignesSalaries(raw);
  const mois = lignesMois(raw);
  const grp = (nat, sexe) => sal.filter((x) => x.Nationalite === nat && (!sexe || x.Sexe === sexe));
  const somme = (rows, k) => r2(rows.reduce((s, x) => s + Number(x[k] || 0), 0));
  const S = grp('S'); const E = grp('E');
  const tot = (keys) => Object.fromEntries(keys.map((k) => [k, somme(sal, k)]));
  const totMois = { MoisLib: 'TOTAL', Global: somme(mois, 'Global'), IR: somme(mois, 'IR'), TRIMF: somme(mois, 'TRIMF'), CFCE: somme(mois, 'CFCE') };
  const n = (x) => String(x);
  const money = (key, label, extra = {}) => ({ key, label, align: 'n', format: 'money', ...extra });
  return {
    type: 'decl_1024', title: 'État 1024 — état récapitulatif annuel des salaires',
    subtitle: [`Exercice comptable : ${f.annee}`, meta.employeLabel && `Employé : ${meta.employeLabel}`].filter(Boolean).join(' · '),
    filenameBase: `Etat_1024_${f.annee}`, landscape: true,
    emptyMessage: `Aucun bulletin trouvé pour l'exercice ${f.annee}.`,
    infoBlock: [
      { label: 'Effectif sénégalais — hommes', value: n(grp('S', 'M').length) }, { label: 'Femmes', value: n(grp('S', 'F').length) }, { label: 'Total', value: n(S.length) },
      { label: 'Effectif étranger — hommes', value: n(grp('E', 'M').length) }, { label: 'Femmes', value: n(grp('E', 'F').length) }, { label: 'Total', value: n(E.length) },
      { label: 'Salaires versés total année — Sénégalais', value: fmtMoney(somme(S, 'TotalBrut')) }, { label: 'Salaires versés total année — étrangers', value: fmtMoney(somme(E, 'TotalBrut')) },
      { label: 'Commissions, honoraires, redevances versées (art. 185 CGI)', value: fmtMoney(raw.commissions || 0) },
      { label: 'CFCE versée — Sénégalais', value: fmtMoney(somme(S, 'CFCE')) }, { label: 'CFCE versée — étrangers', value: fmtMoney(somme(E, 'CFCE')) },
    ],
    firstTable: {
      title: 'État récapitulatif des versements effectués au titre des impôts et taxes',
      columns: [{ key: 'MoisLib', label: 'Salaire du mois de', bold: true }, { key: 'DateVersement', label: 'Date des versements effectués', format: 'date' },
        money('Global', 'Montant global des versements effectués'), money('IR', 'Retenue IR à la charge du salarié'), money('TRIMF', 'Retenue TRIMF à la charge du salarié'),
        money('CFCE', "Retenue CFCE à la charge de l'employeur"), { key: 'Quittance', label: 'Numéro de la quittance' }, { key: 'Observations', label: 'Observations' }],
      rows: mois, totals: totMois,
    },
    mainTitle: "État récapitulatif des traitements, salaires et rétributions de toute nature versés aux salariés, pensions et rentes viagères servies par l'entreprise",
    columns: [{ key: 'Ordre', label: "N° d'ordre", align: 'n' }, { key: 'Matricule', label: 'Matricule' }, { key: 'TypePiece', label: 'Type pièce' }, { key: 'NumeroPiece', label: 'Numéro pièce' },
      { key: 'Civilite', label: 'Civilité' }, { key: 'Prenom', label: 'Prénom' }, { key: 'Nom', label: 'Nom', bold: true }, { key: 'Adresse', label: 'Adresse' },
      { key: 'Nationalite', label: 'Nationalité' }, { key: 'Sexe', label: 'Sexe' }, { key: 'Situation', label: 'Situation matrimoniale' },
      { key: 'Enfants', label: "Nbre d'enfants à charge", align: 'n' }, { key: 'Epouses', label: "Nombre d'épouses", align: 'n' },
      { key: 'Parts', label: 'Nombre de parts', align: 'n', format: 'num' }, { key: 'Periode', label: 'Période de travail (mois)', align: 'n', format: 'num' },
      money('SalaireAnnuel', 'Salaire annuel'), money('Avantages', 'Avantages en nature'), money('TotalBrut', 'Total brut', { bold: true }),
      money('IR', 'IR barème'), money('TRIMF', 'TRIMF barème'), money('CFCE', 'CFCE'), money('FraisEmploi', "Indemnités pour frais d'emploi")],
    rows: sal,
    totals: sal.length ? { Ordre: '', Matricule: `Total (${sal.length})`, ...tot(['SalaireAnnuel', 'Avantages', 'TotalBrut', 'IR', 'TRIMF', 'CFCE', 'FraisEmploi']) } : null,
    kpis: [{ label: 'Salariés', value: String(sal.length) }, { label: 'Total brut', value: `${fmtMoney(somme(sal, 'TotalBrut'))} FCFA` },
      { label: 'IR + TRIMF + CFCE versés', value: `${fmtMoney(totMois.Global)} FCFA`, tone: 'ok' }],
    controle: {
      // les deux tableaux doivent concorder (hors ajustement saisi)
      ir: r2(somme(sal, 'IR') - somme(mois.filter((m) => m.Mois !== AJUSTEMENT), 'IR')),
      trimf: r2(somme(sal, 'TRIMF') - somme(mois.filter((m) => m.Mois !== AJUSTEMENT), 'TRIMF')),
      cfce: r2(somme(sal, 'CFCE') - somme(mois.filter((m) => m.Mois !== AJUSTEMENT), 'CFCE')),
    },
  };
}

const iso = (v) => { const s = String(v == null ? '' : v).trim(); if (!s) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`Date invalide : ${s}`); return s; };
const montant = (v) => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); if (!Number.isFinite(n)) throw new Error(`Montant invalide : ${v}`); return r2(n); };

/** Saisies de l'exercice : versements (dates, quittances, observations, ajustement) et commissions. */
async function saisies(db, annee) {
  const raw = await lire(db, annee);
  return { annee, mois: lignesMois(raw), commissions: raw.commissions };
}

async function enregistrer(db, annee, d, user, audit) {
  const a = Math.trunc(Number(annee));
  if (!(a >= 2000 && a <= 2100)) throw new Error('Exercice invalide.');
  const lignes = Array.isArray(d && d.mois) ? d.mois : [];
  await db.tx(async (run) => {
    for (const l of lignes) {
      const m = Math.trunc(Number(l.Mois));
      if (!(m >= 1 && m <= AJUSTEMENT)) continue;
      const p = { a, m, dv: iso(l.DateVersement), q: String(l.Quittance || '').trim().slice(0, 40) || null, o: String(l.Observations || '').trim().slice(0, 200) || null,
        ir: m === AJUSTEMENT ? montant(l.IR) : null, tr: m === AJUSTEMENT ? montant(l.TRIMF) : null, cf: m === AJUSTEMENT ? montant(l.CFCE) : null };
      await run('DELETE FROM paie.VersementFiscal WHERE Annee = @a AND Mois = @m', p);
      if (p.dv || p.q || p.o || p.ir || p.tr || p.cf) {
        await run(`INSERT INTO paie.VersementFiscal (Annee, Mois, DateVersement, NumeroQuittance, Observations, MontantIR, MontantTRIMF, MontantCFCE)
          VALUES (@a, @m, @dv, @q, @o, @ir, @tr, @cf)`, p);
      }
    }
    const c = montant(d && d.commissions) || 0;
    if (c < 0) throw new Error('Les commissions et honoraires ne peuvent pas être négatifs.');
    await run('DELETE FROM paie.Etat1024 WHERE Annee = @a', { a });
    await run('INSERT INTO paie.Etat1024 (Annee, CommissionsHonoraires) VALUES (@a, @c)', { a, c });
  });
  if (audit) await audit(db, user, 'MODIFICATION', 'Etat1024', a, `Versements et quittances ${a}`);
  return saisies(db, a);
}

module.exports = { lire, build, saisies, enregistrer, lignesMois, lignesSalaries, civilite, estSenegalais, AJUSTEMENT };
