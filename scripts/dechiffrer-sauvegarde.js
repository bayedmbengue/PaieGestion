'use strict';
/**
 * Déchiffre une copie de sauvegarde PaieGestion (.pgbk) pour la restaurer.
 *
 *   node scripts\dechiffrer-sauvegarde.js "E:\Copies\PaieGestion_2026-12-12_130000.pgbk" "E:\cle_sauvegarde_PaieGestion.pem"
 *
 * La phrase secrète est demandée au clavier (rien ne s'affiche pendant la saisie). Le fichier .bak est écrit à côté de la
 * copie ; il se restaure ensuite comme une sauvegarde ordinaire (Paramètres > Sauvegarde > script de restauration).
 */
const fs = require('fs');
const path = require('path');
const { dechiffrerFichier } = require('../src/main/sauvegardeAuto');

function demanderMasque(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) { let d = ''; stdin.on('data', (c) => { d += c; }); stdin.on('end', () => resolve(d.replace(/\r?\n$/, ''))); return; }
    let saisie = '';
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const lire = (c) => {
      if (c === '\r' || c === '\n' || c === '\u0004') { stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', lire); process.stdout.write('\n'); resolve(saisie); }
      else if (c === '\u0003') { process.stdout.write('\n'); process.exit(1); }
      else if (c === '\u0008' || c === '\u007f') saisie = saisie.slice(0, -1);
      else saisie += c;
    };
    stdin.on('data', lire);
  });
}

(async () => {
  const [copie, cle] = process.argv.slice(2);
  if (!copie || !cle) {
    console.log('Utilisation : node scripts\\dechiffrer-sauvegarde.js "<copie .pgbk>" "<clé privée .pem>"');
    process.exit(1);
  }
  if (!fs.existsSync(copie)) throw new Error(`Copie introuvable : ${copie}`);
  if (!fs.existsSync(cle)) throw new Error(`Clé introuvable : ${cle}`);
  const dest = path.join(path.dirname(copie), path.basename(copie).replace(/\.pgbk$/i, '') + '.bak');
  if (fs.existsSync(dest)) throw new Error(`Le fichier ${dest} existe déjà : déplacez-le ou supprimez-le d'abord.`);
  const phrase = await demanderMasque('Phrase secrète de la clé : ');
  await dechiffrerFichier(copie, dest, fs.readFileSync(cle, 'utf8'), phrase);
  console.log(`Sauvegarde déchiffrée : ${dest}`);
})().catch((e) => { console.error(`Échec : ${e.message}`); process.exit(1); });
