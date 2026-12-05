'use strict';
/**
 * Bulletins figés à la clôture.
 * À chaque clôture, chaque bulletin est enregistré tel qu'il est imprimé (document HTML autonome) avec son empreinte SHA-256.
 * Les PDF d'une période clôturée sont ensuite produits à partir de cette copie : une modification ultérieure de la fiche
 * employé, de l'entreprise ou des paramètres ne change plus un bulletin déjà clôturé. Une copie dont l'empreinte ne
 * correspond plus est refusée (modification directe dans la base).
 * Une réouverture puis une nouvelle clôture crée une nouvelle version ; les versions précédentes sont conservées.
 */
const crypto = require('crypto');
const repo = require('./repo');
const { bulletinsDocument } = require('./bulletin');

const empreinte = (html) => crypto.createHash('sha256').update(String(html), 'utf8').digest('hex');

/** Corps d'un document HTML (ce qui est entre <body> et </body>). */
function corps(html) {
  const s = String(html);
  const a = s.indexOf('<body>');
  const b = s.lastIndexOf('</body>');
  return a >= 0 && b > a ? s.slice(a + 6, b) : s;
}

/** Réunit plusieurs documents de bulletins en un seul (styles du premier document, pages à la suite). */
function assembler(docs) {
  if (!docs.length) return '';
  if (docs.length === 1) return docs[0];
  const premier = String(docs[0]);
  const debut = premier.slice(0, premier.indexOf('<body>') + 6);
  return `${debut}${docs.map(corps).join('')}</body></html>`;
}

/** Contrôles faits AVANT d'archiver : période ouverte avec au moins un bulletin. */
async function verifierAvantCloture(db, periodeId) {
  const p = (await db.query('SELECT Id, Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id=@id', { id: periodeId }))[0];
  if (!p) throw new Error('Période introuvable.');
  if (p.Cloturee) throw new Error('Cette période est déjà clôturée.');
  const n = (await db.query('SELECT COUNT(*) AS n FROM paie.BulletinPaie WHERE PeriodeId=@id', { id: periodeId }))[0].n;
  if (!n) throw new Error('Aucun bulletin à clôturer : calculez la paie avant de clôturer.');
  return p;
}

/** Enregistre la copie figée de tous les bulletins de la période (nouvelle version). Renvoie { version, count }. */
async function archiverPeriode(db, periodeId, user) {
  const data = await repo.getBulletins(db, periodeId, null);
  const docs = data.bulletins.map((b) => {
    const html = bulletinsDocument({ periode: data.periode, entreprise: data.entreprise, bulletins: [b] });
    return { b, html, hash: empreinte(html) };
  });
  let version = 0;
  await db.tx(async (run) => {
    version = Number((await run('SELECT ISNULL(MAX(Version), 0) + 1 AS v FROM paie.ArchiveBulletin WITH (UPDLOCK, HOLDLOCK) WHERE PeriodeId=@p', { p: periodeId }))[0].v);
    for (const { b, html, hash } of docs) {
      await run(`INSERT INTO paie.ArchiveBulletin (PeriodeId, Version, EmployeId, Matricule, NomComplet, Net, Html, Empreinte, UtilisateurId)
        VALUES (@p, @v, @e, @m, @n, @net, @h, @x, @u)`,
      { p: periodeId, v: version, e: b.EmployeId, m: String(b.Matricule || ''), n: `${b.Nom || ''} ${b.Prenom || ''}`.trim(), net: Number(b.Net || 0), h: html, x: hash, u: user ? user.id : null });
    }
  });
  await repo.audit(db, user, 'ARCHIVAGE', 'PeriodePaie', periodeId, `version ${version} : ${docs.length} bulletin(s)`);
  return { version, count: docs.length };
}

/** Clôture avec archivage : contrôles, copie figée des bulletins, puis clôture. */
async function cloturerEtArchiver(db, periodeId, user) {
  await verifierAvantCloture(db, periodeId);
  const a = await archiverPeriode(db, periodeId, user);
  await repo.cloturerPeriode(db, periodeId, user);
  return a;
}

/** Dernière version archivée d'une période : { version, date, count } ou null. */
async function etatArchive(db, periodeId) {
  const r = (await db.query(`SELECT TOP 1 Version, MIN(DateArchivage) AS DateArchivage, COUNT(*) AS n FROM paie.ArchiveBulletin
    WHERE PeriodeId=@p GROUP BY Version ORDER BY Version DESC`, { p: periodeId }))[0];
  return r ? { version: r.Version, date: r.DateArchivage, count: r.n } : null;
}

/**
 * Document des bulletins archivés (dernière version) d'une période, ou d'un seul bulletin.
 * Renvoie null s'il n'existe pas d'archive (période clôturée avant cette fonction). Refuse une copie altérée.
 */
async function documentArchive(db, periodeId, bulletinId) {
  const etat = await etatArchive(db, periodeId);
  if (!etat) return null;
  let employeId = null;
  if (bulletinId) {
    const b = (await db.query('SELECT EmployeId FROM paie.BulletinPaie WHERE Id=@b AND PeriodeId=@p', { b: bulletinId, p: periodeId }))[0];
    if (!b) return null;
    employeId = b.EmployeId;
  }
  const rows = await db.query(`SELECT EmployeId, Matricule, NomComplet, Html, Empreinte FROM paie.ArchiveBulletin
    WHERE PeriodeId=@p AND Version=@v AND (@e IS NULL OR EmployeId=@e) ORDER BY NomComplet`, { p: periodeId, v: etat.version, e: employeId });
  if (!rows.length) return null;
  const alteres = rows.filter((r) => empreinte(r.Html) !== String(r.Empreinte).trim());
  if (alteres.length) {
    throw new Error(`Archive modifiée : le bulletin de ${alteres.map((r) => `${r.NomComplet} (${r.Matricule})`).join(', ')} ne correspond plus à son empreinte de clôture. ` +
      "Il n'est pas délivré. Signalez-le à l'administrateur (Paramètres > Diagnostic).");
  }
  return { html: assembler(rows.map((r) => r.Html)), version: etat.version, date: etat.date, count: rows.length };
}

/** Contrôle de toutes les archives : nombre de bulletins archivés et liste de ceux dont l'empreinte ne correspond plus. */
async function controlerArchives(db) {
  const rows = await db.query(`SELECT a.Id, a.Version, a.Matricule, a.NomComplet, a.Html, a.Empreinte, p.Annee, p.Mois
    FROM paie.ArchiveBulletin a JOIN paie.PeriodePaie p ON p.Id = a.PeriodeId ORDER BY p.Annee, p.Mois, a.Version`);
  const alteres = rows.filter((r) => empreinte(r.Html) !== String(r.Empreinte).trim())
    .map((r) => ({ Annee: r.Annee, Mois: r.Mois, Version: r.Version, Matricule: r.Matricule, NomComplet: r.NomComplet }));
  return { total: rows.length, alteres };
}

module.exports = { empreinte, assembler, corps, verifierAvantCloture, archiverPeriode, cloturerEtArchiver, etatArchive, documentArchive, controlerArchives };
