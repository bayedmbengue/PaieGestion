'use strict';
/**
 * Mode réseau (HTTPS) : configuration et certificat du serveur.
 *
 * Fichier « reseau.json » (dossier %PROGRAMDATA%\PaieGestion, sinon %APPDATA%\PaieGestion) :
 *   { "port": 8443, "noms": ["paie.mon-sfd.sn"], "certificat": "C:\\chemin\\certificat.pfx", "motDePasse": "…" }
 * - Avec le certificat de votre organisation (« certificat » + « motDePasse ») : aucun avertissement dans les navigateurs.
 * - Sans certificat : un certificat auto-signé est créé (Windows : New-SelfSignedCertificate ; ailleurs : openssl),
 *   valable 5 ans, avec le nom et les adresses du serveur. Le fichier « .cer » produit à côté s'installe sur les postes
 *   (Autorités de certification racines de confiance) pour supprimer l'avertissement du navigateur.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const dossiers = () => [process.env.PROGRAMDATA && path.join(process.env.PROGRAMDATA, 'PaieGestion'),
  path.join(process.env.APPDATA || os.homedir(), 'PaieGestion')].filter(Boolean);

/** Configuration réseau : fichier reseau.json + options de la ligne de commande (--port 8443). */
function lireConfig(argv = process.argv) {
  let fichier = null; let cfg = {};
  for (const d of dossiers()) {
    const f = path.join(d, 'reseau.json');
    if (fs.existsSync(f)) { fichier = f; cfg = JSON.parse(fs.readFileSync(f, 'utf8')); break; }
  }
  const i = argv.indexOf('--port');
  if (i > 0 && argv[i + 1]) cfg.port = Number(argv[i + 1]);
  return { fichier, cfg: { port: 8443, noms: [], ...cfg } };
}

function adresses() {
  const ips = [];
  for (const l of Object.values(os.networkInterfaces())) for (const a of l || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) ips.push(a.address);
  return ips;
}

/** Crée un certificat auto-signé (PFX protégé par mot de passe + CER public). */
function creerAutoSigne(pfx, cer, passphrase, noms) {
  const host = os.hostname();
  const dns = [...new Set([host, `${host}.local`, 'localhost', ...noms])];
  const ips = ['127.0.0.1', ...adresses()];
  fs.mkdirSync(path.dirname(pfx), { recursive: true });
  if (process.platform === 'win32') {
    const san = [...dns.map((d) => `DNS=${d}`), ...ips.map((ip) => `IPAddress=${ip}`)].join('&');
    const script = `$ErrorActionPreference = 'Stop'
$c = New-SelfSignedCertificate -Subject 'CN=${host.replace(/'/g, '')} (PaieGestion)' -FriendlyName 'PaieGestion' -CertStoreLocation Cert:\\CurrentUser\\My -NotAfter (Get-Date).AddYears(5) -KeyExportPolicy Exportable -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -TextExtension @('2.5.29.17={text}${san}', '2.5.29.37={text}1.3.6.1.5.5.7.3.1')
$p = ConvertTo-SecureString -String $env:PG_PASS -Force -AsPlainText
try { Export-PfxCertificate -Cert $c -FilePath $env:PG_PFX -Password $p -CryptoAlgorithmOption AES256_SHA256 | Out-Null } catch { Export-PfxCertificate -Cert $c -FilePath $env:PG_PFX -Password $p | Out-Null }
Export-Certificate -Cert $c -FilePath $env:PG_CER | Out-Null`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { env: { ...process.env, PG_PASS: passphrase, PG_PFX: pfx, PG_CER: cer }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (r.error || r.status !== 0) throw new Error(`Création du certificat impossible : ${(r.error && r.error.message) || r.stderr}`);
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-cert-'));
  const cnf = path.join(tmp, 'c.cnf'); const key = path.join(tmp, 'k.pem'); const crt = path.join(tmp, 'c.pem');
  fs.writeFileSync(cnf, `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=${host} (PaieGestion)\n[ext]\nsubjectAltName=${[...dns.map((d) => `DNS:${d}`), ...ips.map((ip) => `IP:${ip}`)].join(',')}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`);
  const run = (args) => { const r = spawnSync('openssl', args, { encoding: 'utf8', env: { ...process.env, PG_PASS: passphrase } }); if (r.error || r.status !== 0) throw new Error(`openssl : ${(r.error && r.error.message) || r.stderr}`); };
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1825', '-keyout', key, '-out', crt, '-config', cnf]);
  run(['pkcs12', '-export', '-inkey', key, '-in', crt, '-out', pfx, '-passout', 'env:PG_PASS']);
  fs.copyFileSync(crt, cer);
  fs.rmSync(tmp, { recursive: true, force: true });
}

/** Certificat à utiliser : celui de la configuration, sinon l'auto-signé (créé au premier lancement). */
function certificat({ fichier, cfg }) {
  if (cfg.certificat) {
    if (!fs.existsSync(cfg.certificat)) throw new Error(`Certificat introuvable : ${cfg.certificat} (reseau.json).`);
    return { pfx: fs.readFileSync(cfg.certificat), passphrase: cfg.motDePasse || '', autoSigne: false, cer: null };
  }
  const dir = fichier ? path.dirname(fichier) : dossiers()[dossiers().length - 1];
  const pfx = path.join(dir, 'certificat-paiegestion.pfx');
  const cer = path.join(dir, 'certificat-paiegestion.cer');
  const cfgFile = fichier || path.join(dir, 'reseau.json');
  let pass = cfg.motDePasseAutoSigne;
  if (!fs.existsSync(pfx) || !pass) {
    pass = crypto.randomBytes(18).toString('base64url');
    creerAutoSigne(pfx, cer, pass, cfg.noms || []);
    const sauve = { ...cfg, motDePasseAutoSigne: pass };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify(sauve, null, 2));
  }
  return { pfx: fs.readFileSync(pfx), passphrase: pass, autoSigne: true, cer: fs.existsSync(cer) ? cer : null };
}

module.exports = { lireConfig, certificat, creerAutoSigne, adresses };
