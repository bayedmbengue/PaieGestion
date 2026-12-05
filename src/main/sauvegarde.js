'use strict';
/**
 * Sauvegarde de la base depuis l'application.
 * Le fichier .bak est écrit PAR SQL SERVER, sur l'ordinateur où tourne SQL Server : le dossier choisi est donc un dossier
 * de ce serveur (ou un partage réseau accessible au service SQL Server).
 * Chaque sauvegarde est « COPY_ONLY » (elle ne perturbe pas un plan de sauvegarde existant), avec somme de contrôle,
 * puis vérifiée (RESTORE VERIFYONLY). La restauration se fait dans SSMS, en administrateur : l'application en fournit le script.
 */
const repo = require('./repo');

const CLE_DOSSIER = 'SAUVEGARDE_DOSSIER';
const CLE_DERNIERE = 'SAUVEGARDE_DERNIERE';
const RAPPEL_JOURS = 7;
/** Script à exécuter par un administrateur pour donner au compte de l'application le droit de sauvegarder. */
const droitSql = (base = 'PaieGestion', compte = 'paie_app') => `USE [${String(base).replace(/]/g, ']]')}];\nALTER ROLE db_backupoperator ADD MEMBER [${String(compte).replace(/]/g, ']]')}];`;

async function lireParam(db, cle) {
  const r = (await db.query('SELECT Valeur FROM paie.ParametreApp WHERE Cle=@k', { k: cle }))[0];
  return r ? r.Valeur : null;
}
async function ecrireParam(db, cle, valeur) {
  await db.query(`MERGE paie.ParametreApp AS t USING (SELECT @k AS Cle, @v AS Valeur) AS s ON t.Cle = s.Cle
    WHEN MATCHED THEN UPDATE SET Valeur = s.Valeur WHEN NOT MATCHED THEN INSERT (Cle, Valeur) VALUES (s.Cle, s.Valeur);`, { k: cle, v: valeur });
}

/** Contrôle un chemin de dossier saisi : absolu (C:\…, \\serveur\partage ou /…), sans caractères dangereux. */
function validerDossier(dossier) {
  const d = String(dossier || '').trim().replace(/[\\/]+$/, '');
  if (!d) throw new Error('Indiquez le dossier de sauvegarde.');
  if (d.length > 300) throw new Error('Chemin trop long (300 caractères au plus).');
  if (/['";*?<>|\u0000-\u001f]/.test(d)) throw new Error('Le chemin contient un caractère non autorisé (\' " ; * ? < > |).');
  if (!/^([A-Za-z]:\\|\\\\[^\\]+\\[^\\]+|\/)/.test(d + '\\')) throw new Error('Indiquez un chemin complet, par exemple D:\\Sauvegardes\\PaieGestion ou \\\\serveur\\partage\\PaieGestion.');
  return d;
}

/** Nom de fichier horodaté, avec le séparateur du système du serveur (\ pour Windows, / sinon). */
function cheminFichier(dossier, base, date = new Date()) {
  const sep = dossier.startsWith('/') ? '/' : '\\';
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${p2(date.getMonth() + 1)}-${p2(date.getDate())}_${p2(date.getHours())}${p2(date.getMinutes())}${p2(date.getSeconds())}`;
  const nom = String(base || 'PaieGestion').replace(/[^A-Za-z0-9_-]/g, '_');
  return `${dossier}${sep}${nom}_${stamp}.bak`;
}

/** Traduit les erreurs de SQL Server en consignes compréhensibles. */
function messageErreur(e, dossier, base) {
  const msg = String((e && e.message) || e);
  const num = e && (e.number || (e.originalError && e.originalError.info && e.originalError.info.number));
  if (num === 262 || /permission denied|BACKUP DATABASE permission/i.test(msg)) {
    return `Le compte SQL de l'application n'a pas le droit de sauvegarder la base. Dans SSMS, en administrateur, exécutez :\n${droitSql(base)}\n(${msg})`;
  }
  if (/Operating system error 5|Access is denied|Accès refusé/i.test(msg)) {
    return `Le service SQL Server n'a pas le droit d'écrire dans « ${dossier} ». Donnez-lui l'accès en écriture à ce dossier (compte du service, souvent NT Service\\MSSQLSERVER), ou choisissez un autre dossier. (${msg})`;
  }
  if (/Operating system error 3|cannot find the path|chemin d'accès spécifié/i.test(msg)) {
    return `Le dossier « ${dossier} » n'existe pas sur l'ordinateur où tourne SQL Server. Créez-le ou choisissez-en un autre. (${msg})`;
  }
  return msg;
}

/** Dossier choisi, ou dossier de sauvegarde par défaut de l'instance SQL Server (SQL Server 2019 et suivants). */
async function dossierEffectif(db) {
  const choisi = await lireParam(db, CLE_DOSSIER);
  if (choisi) return { dossier: choisi, parDefaut: false };
  try {
    const r = (await db.query("SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS NVARCHAR(400)) AS d"))[0];
    if (r && r.d) return { dossier: String(r.d).replace(/[\\/]+$/, ''), parDefaut: true };
  } catch (e) { /* propriété absente sur les anciennes versions */ }
  return { dossier: null, parDefaut: true };
}

async function droits(db) {
  try {
    const r = (await db.query(`SELECT IS_ROLEMEMBER('db_backupoperator') AS bo, IS_ROLEMEMBER('db_owner') AS ow, IS_SRVROLEMEMBER('sysadmin') AS sa`))[0];
    return { peutSauvegarder: !!(r.bo || r.ow || r.sa), script: droitSql(db.cfg.database, db.cfg.user || 'paie_app') };
  } catch (e) { return { peutSauvegarder: null, script: droitSql(db.cfg.database, db.cfg.user || 'paie_app') }; }
}

/** Historique des sauvegardes de la base (msdb si lisible, sinon journal d'audit). */
async function historique(db) {
  try {
    const rows = await db.query(`SELECT TOP 20 b.backup_finish_date AS Date, b.backup_size AS Taille, m.physical_device_name AS Fichier, b.is_copy_only AS CopyOnly
      FROM msdb.dbo.backupset b JOIN msdb.dbo.backupmediafamily m ON m.media_set_id = b.media_set_id
      WHERE b.database_name = DB_NAME() AND b.type = 'D' ORDER BY b.backup_finish_date DESC`);
    return { source: 'msdb', rows: rows.map((r) => ({ Date: r.Date, Fichier: r.Fichier, Taille: r.Taille == null ? null : Number(r.Taille) })) };
  } catch (e) {
    const rows = await db.query(`SELECT TOP 20 DateAction AS Date, Details FROM paie.JournalAudit WHERE Action = N'SAUVEGARDE' ORDER BY DateAction DESC`);
    return { source: 'audit', rows: rows.map((r) => ({ Date: r.Date, Fichier: String(r.Details || '').replace(/^[^:]*:\s*/, ''), Taille: null })) };
  }
}

async function etat(db) {
  const { dossier, parDefaut } = await dossierEffectif(db);
  const derniere = await lireParam(db, CLE_DERNIERE);
  return { dossier, parDefaut, derniere: derniere ? JSON.parse(derniere) : null, droits: await droits(db), historique: await historique(db), base: db.cfg.database };
}

async function definirDossier(db, dossier, user) {
  const d = validerDossier(dossier);
  await ecrireParam(db, CLE_DOSSIER, d);
  await repo.audit(db, user, 'MODIFICATION', 'Sauvegarde', null, `dossier : ${d}`);
  return d;
}

/** Sauvegarde complète vérifiée. `motif` : « manuelle » ou « clôture ». Renvoie { fichier, date }. */
async function sauvegarder(db, user, motif = 'manuelle') {
  const { dossier } = await dossierEffectif(db);
  if (!dossier) throw new Error('Aucun dossier de sauvegarde : choisissez-le dans Paramètres > Sauvegarde.');
  const fichier = cheminFichier(dossier, db.cfg.database);
  try {
    await db.query(`DECLARE @db SYSNAME = DB_NAME();
      BACKUP DATABASE @db TO DISK = @f WITH COPY_ONLY, INIT, CHECKSUM, NAME = @n;
      RESTORE VERIFYONLY FROM DISK = @f WITH CHECKSUM;`, { f: fichier, n: `PaieGestion - sauvegarde ${motif}` });
  } catch (e) {
    await repo.audit(db, user, 'ECHEC_SAUVEGARDE', 'Sauvegarde', null, `${motif} : ${String(e.message).slice(0, 300)}`);
    throw new Error(messageErreur(e, dossier, db.cfg.database));
  }
  const date = new Date().toISOString();
  await ecrireParam(db, CLE_DERNIERE, JSON.stringify({ date, fichier, motif }));
  await repo.audit(db, user, 'SAUVEGARDE', 'Sauvegarde', null, `${motif} : ${fichier}`);
  return { fichier, date };
}

/** Rappel affiché sur l'accueil : dernière sauvegarde et nombre de jours écoulés. */
async function rappel(db, now = new Date()) {
  const v = await lireParam(db, CLE_DERNIERE);
  const d = v ? JSON.parse(v) : null;
  const jours = d ? Math.floor((now - new Date(d.date)) / 86400000) : null;
  return { derniere: d, jours, aFaire: !d || jours >= RAPPEL_JOURS, seuil: RAPPEL_JOURS };
}

/** Script de restauration à exécuter dans SSMS par un administrateur SQL Server. */
function scriptRestauration(db, fichier) {
  const f = String(fichier || '').trim();
  if (!f || !/\.bak$/i.test(f) || /[\u0000-\u001f]/.test(f)) throw new Error('Choisissez un fichier de sauvegarde (.bak).');
  const base = String(db.cfg.database || 'PaieGestion');
  const id = `[${base.replace(/]/g, ']]')}]`;
  const lit = (s) => `N'${s.replace(/'/g, "''")}'`;
  return `/* Restauration de la base ${base}
   Fichier : ${f.replace(/\*\//g, '* /')}
   1. Fermez PaieGestion sur TOUS les postes.
   2. Ouvrez SSMS en administrateur de SQL Server, collez ce script et exécutez-le.
   Attention : la base actuelle est REMPLACÉE par le contenu de la sauvegarde.
   Conseil : faites d'abord une sauvegarde de l'état actuel (Paramètres > Sauvegarde). */
USE master;
ALTER DATABASE ${id} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
RESTORE DATABASE ${id} FROM DISK = ${lit(f)} WITH REPLACE, CHECKSUM, RECOVERY;
ALTER DATABASE ${id} SET MULTI_USER;
`;
}

module.exports = { validerDossier, cheminFichier, messageErreur, dossierEffectif, etat, definirDossier, sauvegarder, rappel, scriptRestauration, lireParam, ecrireParam, RAPPEL_JOURS, droitSql };
