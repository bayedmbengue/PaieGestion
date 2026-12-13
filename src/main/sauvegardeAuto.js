'use strict';
/**
 * Sauvegarde automatique quotidienne, copie hors du dossier de SQL Server et chiffrement.
 *
 *  - Chaque jour, à l'heure choisie (si PaieGestion est ouvert ; sinon dès son prochain démarrage), une sauvegarde
 *    complète vérifiée est faite (même procédure que la sauvegarde manuelle).
 *  - Si un « dossier de copie » est indiqué (disque externe, partage d'une autre machine…), le fichier .bak y est copié.
 *    Si une clé de chiffrement a été créée, la copie est CHIFFRÉE (.pgbk) : seule la clé privée, protégée par une phrase
 *    secrète et conservée hors du serveur par l'administrateur, permet de la relire (scripts/dechiffrer-sauvegarde.js).
 *    Le serveur ne garde que la clé publique : un voleur de la base ou du serveur ne peut pas déchiffrer les copies.
 *  - Les copies plus anciennes que la durée de conservation sont supprimées (les 3 plus récentes sont toujours gardées).
 *
 * Format .pgbk : « PGBK1\n » | longueur de la clé chiffrée (2 octets) | clé AES-256 chiffrée en RSA-OAEP-SHA256 |
 *                IV (12 octets) | données AES-256-GCM | étiquette GCM (16 octets).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const sauvegarde = require('./sauvegarde');
const journal = require('./journal');

const K = { AUTO: 'SAUVEGARDE_AUTO', HEURE: 'SAUVEGARDE_HEURE', COPIE: 'SAUVEGARDE_COPIE', CONSERV: 'SAUVEGARDE_CONSERVATION', CLE: 'SAUVEGARDE_CLE_PUBLIQUE', ETAT: 'SAUVEGARDE_AUTO_ETAT' };
const MAGIC = Buffer.from('PGBK1\n');
const GARDER_MIN = 3;

// ───────────── Réglages ─────────────
async function lireConfig(db) {
  const g = (k) => sauvegarde.lireParam(db, k);
  const etat = await g(K.ETAT);
  const cle = await g(K.CLE);
  return {
    auto: (await g(K.AUTO)) === '1',
    heure: (await g(K.HEURE)) || '13:00',
    copie: (await g(K.COPIE)) || '',
    conservation: Number(await g(K.CONSERV)) || 30,
    chiffrement: !!cle,
    empreinteCle: cle ? crypto.createHash('sha256').update(cle).digest('hex').slice(0, 16).replace(/(.{4})(?!$)/g, '$1-') : null,
    etat: etat ? JSON.parse(etat) : null,
  };
}

function validerHeure(h) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(h || '').trim());
  if (!m) throw new Error('Heure invalide : utilisez le format HH:MM, par exemple 13:00.');
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

async function enregistrerConfig(db, d, user) {
  const heure = validerHeure(d.heure || '13:00');
  const conservation = Math.trunc(Number(d.conservation || 30));
  if (!(conservation >= 7 && conservation <= 3650)) throw new Error('Durée de conservation : entre 7 et 3 650 jours.');
  const copie = String(d.copie || '').trim() ? sauvegarde.validerDossier(d.copie) : '';
  if (copie) {
    try { fs.mkdirSync(copie, { recursive: true }); fs.accessSync(copie, fs.constants.W_OK); } catch (e) {
      throw new Error(`Le dossier de copie « ${copie} » n'est pas accessible en écriture depuis l'ordinateur où tourne PaieGestion. (${e.code || e.message})`);
    }
  }
  await sauvegarde.ecrireParam(db, K.AUTO, d.auto ? '1' : '0');
  await sauvegarde.ecrireParam(db, K.HEURE, heure);
  await sauvegarde.ecrireParam(db, K.COPIE, copie);
  await sauvegarde.ecrireParam(db, K.CONSERV, String(conservation));
  const repo = require('./repo');
  await repo.audit(db, user, 'MODIFICATION', 'Sauvegarde', null, `automatique : ${d.auto ? 'oui' : 'non'}, ${heure}, copie : ${copie || 'aucune'}, ${conservation} j`);
  return lireConfig(db);
}

// ───────────── Clé de chiffrement ─────────────
/** Crée une paire de clés : la publique reste en base, la privée (chiffrée par la phrase secrète) est rendue UNE fois. */
async function creerCle(db, phrase, user) {
  const p = String(phrase || '');
  if (p.length < 12) throw new Error('Phrase secrète : 12 caractères au moins (une courte phrase est plus facile à retenir).');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: p },
  });
  await sauvegarde.ecrireParam(db, K.CLE, publicKey);
  const repo = require('./repo');
  await repo.audit(db, user, 'MODIFICATION', 'Sauvegarde', null, 'nouvelle clé de chiffrement des copies');
  const cfg = await lireConfig(db);
  return { clePrivee: privateKey, empreinte: cfg.empreinteCle };
}

async function supprimerCle(db, user) {
  await sauvegarde.ecrireParam(db, K.CLE, '');
  const repo = require('./repo');
  await repo.audit(db, user, 'MODIFICATION', 'Sauvegarde', null, 'chiffrement des copies désactivé');
  return lireConfig(db);
}

async function chiffrerFichier(src, dest, clePublique) {
  const cle = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const enc = crypto.publicEncrypt({ key: clePublique, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cle);
  const lg = Buffer.alloc(2); lg.writeUInt16BE(enc.length);
  const tmp = `${dest}.partiel`;
  const out = fs.createWriteStream(tmp);
  out.write(Buffer.concat([MAGIC, lg, enc, iv]));
  const c = crypto.createCipheriv('aes-256-gcm', cle, iv);
  // l'étiquette GCM n'est connue qu'à la fin du chiffrement : ajoutée en dernier
  const etiquette = new Transform({ transform(ch, _e, cb) { cb(null, ch); }, flush(cb) { cb(null, c.getAuthTag()); } });
  try {
    await pipeline(fs.createReadStream(src), c, etiquette, out);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* rien */ }
    throw e;
  }
  fs.renameSync(tmp, dest);
}

async function dechiffrerFichier(src, dest, clePrivee, phrase) {
  const fd = fs.openSync(src, 'r');
  let debut; let tag; let taille;
  try {
    taille = fs.fstatSync(fd).size;
    const tete = Buffer.alloc(MAGIC.length + 2);
    fs.readSync(fd, tete, 0, tete.length, 0);
    if (!tete.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Ce fichier n'est pas une copie chiffrée PaieGestion (.pgbk).");
    const lg = tete.readUInt16BE(MAGIC.length);
    const enc = Buffer.alloc(lg); fs.readSync(fd, enc, 0, lg, tete.length);
    const iv = Buffer.alloc(12); fs.readSync(fd, iv, 0, 12, tete.length + lg);
    tag = Buffer.alloc(16); fs.readSync(fd, tag, 0, 16, taille - 16);
    let cle;
    try {
      cle = crypto.privateDecrypt({ key: clePrivee, passphrase: String(phrase || ''), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, enc);
    } catch (e) { throw new Error('Phrase secrète incorrecte, ou clé qui ne correspond pas à cette copie.'); }
    debut = { cle, iv, offset: tete.length + lg + 12 };
  } finally { fs.closeSync(fd); }
  const d = crypto.createDecipheriv('aes-256-gcm', debut.cle, debut.iv);
  d.setAuthTag(tag);
  const tmp = `${dest}.partiel`;
  try {
    await pipeline(fs.createReadStream(src, { start: debut.offset, end: taille - 17 }), d, fs.createWriteStream(tmp));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* rien */ }
    throw new Error(`Copie altérée ou incomplète : déchiffrement refusé. (${e.message})`);
  }
  fs.renameSync(tmp, dest);
}

// ───────────── Exécution ─────────────
/** Supprime, dans le dossier de copie, les fichiers PaieGestion plus anciens que la conservation (3 gardés au moins). */
function purger(dossier, base, conservation, maintenant = new Date()) {
  const prefixe = `${String(base || 'PaieGestion').replace(/[^A-Za-z0-9_-]/g, '_')}_`;
  let fichiers;
  try { fichiers = fs.readdirSync(dossier).filter((f) => f.startsWith(prefixe) && /\.(bak|pgbk)$/i.test(f)); } catch { return []; }
  const infos = fichiers.map((f) => ({ f, t: fs.statSync(path.join(dossier, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  const limite = maintenant.getTime() - conservation * 86400000;
  const supprimes = [];
  infos.slice(GARDER_MIN).forEach((x) => { if (x.t < limite) { try { fs.unlinkSync(path.join(dossier, x.f)); supprimes.push(x.f); } catch { /* verrouillé */ } } });
  return supprimes;
}

/** Sauvegarde + copie (chiffrée si une clé existe) + purge. Ne lève pas d'erreur : renvoie l'état enregistré. */
async function executer(db, user = null, motif = 'automatique') {
  const debut = new Date();
  const etat = { date: debut.toISOString(), ok: false, motif };
  try {
    const r = await sauvegarde.sauvegarder(db, user, motif);
    etat.fichier = r.fichier;
    const cfg = await lireConfig(db);
    if (cfg.copie) {
      if (!fs.existsSync(r.fichier)) {
        throw new Error(`Sauvegarde faite sur le serveur SQL (${r.fichier}), mais ce fichier n'est pas lisible depuis l'ordinateur de PaieGestion : copie impossible. Choisissez un dossier de sauvegarde partagé.`);
      }
      const nom = path.basename(r.fichier);
      const cle = await sauvegarde.lireParam(db, K.CLE);
      const dest = path.join(cfg.copie, cle ? nom.replace(/\.bak$/i, '.pgbk') : nom);
      if (cle) await chiffrerFichier(r.fichier, dest, cle); else fs.copyFileSync(r.fichier, dest);
      etat.copie = dest;
      etat.chiffree = !!cle;
      etat.purges = purger(cfg.copie, db.cfg && db.cfg.database, cfg.conservation, debut).length;
    }
    etat.ok = true;
    journal.info(`Sauvegarde ${motif} réussie : ${etat.fichier}${etat.copie ? ` ; copie ${etat.chiffree ? 'chiffrée ' : ''}${etat.copie}` : ''}`);
  } catch (e) {
    etat.message = String(e.message || e).slice(0, 500);
    journal.erreur(`Sauvegarde ${motif} en échec`, etat.message);
  }
  etat.duree = Math.round((Date.now() - debut.getTime()) / 1000);
  try { await sauvegarde.ecrireParam(db, K.ETAT, JSON.stringify(etat)); } catch { /* base indisponible */ }
  return etat;
}

/** La sauvegarde du jour est-elle due ? (heure atteinte et pas encore réussie depuis cette heure-là) */
function estDue(cfg, maintenant = new Date(), dernierEssai = 0) {
  if (!cfg.auto) return false;
  const [h, m] = cfg.heure.split(':').map(Number);
  const seuil = new Date(maintenant); seuil.setHours(h, m, 0, 0);
  if (maintenant < seuil) {
    // avant l'heure du jour : rattrapage seulement si aucune sauvegarde réussie depuis plus de 24 h
    seuil.setDate(seuil.getDate() - 1);
  }
  const derniere = cfg.etat && cfg.etat.ok ? new Date(cfg.etat.date) : null;
  if (derniere && derniere >= seuil) return false;
  return maintenant.getTime() - dernierEssai >= 60 * 60 * 1000;   // après un échec : nouvel essai une heure plus tard
}

/** Vérifie toutes les 5 minutes s'il faut sauvegarder. getDb() renvoie la connexion courante (ou null). */
function demarrer(getDb, { intervalleMs = 5 * 60 * 1000 } = {}) {
  let enCours = false; let dernierEssai = 0;
  const tick = async () => {
    if (enCours) return;
    const db = getDb();
    if (!db) return;
    try {
      const cfg = await lireConfig(db);
      if (!estDue(cfg, new Date(), dernierEssai)) return;
      enCours = true; dernierEssai = Date.now();
      await executer(db, null, 'automatique');
    } catch (e) { journal.erreur('Planificateur de sauvegarde', e); } finally { enCours = false; }
  };
  const t = setInterval(tick, intervalleMs); t.unref();
  const t0 = setTimeout(tick, 30 * 1000); t0.unref();   // premier contrôle 30 s après le démarrage
  return { arreter: () => { clearInterval(t); clearTimeout(t0); }, tick };
}

module.exports = { lireConfig, enregistrerConfig, creerCle, supprimerCle, chiffrerFichier, dechiffrerFichier, purger, executer, estDue, demarrer, validerHeure, K };
