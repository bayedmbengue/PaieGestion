'use strict';
/**
 * Allocation de congé et fin de contrat (solde de tout compte, certificat de travail).
 *
 * Les taux viennent des règles de la convention collective de l'entreprise (Paramètres > Convention collective :
 * CONGE, PREAVIS, LICENCIEMENT, RETRAITE, DECES) et des paramètres légaux (CONGE_JOURS_PAR_MOIS, FIN_CDD_PCT) :
 * ils se mettent à jour sans changer le programme (nouveau Code du travail, avenant).
 *
 *  - Salaire moyen = moyenne des bruts des 12 derniers bulletins (ou des mois disponibles) jusqu'au mois de référence.
 *  - Allocation de congé = salaire moyen × jours / (jours acquis par mois × 12) : un congé annuel complet vaut un mois de
 *    salaire moyen (1/12 des sommes perçues). Le salaire habituel étant maintenu pendant le congé, seul le COMPLÉMENT
 *    (allocation − salaire habituel des jours de congé, s'il est positif) est ajouté à la paie.
 *  - Indemnité compensatrice de congés (départ) = même formule sur les jours restants au solde.
 *  - Préavis non effectué à la demande de l'employeur = salaire moyen × mois de préavis (cadre / non-cadre).
 *  - Licenciement (sauf faute lourde) : tranches de % du salaire moyen par année d'ancienneté, fractions au mois près ;
 *    licenciement économique : mois de brut supplémentaires (règle « economiqueMoisBrut »).
 *  - Retraite : tranches RETRAITE + prime en mois de brut (cadre / non-cadre). Décès : comme la retraite + frais funéraires.
 *  - Fin de CDD : FIN_CDD_PCT % de la rémunération brute totale perçue au titre du contrat.
 */
const convention = require('./convention');
const conges = require('./conges');

const r0 = (x) => Math.round(Number(x || 0));
const iso = (v) => (v instanceof Date ? v.toISOString() : String(v || '')).slice(0, 10);
const MOTIFS = {
  DEMISSION: 'Démission', LICENCIEMENT: 'Licenciement', LICENCIEMENT_ECO: 'Licenciement pour motif économique',
  FAUTE_LOURDE: 'Licenciement pour faute lourde', FIN_CDD: 'Fin de contrat à durée déterminée', RETRAITE: 'Départ à la retraite',
  DECES: 'Décès du travailleur', RUPTURE_ESSAI: "Rupture pendant la période d'essai",
};

/** Mois (avec fraction, au mois échu près) entre deux dates. */
function moisEntre(debut, fin) {
  const a = iso(debut); const b = iso(fin);
  if (!a || !b || b < a) return 0;
  let m = (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
  if (Number(b.slice(8, 10)) < Number(a.slice(8, 10))) m -= 1;
  return Math.max(0, m);
}

/** Somme des % par année d'ancienneté selon les tranches ({ jusquA, pct }), fraction de la dernière année au mois près. */
function pourcentageTranches(tranches, mois) {
  let total = 0; let reste = mois; let annee = 0;
  const pctAnnee = (n) => { for (const t of tranches) if (t.jusquA == null || n <= Number(t.jusquA)) return Number(t.pct); return Number(tranches[tranches.length - 1].pct); };
  while (reste > 0) { annee += 1; const part = Math.min(12, reste) / 12; total += pctAnnee(annee) * part; reste -= 12; }
  return Math.round(total * 10000) / 10000;
}

async function lireEmploye(db, employeId) {
  const e = (await db.query(`SELECT e.Id, e.Matricule, e.Nom, e.Prenom, e.Sexe, e.DateNaissance, e.NumeroCNI, e.Adresse, e.EstCadre,
      e.DateEmbauche, e.DateAnciennete, e.DateSortie, p.Libelle AS Poste,
      c.TypeContrat, c.SalaireBase, c.DateDebut AS ContratDebut, c.DateFin AS ContratFin, c.Categorie
    FROM paie.Employe e LEFT JOIN paie.Poste p ON p.Id = e.PosteId
    OUTER APPLY (SELECT TOP 1 TypeContrat, SalaireBase, DateDebut, DateFin, Categorie FROM paie.Contrat WHERE EmployeId = e.Id AND EstActif = 1 ORDER BY DateDebut DESC) c
    WHERE e.Id = @id`, { id: employeId }))[0];
  if (!e) throw new Error('Employé introuvable.');
  return e;
}

/** Bruts des 12 derniers bulletins jusqu'au mois de `date` inclus ; moyenne mensuelle. */
async function salaireMoyen(db, employeId, date) {
  const k = Number(iso(date).slice(0, 4)) * 12 + Number(iso(date).slice(5, 7));
  const rows = await db.query(`SELECT TOP 12 p.Annee, p.Mois, b.Brut FROM paie.BulletinPaie b JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
    WHERE b.EmployeId = @e AND (p.Annee * 12 + p.Mois) <= @k ORDER BY p.Annee DESC, p.Mois DESC`, { e: employeId, k });
  const total = rows.reduce((s, r) => s + Number(r.Brut), 0);
  return { mois: rows.length, total: r0(total), moyenne: rows.length ? r0(total / rows.length) : 0, detail: rows.map((r) => ({ annee: r.Annee, mois: r.Mois, brut: Number(r.Brut) })) };
}

/** Salaire habituel mensuel : salaire de base + gains fixes affectés en vigueur à la date. */
async function salaireHabituel(db, employeId, date, salaireBase) {
  const r = (await db.query(`SELECT ISNULL(SUM(a.Montant), 0) AS f FROM paie.EmployeRubrique a JOIN paie.Rubrique r ON r.Id = a.RubriqueId
    WHERE a.EmployeId = @e AND a.Actif = 1 AND r.Type = N'GAIN' AND r.ModeCalcul = N'FIXE' AND r.Code <> N'SALBASE'
      AND a.DateDebut <= @d AND (a.DateFin IS NULL OR a.DateFin >= @d)`, { e: employeId, d: iso(date) }))[0];
  return r0(Number(salaireBase || 0) + Number(r.f || 0));
}

async function joursParMois(db, date) {
  const r = (await db.query(`SELECT TOP 1 Valeur FROM paie.ParametreLegal WHERE Code = N'CONGE_JOURS_PAR_MOIS'
    AND DateDebut <= @d AND (DateFin IS NULL OR DateFin >= @d) ORDER BY DateDebut DESC`, { d: iso(date) }))[0];
  return r ? Number(r.Valeur) : 2;
}

async function param(db, code, date, defaut) {
  const r = (await db.query(`SELECT TOP 1 Valeur FROM paie.ParametreLegal WHERE Code = @c
    AND DateDebut <= @d AND (DateFin IS NULL OR DateFin >= @d) ORDER BY DateDebut DESC`, { c: code, d: iso(date) }))[0];
  return r ? Number(r.Valeur) : defaut;
}

// ───────────── Allocation de congé ─────────────
async function allocationConge(db, { employeId, jours, date }) {
  const j = Number(jours);
  if (!(j > 0 && j <= 90)) throw new Error('Nombre de jours de congé invalide (entre 1 et 90).');
  const d = iso(date) || new Date().toISOString().slice(0, 10);
  const e = await lireEmploye(db, employeId);
  const sm = await salaireMoyen(db, employeId, d);
  if (!sm.mois) throw new Error("Aucun bulletin pour cet employé : l'allocation ne peut pas être calculée.");
  const jpm = await joursParMois(db, d);
  const base = jpm * 12;
  const allocation = r0(sm.moyenne * j / base);
  const habituel = await salaireHabituel(db, employeId, d, e.SalaireBase);
  const maintenu = r0(habituel * j / base);
  return {
    employe: { id: e.Id, matricule: e.Matricule, nom: `${e.Nom} ${e.Prenom}` }, date: d, jours: j, joursAnnuels: base,
    salaireMoyen: sm, salaireHabituel: habituel, allocation, salaireMaintenu: maintenu, complement: Math.max(0, allocation - maintenu),
    explication: `Allocation = ${sm.moyenne.toLocaleString('fr-FR')} (moyenne de ${sm.mois} mois) × ${j} / ${base} ; salaire habituel maintenu = ${habituel.toLocaleString('fr-FR')} × ${j} / ${base}.`,
  };
}

// ───────────── Solde de tout compte ─────────────
/**
 * opts = { employeId, dateSortie, motif, preavis: 'EFFECTUE' | 'DISPENSE_EMPLOYEUR' | 'NON_EFFECTUE_SALARIE', joursConges (facultatif : solde calculé sinon) }
 */
async function soldeToutCompte(db, opts) {
  const motif = String(opts.motif || '');
  if (!MOTIFS[motif]) throw new Error('Motif de départ inconnu.');
  const dateSortie = iso(opts.dateSortie);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateSortie)) throw new Error('Date de sortie invalide.');
  const e = await lireEmploye(db, Number(opts.employeId));
  const depuis = iso(e.DateAnciennete || e.DateEmbauche);
  if (dateSortie < iso(e.DateEmbauche)) throw new Error("La date de sortie est antérieure à la date d'embauche.");
  const run = (sql, p) => db.query(sql, p);
  const { regles, convention: conv } = await convention.enVigueur(run, dateSortie);
  const sm = await salaireMoyen(db, e.Id, dateSortie);
  const moyenne = sm.moyenne;
  const mois = moisEntre(depuis, dateSortie);
  const cadre = !!e.EstCadre;
  const lignes = [];
  const notes = [];
  const add = (code, libelle, montant, calcul) => { const m = r0(montant); if (m > 0) lignes.push({ code, libelle, montant: m, calcul }); };
  const fr = (n) => Number(n).toLocaleString('fr-FR');
  if (!sm.mois) notes.push("Aucun bulletin : le salaire moyen est nul. Calculez au moins un mois de paie avant d'établir le solde.");
  if (sm.mois && sm.mois < 12) notes.push(`Salaire moyen calculé sur ${sm.mois} mois seulement (moins de 12 bulletins disponibles).`);

  // Congés restants
  const jpm = await joursParMois(db, dateSortie);
  let joursConges = opts.joursConges;
  if (joursConges === undefined || joursConges === null || joursConges === '') {
    const s = (await require('./repo').soldesAt(db, dateSortie)).find((x) => Number(x.EmployeId) === Number(e.Id));
    joursConges = s ? Number(s.solde != null ? s.solde : s.Solde) || 0 : 0;
  }
  joursConges = Math.max(0, Number(joursConges) || 0);
  if (joursConges > 0) add('IND_CONGE', 'Indemnité compensatrice de congés payés', moyenne * joursConges / (jpm * 12), `${fr(moyenne)} × ${String(joursConges).replace('.', ',')} j / ${jpm * 12}`);

  // Préavis
  const rp = regles.PREAVIS;
  const moisPreavis = rp ? Number(cadre ? rp.cadreMois : rp.nonCadreMois) : (cadre ? 3 : 1);
  if (!rp) notes.push(`Aucune règle de préavis dans la convention : ${moisPreavis} mois retenu(s) par défaut (${cadre ? 'cadre' : 'non-cadre'}).`);
  const preavisDu = ['LICENCIEMENT', 'LICENCIEMENT_ECO', 'DEMISSION'].includes(motif) && opts.preavis === 'DISPENSE_EMPLOYEUR';
  if (preavisDu) add('IND_PREAVIS', 'Indemnité compensatrice de préavis', moyenne * moisPreavis, `${fr(moyenne)} × ${moisPreavis} mois (${cadre ? 'cadre' : 'non-cadre'})`);
  if (motif === 'DEMISSION' && opts.preavis === 'NON_EFFECTUE_SALARIE') notes.push("Préavis non effectué à l'initiative du salarié : l'employeur peut retenir une indemnité égale au salaire du préavis (non calculée ici).");

  // Licenciement
  if (motif === 'LICENCIEMENT' || motif === 'LICENCIEMENT_ECO') {
    const rl = regles.LICENCIEMENT;
    const min = rl && rl.ancienneteMinAnnees != null ? Number(rl.ancienneteMinAnnees) : 1;
    if (!rl) notes.push("Aucune règle de licenciement dans la convention : indemnité non calculée.");
    else if (mois < min * 12) notes.push(`Ancienneté inférieure à ${min} an(s) : pas d'indemnité de licenciement.`);
    else {
      const pct = pourcentageTranches(rl.tranches, mois);
      add('IND_LICENC', 'Indemnité de licenciement', moyenne * pct / 100, `${fr(moyenne)} × ${String(pct).replace('.', ',')} % (${Math.floor(mois / 12)} an(s) ${mois % 12} mois)`);
      if (motif === 'LICENCIEMENT_ECO' && Number(rl.economiqueMoisBrut) > 0) add('IND_LIC_ECO', 'Indemnité complémentaire (licenciement économique)', moyenne * Number(rl.economiqueMoisBrut), `${fr(moyenne)} × ${rl.economiqueMoisBrut} mois`);
    }
  }
  if (motif === 'FAUTE_LOURDE') notes.push('Faute lourde : ni préavis ni indemnité de licenciement. Les congés acquis restent dus.');

  // Retraite et décès
  if (motif === 'RETRAITE' || motif === 'DECES') {
    const rr = regles.RETRAITE;
    const rd = regles.DECES;
    const minDeces = rd ? Number(rd.ancienneteMinAnnees || 0) : 0;
    if (!rr) notes.push('Aucune règle de départ à la retraite dans la convention : indemnité non calculée.');
    else if (motif === 'DECES' && mois < minDeces * 12) notes.push(`Ancienneté inférieure à ${minDeces} an(s) : pas d'indemnité de décès.`);
    else {
      const pct = pourcentageTranches(rr.tranches, mois);
      add('IND_RETRAITE', motif === 'DECES' ? 'Indemnité de décès (égale à celle de départ à la retraite)' : 'Indemnité de départ à la retraite', moyenne * pct / 100, `${fr(moyenne)} × ${String(pct).replace('.', ',')} % (${Math.floor(mois / 12)} an(s) ${mois % 12} mois)`);
      const prime = rr.primeMoisBrut ? Number(cadre ? rr.primeMoisBrut.cadre : rr.primeMoisBrut.nonCadre) : 0;
      if (motif === 'RETRAITE' && prime > 0) add('PRIME_RETRAITE', 'Prime de départ à la retraite', moyenne * prime, `${fr(moyenne)} × ${prime} mois (${cadre ? 'cadre' : 'non-cadre'})`);
    }
    if (motif === 'DECES' && rd && Number(rd.fraisFunerairesMoisBrut) > 0) add('FRAIS_FUNER', 'Frais funéraires', moyenne * Number(rd.fraisFunerairesMoisBrut), `${fr(moyenne)} × ${rd.fraisFunerairesMoisBrut} mois`);
  }

  // Fin de CDD
  if (motif === 'FIN_CDD') {
    if (e.TypeContrat && e.TypeContrat !== 'CDD') notes.push(`Le contrat en cours est de type ${e.TypeContrat}, pas CDD : vérifiez le motif.`);
    const pct = await param(db, 'FIN_CDD_PCT', dateSortie, 7);
    const debutC = iso(e.ContratDebut || e.DateEmbauche);
    const kd = Number(debutC.slice(0, 4)) * 12 + Number(debutC.slice(5, 7));
    const kf = Number(dateSortie.slice(0, 4)) * 12 + Number(dateSortie.slice(5, 7));
    const t = (await db.query(`SELECT ISNULL(SUM(b.Brut), 0) AS t FROM paie.BulletinPaie b JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
      WHERE b.EmployeId = @e AND (p.Annee * 12 + p.Mois) BETWEEN @kd AND @kf`, { e: e.Id, kd, kf }))[0];
    add('IND_FIN_CDD', 'Indemnité de fin de contrat (CDD)', Number(t.t) * pct / 100, `${fr(r0(t.t))} (brut perçu depuis le ${debutC.split('-').reverse().join('/')}) × ${pct} %`);
    notes.push("Le salaire du dernier mois (jours travaillés) est calculé normalement par la paie du mois de sortie.");
  } else {
    notes.push("Le salaire du mois de sortie (jours travaillés jusqu'à la date de départ) est calculé normalement par la paie de ce mois.");
  }
  if (motif === 'RUPTURE_ESSAI') notes.push("Rupture pendant l'essai : ni préavis ni indemnité, sauf clause contraire. Les congés acquis restent dus.");

  return {
    employe: { id: e.Id, matricule: e.Matricule, nom: e.Nom, prenom: e.Prenom, poste: e.Poste || '', cadre, typeContrat: e.TypeContrat || '', embauche: iso(e.DateEmbauche), anciennete: depuis, cni: e.NumeroCNI || '', adresse: e.Adresse || '' },
    convention: conv ? conv.Libelle : null, dateSortie, motif, motifLibelle: MOTIFS[motif], preavis: opts.preavis || null, moisPreavis,
    ancienneteMois: mois, salaireMoyen: sm, joursConges, lignes, total: lignes.reduce((s, l) => s + l.montant, 0), notes,
  };
}

/** Report dans la paie du mois de sortie : variables des rubriques + date de sortie sur la fiche. */
async function reporterDansPaie(db, solde, user) {
  const repo = require('./repo');
  const k = Number(solde.dateSortie.slice(0, 4)) * 12 + Number(solde.dateSortie.slice(5, 7));
  const per = await repo.periodeOuverte(db);
  if (!per || per.Annee * 12 + per.Mois !== k) throw new Error(`La paie de ${solde.dateSortie.slice(5, 7)}/${solde.dateSortie.slice(0, 4)} doit être la période ouverte pour y reporter le solde.`);
  const codes = solde.lignes.map((l) => l.code);
  const rubs = codes.length ? await db.query(`SELECT Id, Code FROM paie.Rubrique WHERE Code IN (${codes.map((_, i) => `@c${i}`).join(',')})`, Object.fromEntries(codes.map((c, i) => [`c${i}`, c]))) : [];
  const parCode = new Map(rubs.map((r) => [r.Code, r.Id]));
  for (const l of solde.lignes) {
    const rid = parCode.get(l.code);
    if (!rid) throw new Error(`Rubrique ${l.code} absente : relancez PaieGestion pour appliquer la mise à jour de la base (migration 19).`);
    await db.query('DELETE FROM paie.VariablePaie WHERE EmployeId = @e AND PeriodeId = @p AND RubriqueId = @r', { e: solde.employe.id, p: per.Id, r: rid });
    await repo.saveVariable(db, { EmployeId: solde.employe.id, PeriodeId: per.Id, RubriqueId: rid, Montant: l.montant, Commentaire: `${solde.motifLibelle} — ${l.calcul}`.slice(0, 200) }, user);
  }
  await db.query('UPDATE paie.Employe SET DateSortie = @d WHERE Id = @id', { d: solde.dateSortie, id: solde.employe.id });
  await repo.audit(db, user, 'SOLDE_TOUT_COMPTE', 'Employe', solde.employe.id, `${solde.motifLibelle}, sortie le ${solde.dateSortie} : ${solde.total} FCFA (${solde.lignes.length} ligne(s))`);
  return { periodeId: per.Id, lignes: solde.lignes.length };
}

async function reporterComplementConge(db, a, user) {
  const repo = require('./repo');
  const per = await repo.periodeOuverte(db);
  if (!per) throw new Error('Aucune période ouverte.');
  if (!a.complement) throw new Error("Pas de complément à verser : le salaire habituel maintenu est au moins égal à l'allocation.");
  const rid = ((await db.query("SELECT Id FROM paie.Rubrique WHERE Code = N'COMPL_CONGE'"))[0] || {}).Id;
  if (!rid) throw new Error('Rubrique COMPL_CONGE absente : relancez PaieGestion (migration 19).');
  await db.query('DELETE FROM paie.VariablePaie WHERE EmployeId = @e AND PeriodeId = @p AND RubriqueId = @r', { e: a.employe.id, p: per.Id, r: rid });
  await repo.saveVariable(db, { EmployeId: a.employe.id, PeriodeId: per.Id, RubriqueId: rid, Montant: a.complement, Commentaire: `${a.jours} j de congé — ${a.explication}`.slice(0, 200) }, user);
  return { periodeId: per.Id };
}

// ───────────── Documents ─────────────
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const frD = (d) => (d ? iso(d).split('-').reverse().join('/') : '');
const frM = (n) => Math.round(Number(n)).toLocaleString('fr-FR').replace(/ | /g, ' ');
const CSS = `body{font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#111;margin:28px 36px}h1{font-size:18px;text-align:center;margin:18px 0}
  .ent{font-size:11px;color:#333}table{width:100%;border-collapse:collapse;margin:10px 0}td,th{border:1px solid #999;padding:6px 8px;text-align:left}
  th{background:#EEF3F1}td.n{text-align:right;white-space:nowrap}.tot td{font-weight:bold;background:#F5F7F6}.sig{display:flex;justify-content:space-between;margin-top:48px}
  .sig div{width:45%;text-align:center}.note{font-size:10.5px;color:#444}@page{size:A4;margin:14mm}`;

function enTete(ent) {
  return `<div class="ent"><b>${esc(ent.Nom || '')}</b><br>${esc(ent.Adresse || '')}${ent.NINEA ? `<br>NINEA : ${esc(ent.NINEA)}` : ''}${ent.NumeroIPRES ? ` · IPRES : ${esc(ent.NumeroIPRES)}` : ''}</div>`;
}

function soldeHtml(s, ent, lieu = 'Dakar') {
  const e = s.employe;
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Solde de tout compte — ${esc(e.nom)} ${esc(e.prenom)}</title><style>${CSS}</style></head><body>
  ${enTete(ent)}<h1>Reçu pour solde de tout compte</h1>
  <table><tbody><tr><th>Salarié</th><td>${esc(e.prenom)} ${esc(e.nom)} (matricule ${esc(e.matricule)})</td><th>Emploi</th><td>${esc(e.poste)}${e.cadre ? ' — cadre' : ''}</td></tr>
  <tr><th>Entrée</th><td>${frD(e.embauche)}</td><th>Sortie</th><td>${frD(s.dateSortie)}</td></tr>
  <tr><th>Motif</th><td>${esc(s.motifLibelle)}</td><th>Salaire moyen (${s.salaireMoyen.mois} mois)</th><td class="n">${frM(s.salaireMoyen.moyenne)} FCFA</td></tr></tbody></table>
  <table><thead><tr><th>Élément</th><th>Calcul</th><th class="n">Montant (FCFA)</th></tr></thead><tbody>
  ${s.lignes.map((l) => `<tr><td>${esc(l.libelle)}</td><td>${esc(l.calcul)}</td><td class="n">${frM(l.montant)}</td></tr>`).join('') || '<tr><td colspan="3">Aucune indemnité</td></tr>'}
  <tr class="tot"><td colspan="2">Total des indemnités (hors salaire du dernier mois, porté sur le bulletin)</td><td class="n">${frM(s.total)}</td></tr></tbody></table>
  <p>Je soussigné(e) ${esc(e.prenom)} ${esc(e.nom)} reconnais avoir reçu de ${esc(ent.Nom || 'l\'employeur')}, pour solde de tout compte, la somme indiquée ci-dessus et le salaire de mon dernier mois, en paiement des salaires, accessoires de salaire et indemnités de toute nature dus au titre de l'exécution et de la cessation de mon contrat de travail.</p>
  ${s.notes.length ? `<p class="note">${s.notes.map(esc).join('<br>')}</p>` : ''}
  <p>Fait à ${esc(lieu)}, le ${frD(new Date())}, en deux exemplaires.</p>
  <div class="sig"><div>L'employeur<br><br><br></div><div>Le salarié<br><span class="note">(« Pour solde de tout compte », date et signature)</span></div></div></body></html>`;
}

function certificatHtml(s, ent, lieu = 'Dakar') {
  const e = s.employe;
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Certificat de travail — ${esc(e.nom)} ${esc(e.prenom)}</title><style>${CSS}</style></head><body>
  ${enTete(ent)}<h1>Certificat de travail</h1>
  <p>Je soussigné(e), représentant de ${esc(ent.Nom || 'l\'entreprise')}, certifie que :</p>
  <p style="margin-left:24px"><b>${esc(e.prenom)} ${esc(e.nom)}</b>${e.cni ? `, titulaire de la pièce d'identité n° ${esc(e.cni)}` : ''}${e.adresse ? `, demeurant ${esc(e.adresse)}` : ''},</p>
  <p>a été employé(e) dans notre entreprise du <b>${frD(e.embauche)}</b> au <b>${frD(s.dateSortie)}</b> en qualité de <b>${esc(e.poste || '—')}</b>${e.cadre ? ' (cadre)' : ''}.</p>
  <p>Il (elle) nous quitte libre de tout engagement.</p>
  <p>Ce certificat est délivré pour servir et valoir ce que de droit.</p>
  <p>Fait à ${esc(lieu)}, le ${frD(new Date())}.</p>
  <div class="sig"><div></div><div>L'employeur<br><span class="note">(nom, qualité, signature et cachet)</span></div></div></body></html>`;
}

module.exports = { MOTIFS, moisEntre, pourcentageTranches, salaireMoyen, allocationConge, soldeToutCompte, reporterDansPaie, reporterComplementConge, soldeHtml, certificatHtml, html: { CSS, enTete, esc, frD, frM } };
