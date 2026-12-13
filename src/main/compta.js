'use strict';
/** Construction des écritures comptables de paie (fonctions pures, testées). Montants en FCFA. */
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * rows : une ligne par rubrique { Code, Libelle, Type, CompteDebit, CompteCredit, Gain, Ret, Pat } (sommes de la période)
 * netTotal : total des nets à payer ; params : { COMPTE_REMUNERATION_DUE, ... } ; plan : { compte: libellé }
 */
function buildEcritures({ rows, netTotal, params, plan = {} }) {
  const acc = new Map();
  const sansCompte = new Set();
  const add = (compte, libelle, debit, credit) => {
    const k = `${compte}|${libelle}`;
    const e = acc.get(k) || { compte, libelle, debit: 0, credit: 0 };
    e.debit = r2(e.debit + debit); e.credit = r2(e.credit + credit);
    acc.set(k, e);
  };
  const defaut = (cle) => {
    if (!params[cle]) throw new Error(`Paramètre comptable manquant : ${cle}`);
    return params[cle];
  };
  for (const r of rows) {
    const choisir = (specifique, cle) => { if (specifique) return specifique; sansCompte.add(`${r.Code} — ${r.Libelle}`); return defaut(cle); };
    const gain = Number(r.Gain || 0); const ret = Number(r.Ret || 0); const pat = Number(r.Pat || 0);
    if (gain) {
      const c = choisir(r.CompteDebit, 'COMPTE_GAIN_DEFAUT');
      if (gain > 0) add(c, r.Libelle, gain, 0); else add(c, r.Libelle, 0, -gain);   // gain négatif (absence) : crédit
    }
    if (ret) {
      const cle = r.Type === 'COTIS_SAL' ? 'COMPTE_COTIS_SAL_DEFAUT' : r.Type === 'IMPOT' ? 'COMPTE_IMPOT_DEFAUT' : 'COMPTE_RETENUE_DEFAUT';
      if (ret > 0) add(choisir(r.CompteCredit, cle), r.Libelle, 0, ret); else add(choisir(r.CompteCredit, cle), r.Libelle, -ret, 0);   // retenue négative (remboursement d'impôt) : débit
    }
    if (pat) {
      add(choisir(r.CompteDebit, 'COMPTE_CHARGE_PAT_DEFAUT'), `${r.Libelle} (charge patronale)`, pat, 0);
      add(choisir(r.CompteCredit, 'COMPTE_ORGANISME_PAT_DEFAUT'), r.Libelle, 0, pat);
    }
  }
  add(defaut('COMPTE_REMUNERATION_DUE'), 'Rémunérations dues au personnel (net à payer)', 0, Number(netTotal || 0));
  const lignes = [...acc.values()]
    .map((l) => ({ ...l, compteLibelle: plan[l.compte] || '' }))
    .sort((a, b) => (b.debit > 0) - (a.debit > 0) || a.compte.localeCompare(b.compte) || a.libelle.localeCompare(b.libelle));
  const totalDebit = r2(lignes.reduce((s, l) => s + l.debit, 0));
  const totalCredit = r2(lignes.reduce((s, l) => s + l.credit, 0));
  return { lignes, totalDebit, totalCredit, equilibre: Math.abs(totalDebit - totalCredit) < 0.005, sansCompte: [...sansCompte] };
}

const ORGANISMES = [
  ['IPRES — régime général', ['IPRES_RG_SAL', 'IPRES_RG_PAT']],
  ['IPRES — régime complémentaire cadres', ['IPRES_RCC_SAL', 'IPRES_RCC_PAT']],
  ['CSS — prestations familiales et accidents du travail', ['CSS_PF_PAT', 'CSS_ATMP_PAT']],
  ['IPM', ['IPM_SAL', 'IPM_PAT']],
  ['Impôt sur le revenu (DGID)', ['IR']],
  ['TRIMF', ['TRIMF']],
  ['CFCE (DGID)', ['CFCE_PAT']],
];

/** rows : [{ Code, Ret, Pat }] sommes de la période par rubrique → montants à reverser par organisme. */
function regrouperReversements(rows) {
  const byCode = new Map(rows.map((r) => [r.Code, r]));
  return ORGANISMES.map(([organisme, codes]) => {
    let sal = 0; let pat = 0;
    for (const c of codes) { const r = byCode.get(c); if (r) { sal += Number(r.Ret || 0); pat += Number(r.Pat || 0); } }
    return { organisme, retenueSalariale: sal, partPatronale: pat, total: sal + pat };
  });
}

/**
 * Regroupement par compte : une ligne par compte, débit et crédit compensés (solde au débit ou au crédit).
 * « libelles » garde le détail des libellés regroupés.
 */
function regrouperParCompte(lignes, plan = {}) {
  const acc = new Map();
  for (const l of lignes) {
    const cle = l.section ? `${l.compte}|${l.section}` : l.compte;   // analytique : un compte par section
    const e = acc.get(cle) || { compte: l.compte, section: l.section || '', compteLibelle: l.compteLibelle || plan[l.compte] || '', debit: 0, credit: 0, libelles: [] };
    e.debit = r2(e.debit + Number(l.debit || 0)); e.credit = r2(e.credit + Number(l.credit || 0));
    if (!e.libelles.includes(l.libelle)) e.libelles.push(l.libelle);
    acc.set(cle, e);
  }
  const out = [...acc.values()].map((e) => {
    const solde = r2(e.debit - e.credit);
    return { compte: e.compte, section: e.section, compteLibelle: e.compteLibelle, libelle: e.compteLibelle || e.libelles[0] || e.compte, libelles: e.libelles,
      debit: solde > 0 ? solde : 0, credit: solde < 0 ? -solde : 0 };
  }).filter((e) => e.debit || e.credit)
    .sort((a, b) => (b.debit > 0) - (a.debit > 0) || a.compte.localeCompare(b.compte));
  const totalDebit = r2(out.reduce((s, l) => s + l.debit, 0));
  const totalCredit = r2(out.reduce((s, l) => s + l.credit, 0));
  return { lignes: out, totalDebit, totalCredit, equilibre: Math.abs(totalDebit - totalCredit) < 0.005 };
}

/** Additionne les écritures de plusieurs mois (même clé compte + libellé). */
function cumulerEcritures(liste) {
  const acc = new Map();
  const sansCompte = new Set();
  for (const e of liste) {
    for (const l of e.lignes) {
      const k = `${l.compte}|${l.libelle}|${l.section || ''}`;
      const x = acc.get(k) || { ...l, debit: 0, credit: 0 };
      x.debit = r2(x.debit + l.debit); x.credit = r2(x.credit + l.credit);
      acc.set(k, x);
    }
    (e.sansCompte || []).forEach((x) => sansCompte.add(x));
  }
  const lignes = [...acc.values()].sort((a, b) => (b.debit > 0) - (a.debit > 0) || a.compte.localeCompare(b.compte) || a.libelle.localeCompare(b.libelle));
  const totalDebit = r2(lignes.reduce((s, l) => s + l.debit, 0));
  const totalCredit = r2(lignes.reduce((s, l) => s + l.credit, 0));
  return { lignes, totalDebit, totalCredit, equilibre: Math.abs(totalDebit - totalCredit) < 0.005, sansCompte: [...sansCompte] };
}

/**
 * Version consolidée par numéro de compte : une ligne par compte (toutes rubriques et sections confondues), triée par
 * numéro, avec le total des mouvements au débit et au crédit et le solde (débiteur ou créditeur), comme une balance.
 */
function consoliderParCompte(lignes, plan = {}) {
  const acc = new Map();
  for (const l of lignes) {
    const c = String(l.compte);
    const e = acc.get(c) || { compte: c, compteLibelle: l.compteLibelle || plan[c] || '', debit: 0, credit: 0, libelles: [] };
    e.debit = r2(e.debit + Number(l.debit || 0)); e.credit = r2(e.credit + Number(l.credit || 0));
    if (!e.compteLibelle && plan[c]) e.compteLibelle = plan[c];
    if (l.libelle && !e.libelles.includes(l.libelle)) e.libelles.push(l.libelle);
    acc.set(c, e);
  }
  const out = [...acc.values()].filter((e) => e.debit || e.credit).map((e) => {
    const solde = r2(e.debit - e.credit);
    return { ...e, libelle: e.compteLibelle || e.libelles[0] || e.compte, soldeDebit: solde > 0 ? solde : 0, soldeCredit: solde < 0 ? -solde : 0 };
  }).sort((a, b) => (a.compte < b.compte ? -1 : a.compte > b.compte ? 1 : 0));   // ordre du plan comptable (classe, puis sous-comptes)
  const t = (k) => r2(out.reduce((s, l) => s + l[k], 0));
  const totalDebit = t('debit'); const totalCredit = t('credit');
  return { lignes: out, totalDebit, totalCredit, totalSoldeDebit: t('soldeDebit'), totalSoldeCredit: t('soldeCredit'), equilibre: Math.abs(totalDebit - totalCredit) < 0.005 };
}

module.exports = { buildEcritures, regrouperReversements, regrouperParCompte, consoliderParCompte, cumulerEcritures, ORGANISMES };
