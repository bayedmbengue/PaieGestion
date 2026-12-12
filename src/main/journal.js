'use strict';
/**
 * Journal technique : un fichier texte par jour, dans %PROGRAMDATA%\PaieGestion\journaux (sinon %APPDATA%\PaieGestion\journaux).
 *   2026-12-12 14:03:22 ERREUR [paie:calculer] Paramètre légal manquant : IPRES_RG_PLAFOND
 * Les fichiers de plus de 30 jours sont supprimés. Aucune donnée de paie n'y est écrite : seulement les événements
 * techniques (démarrage, arrêt, erreurs, sauvegardes). Une écriture qui échoue n'interrompt jamais l'application.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONSERVATION_JOURS = 30;
let dossier = null;
let purgeFaite = '';

function dossierJournaux() {
  if (dossier) return dossier;
  if (process.env.NODE_TEST_CONTEXT) return null;   // tests automatiques : pas d'écriture hors du dossier imposé
  const bases = [process.env.PAIEGESTION_JOURNAUX, process.env.PROGRAMDATA && path.join(process.env.PROGRAMDATA, 'PaieGestion', 'journaux'),
    path.join(process.env.APPDATA || os.homedir(), 'PaieGestion', 'journaux')].filter(Boolean);
  for (const d of bases) {
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); dossier = d; return d; } catch { /* dossier suivant */ }
  }
  return null;
}

const p2 = (n) => String(n).padStart(2, '0');
const jour = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const heure = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;

function purger(d, maintenant) {
  const j = jour(maintenant);
  if (purgeFaite === j) return;
  purgeFaite = j;
  try {
    const limite = maintenant.getTime() - CONSERVATION_JOURS * 86400000;
    for (const f of fs.readdirSync(d)) {
      const m = /^paiegestion-(\d{4})-(\d{2})-(\d{2})\.log$/.exec(f);
      if (m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() < limite) fs.unlinkSync(path.join(d, f));
    }
  } catch { /* purge facultative */ }
}

/** Écrit une ligne. niveau : INFO, ALERTE, ERREUR. */
function ecrire(niveau, message, maintenant = new Date()) {
  const d = dossierJournaux();
  if (!d) return;
  const texte = String(message == null ? '' : message).replace(/[\r\n]+/g, ' | ').slice(0, 2000);
  try {
    fs.appendFileSync(path.join(d, `paiegestion-${jour(maintenant)}.log`), `${jour(maintenant)} ${heure(maintenant)} ${niveau} ${texte}${os.EOL}`, 'utf8');
    purger(d, maintenant);
  } catch { /* disque plein, droits… : on continue */ }
}

const info = (m) => ecrire('INFO', m);
const alerte = (m) => ecrire('ALERTE', m);
const erreur = (m, e) => ecrire('ERREUR', e ? `${m} : ${(e && e.stack) || e}` : m);

/** Erreurs non rattrapées : notées avant l'arrêt. */
function surveillerProcessus() {
  process.on('uncaughtException', (e) => { erreur('Erreur non rattrapée', e); console.error(e); process.exit(1); });
  process.on('unhandledRejection', (e) => { erreur('Promesse rejetée non traitée', e); });
}

/** Pour les tests : dossier imposé. */
function _dossier(d) { dossier = d; purgeFaite = ''; }

module.exports = { info, alerte, erreur, ecrire, dossierJournaux, surveillerProcessus, CONSERVATION_JOURS, _dossier };
