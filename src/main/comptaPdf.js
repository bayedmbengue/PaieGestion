'use strict';
/** Impression des écritures de paie (détail, regroupé par compte ou consolidé par numéro de compte). */
const { CSS, enTete, esc, frD, frM } = require('./indemnites').html;

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const m = (n) => (Number(n) ? frM(n) : '');

function ecrituresHtml(e, ent) {
  const per = e.periode;
  const quand = e.cumul ? `Cumul de janvier à ${MOIS[per.Mois - 1]} ${per.Annee} (${e.nbMois} mois)` : `${MOIS[per.Mois - 1]} ${per.Annee}`;
  const titre = e.consolide ? 'Écritures de paie consolidées par numéro de compte' : e.regroupe ? 'Écritures de paie regroupées par compte' : 'Écritures de paie';
  let table;
  if (e.consolide) {
    table = `<table><thead><tr><th>Compte</th><th>Intitulé du compte</th><th class="n">Total débit</th><th class="n">Total crédit</th><th class="n">Solde débiteur</th><th class="n">Solde créditeur</th></tr></thead><tbody>
    ${e.lignes.map((l) => `<tr><td><b>${esc(l.compte)}</b></td><td>${esc(l.compteLibelle || l.libelle)}</td><td class="n">${m(l.debit)}</td><td class="n">${m(l.credit)}</td><td class="n">${m(l.soldeDebit)}</td><td class="n">${m(l.soldeCredit)}</td></tr>`).join('')}
    <tr class="tot"><td colspan="2">Total (${e.lignes.length} comptes)</td><td class="n">${frM(e.totalDebit)}</td><td class="n">${frM(e.totalCredit)}</td><td class="n">${frM(e.totalSoldeDebit)}</td><td class="n">${frM(e.totalSoldeCredit)}</td></tr></tbody></table>`;
  } else {
    const an = !!e.analytique;
    table = `<table><thead><tr><th>Compte</th><th>Intitulé du compte</th>${an ? '<th>Section</th>' : ''}<th>${e.regroupe ? 'Rubriques regroupées' : 'Libellé'}</th><th class="n">Débit</th><th class="n">Crédit</th></tr></thead><tbody>
    ${e.lignes.map((l) => `<tr><td><b>${esc(l.compte)}</b></td><td>${esc(l.compteLibelle || '')}</td>${an ? `<td>${esc(l.section || '')}</td>` : ''}<td>${esc(e.regroupe ? (l.libelles || []).join(', ') : l.libelle)}</td><td class="n">${m(l.debit)}</td><td class="n">${m(l.credit)}</td></tr>`).join('')}
    <tr class="tot"><td colspan="${an ? 4 : 3}">Total</td><td class="n">${frM(e.totalDebit)}</td><td class="n">${frM(e.totalCredit)}</td></tr></tbody></table>`;
  }
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${esc(titre)} — ${esc(quand)}</title><style>${CSS}
    td,th{padding:4px 6px;font-size:11px} h1{margin:12px 0 4px} .sous{text-align:center;margin:0 0 10px}</style></head><body>
  ${enTete(ent)}<h1>${esc(titre)}</h1>
  <p class="sous">${esc(quand)} — Journal <b>${esc(e.journal)}</b> — Pièce <b>${esc(e.piece)}</b> — Date <b>${frD(e.date)}</b> — montants en FCFA</p>
  ${table}
  <p class="note">${e.equilibre ? 'Écriture équilibrée.' : '<b>Attention : écriture non équilibrée.</b>'} Édité le ${frD(new Date())}.</p>
  <div class="sig"><div>Établi par<br><br><br></div><div>Visa du comptable<br><br><br></div></div></body></html>`;
}

module.exports = { ecrituresHtml };
