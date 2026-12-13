'use strict';
/**
 * Lancement sans Electron : démarre un serveur local et ouvre PaieGestion dans une fenêtre Edge/Chrome
 * (mode « application », sans barre d'adresse). À utiliser quand Windows bloque electron.exe.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const config = require('./src/main/config');
const { Database } = require('./src/main/dbcore');
const { openDatabase, cleanCfg } = require('./src/main/session');
const { createWebHost } = require('./src/web/webhost');
const pkg = require('./package.json');
const journal = require('./src/main/journal');

let host = null;
let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  journal.info(`Arrêt de PaieGestion (code ${code})`);
  try { if (host) await host.close(); } catch { /* arrêt */ }
  process.exit(code);
}

function findBrowser() {
  const bases = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = [
    ...bases.map((b) => path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...bases.map((b) => path.join(b, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function openBrowser(url) {
  const exe = findBrowser();
  if (exe) {
    const profile = path.join(process.env.APPDATA || process.cwd(), 'PaieGestion', 'navigateur');
    spawn(exe, [`--app=${url}`, `--user-data-dir=${profile}`, '--window-size=1360,860', '--no-first-run', '--no-default-browser-check'],
      { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  if (process.platform === 'win32') { spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref(); return true; }
  return false;
}

// « node server.js --reseau » : serveur HTTPS pour plusieurs postes du réseau local (voir src/web/certificat.js)
const RESEAU = process.argv.includes('--reseau');

(async () => {
  journal.surveillerProcessus();
  journal.info(`Démarrage de PaieGestion ${pkg.version}${RESEAU ? ' (mode réseau)' : ''} — Node ${process.version}`);
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  if (RESEAU) {
    const cert = require('./src/web/certificat');
    const conf = cert.lireConfig();
    const c = cert.certificat(conf);
    host = createWebHost({ config, Database, openDatabase, cleanCfg, version: pkg.version,
      reseau: { port: conf.cfg.port, pfx: c.pfx, passphrase: c.passphrase, noms: conf.cfg.noms } });
    await host.init();
    const port = await host.listen();
    const os = require('os');
    console.log('PaieGestion — serveur réseau HTTPS démarré (laissez cette fenêtre ouverte).');
    console.log('Adresses à ouvrir depuis les postes :');
    for (const a of [os.hostname(), ...cert.adresses()]) console.log(`   https://${a}:${port}/`);
    if (c.autoSigne) {
      console.log('\nCertificat auto-signé : les navigateurs afficheront un avertissement tant qu\'il n\'est pas installé.');
      if (c.cer) console.log(`Pour le supprimer, installez sur chaque poste le fichier :\n   ${c.cer}\n   (double-clic > Installer le certificat > Ordinateur local > Autorités de certification racines de confiance)`);
      console.log('Vous pouvez aussi indiquer le certificat de votre organisation dans reseau.json (« certificat », « motDePasse »).');
    }
    openBrowser(`https://localhost:${port}/`);
    return;
  }
  host = createWebHost({ config, Database, openDatabase, cleanCfg, version: pkg.version, onIdle: () => { journal.info('Arrêt après inactivité'); shutdown(0); } });
  await host.init();
  const port = await host.listen();
  const url = `http://127.0.0.1:${port}/?k=${host.token}`;
  console.log('PaieGestion démarre… (ne fermez pas cette fenêtre tant que vous travaillez)');
  if (journal.dossierJournaux()) console.log(`Journal technique : ${journal.dossierJournaux()}`);
  if (!openBrowser(url)) console.log('Aucun navigateur trouvé. Ouvrez cette adresse dans Edge ou Chrome :\n' + url);
})().catch((err) => { journal.erreur('Erreur au démarrage', err); console.error('Erreur au démarrage :', err.message); process.exit(1); });
