'use strict';
/**
 * Diagnostic de l'installation, exécuté sur la vraie base : connexion, droits du compte SQL, mise à jour du schéma,
 * paramètres à valider, intégrité des bulletins archivés, sauvegarde, cohérence des données.
 * Lecture seule : aucune donnée n'est modifiée.
 */
const { migration08Ok, migration09Ok, migration10Ok, migration11Ok, migration12Ok, migration13Ok, migration14Ok, migration15Ok, migration16Ok, migration17Ok, migration18Ok, migration19Ok, migration20Ok } = require('./migrate');
const convention = require('./convention');
const archive = require('./archive');
const sauvegarde = require('./sauvegarde');
const { reportToHtml } = require('./rapports');

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const nomPer = (r) => `${MOIS[r.Mois - 1]} ${r.Annee}`;

/** Exécute un contrôle ; une erreur SQL devient un résultat « erreur » au lieu d'interrompre tout le diagnostic. */
async function controle(groupe, libelle, fn) {
  try {
    const r = await fn();
    return { groupe, libelle, ...r };
  } catch (e) {
    return { groupe, libelle, etat: 'erreur', detail: String((e && e.message) || e) };
  }
}

async function executer(db) {
  const checks = [];
  const push = async (g, l, fn) => { checks.push(await controle(g, l, fn)); };

  await push('Connexion', 'Serveur SQL', async () => {
    const r = (await db.query(`SELECT CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(50)) AS v, CAST(SERVERPROPERTY('Edition') AS NVARCHAR(100)) AS e,
      DB_NAME() AS b, SUSER_SNAME() AS c`))[0];
    return { etat: 'ok', detail: `SQL Server ${r.v} (${r.e}) · base « ${r.b} » · compte « ${r.c} »` };
  });

  await push('Droits du compte SQL', 'Lecture et écriture des données', async () => {
    const r = (await db.query(`SELECT IS_ROLEMEMBER('db_datareader') AS rd, IS_ROLEMEMBER('db_datawriter') AS wr, IS_ROLEMEMBER('db_owner') AS ow`))[0];
    const ok = (r.rd && r.wr) || r.ow;
    return { etat: ok ? 'ok' : 'erreur', detail: ok ? 'Le compte peut lire et modifier les données.' : 'Le compte n\'a pas les rôles db_datareader et db_datawriter : relancez Creer_compte_SQL.sql dans SSMS.' };
  });

  await push('Droits du compte SQL', 'Sauvegarde de la base', async () => {
    const r = (await db.query(`SELECT IS_ROLEMEMBER('db_backupoperator') AS bo, IS_ROLEMEMBER('db_owner') AS ow, IS_SRVROLEMEMBER('sysadmin') AS sa`))[0];
    const ok = r.bo || r.ow || r.sa;
    return ok ? { etat: 'ok', detail: 'Le compte peut sauvegarder la base.' }
      : { etat: 'alerte', detail: `Le compte ne peut pas sauvegarder la base. Dans SSMS, en administrateur : ${sauvegarde.droitSql(db.cfg.database, db.cfg.user || 'paie_app').replace('\n', ' ')}` };
  });

  await push('Base de données', 'Mise à jour du schéma', async () => {
    const manque = [];
    if (!(await migration08Ok(db))) manque.push('08');
    if (!(await migration09Ok(db))) manque.push('09');
    if (!(await migration10Ok(db))) manque.push('10');
    if (!(await migration11Ok(db))) manque.push('11');
    if (!(await migration12Ok(db))) manque.push('12');
    if (!(await migration13Ok(db))) manque.push('13');
    if (!(await migration14Ok(db))) manque.push('14');
    if (!(await migration15Ok(db))) manque.push('15');
    if (!(await migration16Ok(db))) manque.push('16');
    if (!(await migration17Ok(db))) manque.push('17');
    if (!(await migration18Ok(db))) manque.push('18');
    if (!(await migration19Ok(db))) manque.push('19');
    if (!(await migration20Ok(db))) manque.push('20');
    return manque.length ? { etat: 'erreur', detail: `Migration(s) non appliquée(s) : ${manque.join(', ')}. Exécutez les fichiers sql/migration_${manque.join('.sql, sql/migration_')}.sql dans SSMS.` }
      : { etat: 'ok', detail: 'Toutes les mises à jour (migrations 02 à 14) sont appliquées.' };
  });

  await push('Paramètres légaux', 'Valeurs à faire valider', async () => {
    const r = (await db.query(`SELECT (SELECT COUNT(*) FROM paie.ParametreLegal WHERE Verifie=0 AND DateFin IS NULL) AS p,
      (SELECT COUNT(*) FROM paie.BaremeIR WHERE Verifie=0 AND DateFin IS NULL) AS i, (SELECT COUNT(*) FROM paie.BaremeTRIMF WHERE Verifie=0 AND DateFin IS NULL) AS t`))[0];
    const n = Number(r.p) + Number(r.i) + Number(r.t);
    return n ? { etat: 'alerte', detail: `${n} valeur(s) en vigueur non vérifiée(s) (${r.p} paramètre(s), ${r.i} tranche(s) IR, ${r.t} tranche(s) TRIMF). Imprimez la fiche « Paramètres à faire valider » pour votre comptable.` }
      : { etat: 'ok', detail: 'Toutes les valeurs en vigueur sont marquées vérifiées.' };
  });

  await push('Convention collective', 'Convention de l\'entreprise', async () => {
    const c = await convention.enVigueur((t, x) => db.query(t, x), new Date().toISOString().slice(0, 10));
    if (!c.convention) return { etat: 'alerte', detail: 'Aucune convention choisie : Paramètres > Convention collective.' };
    const nv = Object.values(c.regles).filter((r) => !r._verifie).length;
    return { etat: nv ? 'alerte' : 'ok', detail: `${c.convention.Libelle}${c.primeAncienneteAuto ? ' · prime d\'ancienneté calculée automatiquement' : ''}${nv ? ` · ${nv} règle(s) en vigueur à faire vérifier` : ' · règles vérifiées'}.` };
  });

  await push('Convention collective', 'Prime d\'ancienneté', async () => {
    const c = await convention.enVigueur((t, x) => db.query(t, x), new Date().toISOString().slice(0, 10));
    if (!c.convention || !c.primeAncienneteAuto) return { etat: 'ok', detail: 'Calcul automatique non activé : la prime est saisie dans les rubriques.' };
    const manuels = Number((await db.query(`SELECT COUNT(DISTINCT er.EmployeId) AS n FROM paie.EmployeRubrique er JOIN paie.Rubrique r ON r.Id = er.RubriqueId
      WHERE r.Code = N'PRIME_ANC' AND er.Actif = 1 AND (er.DateFin IS NULL OR er.DateFin >= CAST(GETDATE() AS DATE))`))[0].n);
    const sansCat = await db.query(`SELECT e.Matricule, e.Nom, e.Prenom, k.Categorie FROM paie.Employe e
      OUTER APPLY (SELECT TOP 1 Categorie FROM paie.Contrat c WHERE c.EmployeId = e.Id AND c.EstActif = 1 ORDER BY c.DateDebut DESC) k
      WHERE e.Actif = 1 AND (k.Categorie IS NULL OR k.Categorie = N'' OR NOT EXISTS (SELECT 1 FROM paie.GrilleSalaire g JOIN paie.Convention v ON v.Id = g.ConventionId
        WHERE v.Code = @c AND g.CategorieCode = k.Categorie) AND NOT EXISTS (SELECT 1 FROM paie.Categorie x WHERE x.Code = k.Categorie AND x.SalaireMinimum > 0))`, { c: c.convention.Code });
    const msgs = [];
    if (c.regles.ANCIENNETE && c.regles.ANCIENNETE.base === 'SALAIRE_BASE') sansCat.length = 0;   // base = salaire de l'employé : la catégorie n'intervient pas
    if (sansCat.length) msgs.push(`${sansCat.length} employé(s) sans catégorie de la grille (prime non calculée) : ${sansCat.slice(0, 4).map((x) => `${x.Nom} ${x.Prenom}`).join(', ')}${sansCat.length > 4 ? '…' : ''}`);
    if (manuels) msgs.push(`${manuels} employé(s) ont encore une prime d'ancienneté saisie à la main : elle est ignorée, retirez-la des rubriques affectées`);
    return msgs.length ? { etat: 'alerte', detail: msgs.join(' ; ') + '.' } : { etat: 'ok', detail: 'Tous les employés actifs ont une catégorie de la grille.' };
  });

  await push('Bulletins archivés', 'Empreintes des bulletins clôturés', async () => {
    const r = await archive.controlerArchives(db);
    if (r.alteres.length) {
      return { etat: 'erreur', detail: `${r.alteres.length} bulletin(s) archivé(s) modifié(s) depuis leur clôture : ${r.alteres.slice(0, 5).map((a) => `${a.NomComplet} (${nomPer(a)}, v${a.Version})`).join(', ')}${r.alteres.length > 5 ? '…' : ''}.` };
    }
    return { etat: 'ok', detail: r.total ? `${r.total} bulletin(s) archivé(s), tous intacts.` : 'Aucun bulletin archivé pour le moment (l\'archivage se fait à la clôture).' };
  });

  await push('Bulletins archivés', 'Périodes clôturées sans archive', async () => {
    const rows = await db.query(`SELECT p.Annee, p.Mois FROM paie.PeriodePaie p WHERE p.Cloturee = 1
      AND NOT EXISTS (SELECT 1 FROM paie.ArchiveBulletin a WHERE a.PeriodeId = p.Id) ORDER BY p.Annee, p.Mois`);
    return rows.length
      ? { etat: 'alerte', detail: `${rows.length} période(s) clôturée(s) avant l'archivage : ${rows.slice(0, 6).map(nomPer).join(', ')}${rows.length > 6 ? '…' : ''}. Leurs PDF sont recalculés à chaque demande.` }
      : { etat: 'ok', detail: 'Toutes les périodes clôturées ont une archive.' };
  });

  await push('Sauvegarde', 'Dernière sauvegarde', async () => {
    const r = await sauvegarde.rappel(db);
    if (!r.derniere) return { etat: 'alerte', detail: 'Aucune sauvegarde faite depuis PaieGestion. Paramètres > Sauvegarde.' };
    return { etat: r.aFaire ? 'alerte' : 'ok', detail: `Il y a ${r.jours} jour(s) : ${r.derniere.fichier}` };
  });

  await push('Cohérence des données', 'Net des bulletins', async () => {
    const r = (await db.query(`SELECT COUNT(*) AS n FROM paie.BulletinPaie
      WHERE ABS(Net - (Brut - TotalCotisSalariales - ImpotRevenu - TRIMF - AutresRetenues)) > 1`))[0];
    return Number(r.n) ? { etat: 'erreur', detail: `${r.n} bulletin(s) dont le net ne correspond pas au brut moins les retenues. Recalculez la période concernée.` }
      : { etat: 'ok', detail: 'Pour chaque bulletin, net = brut − cotisations − IR − TRIMF − autres retenues.' };
  });

  await push('Cohérence des données', 'Employés actifs sans contrat', async () => {
    const rows = await db.query(`SELECT e.Matricule, e.Nom, e.Prenom FROM paie.Employe e WHERE e.Actif = 1
      AND NOT EXISTS (SELECT 1 FROM paie.Contrat c WHERE c.EmployeId = e.Id AND c.EstActif = 1) ORDER BY e.Nom`);
    return rows.length ? { etat: 'alerte', detail: `${rows.length} employé(s) sans contrat actif : ${rows.slice(0, 5).map((x) => `${x.Nom} ${x.Prenom} (${x.Matricule})`).join(', ')}${rows.length > 5 ? '…' : ''}.` }
      : { etat: 'ok', detail: 'Chaque employé actif a un contrat actif.' };
  });

  await push('Cohérence des données', 'Immatriculations IPRES et CSS', async () => {
    const r = (await db.query(`SELECT COUNT(*) AS n FROM paie.Employe WHERE Actif = 1 AND (ISNULL(NumeroIPRES, '') = '' OR ISNULL(NumeroCSS, '') = '')`))[0];
    return Number(r.n) ? { etat: 'alerte', detail: `${r.n} employé(s) actif(s) sans numéro IPRES ou CSS : ces numéros sont demandés dans les déclarations.` }
      : { etat: 'ok', detail: 'Tous les employés actifs ont leurs numéros IPRES et CSS.' };
  });

  await push('Utilisateurs', 'Administrateurs actifs', async () => {
    const r = (await db.query(`SELECT COUNT(*) AS n FROM paie.Utilisateur u JOIN paie.Role r ON r.Id = u.RoleId WHERE r.Code = N'ADMIN' AND u.Actif = 1`))[0];
    const n = Number(r.n);
    return n >= 2 ? { etat: 'ok', detail: `${n} administrateurs actifs.` }
      : { etat: 'alerte', detail: 'Un seul administrateur actif : s\'il oublie son mot de passe ou s\'il est absent, personne ne peut gérer les comptes. Créez un second administrateur.' };
  });

  const n = (e) => checks.filter((c) => c.etat === e).length;
  return { date: new Date().toISOString(), checks, resume: { ok: n('ok'), alerte: n('alerte'), erreur: n('erreur') } };
}

const { resumeRegle } = convention;

/** Fiche PDF des paramètres légaux et barèmes non vérifiés, à faire viser par un comptable. */
async function ficheValidation(db, entreprise) {
  const p = await db.query(`SELECT Code, Libelle, Valeur, DateDebut, Source FROM paie.ParametreLegal WHERE Verifie = 0 AND DateFin IS NULL ORDER BY Code`);
  const ir = await db.query('SELECT TrancheMin, TrancheMax, Taux, DateDebut FROM paie.BaremeIR WHERE Verifie = 0 AND DateFin IS NULL ORDER BY TrancheMin');
  const tr = await db.query('SELECT SalaireMin, SalaireMax, Montant, DateDebut FROM paie.BaremeTRIMF WHERE Verifie = 0 AND DateFin IS NULL ORDER BY SalaireMin');
  let rc = [];
  try {
    rc = await db.query(`SELECT r.Type, r.Valeur, r.DateDebut, r.Source FROM paie.RegleConvention r JOIN paie.Convention c ON c.Id = r.ConventionId
      JOIN paie.Entreprise e ON e.ConventionCode = c.Code AND e.Id = 1 WHERE r.Verifie = 0 AND r.DateFin IS NULL ORDER BY r.Type`);
  } catch (e) { /* migration 10 absente */ }
  const num = (v) => (v == null ? 'sans limite' : new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 4 }).format(Number(v)).replace(/[  ]/g, ' '));
  const date = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
  const rows = [
    ...p.map((r) => ({ Objet: r.Code, Libelle: r.Libelle, Valeur: num(r.Valeur), Depuis: date(r.DateDebut), Source: r.Source || '', Confirme: '', Visa: '' })),
    ...ir.map((r) => ({ Objet: 'Barème IR', Libelle: `Tranche de ${num(r.TrancheMin)} à ${num(r.TrancheMax)} FCFA / an`, Valeur: `${num(r.Taux)} %`, Depuis: date(r.DateDebut), Source: '', Confirme: '', Visa: '' })),
    ...rc.map((r) => ({ Objet: 'Convention', Libelle: convention.TYPES[r.Type] || r.Type, Valeur: resumeRegle(r.Type, JSON.parse(r.Valeur)), Depuis: date(r.DateDebut), Source: r.Source || '', Confirme: '', Visa: '' })),
    ...tr.map((r) => ({ Objet: 'Barème TRIMF', Libelle: `Revenu annuel de ${num(r.SalaireMin)} à ${num(r.SalaireMax)} FCFA`, Valeur: `${num(r.Montant)} FCFA / an`, Depuis: date(r.DateDebut), Source: '', Confirme: '', Visa: '' })),
  ];
  const report = {
    title: 'Paramètres légaux à faire valider',
    subtitle: 'Valeurs en vigueur utilisées par le calcul de la paie et non encore vérifiées',
    landscape: true,
    kpis: [{ label: 'Valeurs à valider', value: String(rows.length) }],
    columns: [
      { key: 'Objet', label: 'Code', bold: true }, { key: 'Libelle', label: 'Libellé' }, { key: 'Valeur', label: 'Valeur utilisée', align: 'n' },
      { key: 'Depuis', label: 'Depuis le' }, { key: 'Source', label: 'Source indiquée' },
      { key: 'Confirme', label: 'Valeur confirmée' }, { key: 'Visa', label: 'Visa / remarque' },
    ],
    rows,
    totals: null,
    emptyMessage: 'Toutes les valeurs en vigueur sont déjà marquées vérifiées.',
  };
  return reportToHtml(report, entreprise);
}

module.exports = { executer, ficheValidation, controle, resumeRegle };
