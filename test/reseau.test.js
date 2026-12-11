'use strict';
// Double authentification (TOTP) et mode réseau HTTPS (sessions par navigateur, cookie Secure, HSTS, hôte, origine).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { createWebHost } = require('../src/web/webhost');
const { hashPassword } = require('../src/main/auth');
const totp = require('../src/main/totp');
const cert = require('../src/web/certificat');

test('TOTP : vecteurs de la RFC 6238, fenêtre de ±30 s, rejeu refusé, codes de secours', () => {
  const s = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(s, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual([59, 1111111109, 1234567890, 2000000000].map((t) => totp.code(s, Math.floor(t / 30))), ['287082', '081804', '005924', '279037']);
  const ms = 1234567890 * 1000;
  assert.equal(totp.verifier(s, '005924', { ms }), Math.floor(1234567890 / 30));
  assert.equal(totp.verifier(s, totp.code(s, Math.floor(1234567890 / 30) - 1), { ms }), Math.floor(1234567890 / 30) - 1);   // 30 s de retard : accepté
  assert.equal(totp.verifier(s, totp.code(s, Math.floor(1234567890 / 30) - 2), { ms }), null);                              // 60 s : refusé
  assert.equal(totp.verifier(s, '005924', { ms, dernierPas: Math.floor(1234567890 / 30) }), null);                           // déjà utilisé
  assert.equal(totp.verifier(s, 'abcdef', { ms }), null);
  assert.equal(totp.base32Decode(totp.genererSecret()).length, 20);
  const { codes, stockage } = totp.codesSecours();
  assert.equal(codes.length, 8); assert.match(codes[0], /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.ok(!stockage.includes(codes[0]));                                   // seules les empreintes sont gardées
  const reste = totp.utiliserSecours(stockage, codes[3].toLowerCase());
  assert.equal(reste.split(';').length, 7);
  assert.equal(totp.utiliserSecours(reste, codes[3]), null);                 // un code ne sert qu'une fois
  assert.match(totp.uri(s, 'admin', 'PaieGestion (SFD)'), /^otpauth:\/\/totp\/PaieGestion%20\(SFD\):admin\?secret=GEZ.+&issuer=PaieGestion%20\(SFD\)&algorithm=SHA1&digits=6&period=30$/);
});

// ───────── Base simulée : un utilisateur, avec ou sans double authentification
function base({ role = 'ADMIN', totpActif = false, secret = null } = {}) {
  const pw = hashPassword('MotDePasse1');
  const u = { Id: 3, Login: 'pdiabel', NomComplet: 'Pape', MotDePasseHash: pw.hash, Sel: pw.salt, Actif: 1, DoitChangerMdp: 0, TotpActif: totpActif ? 1 : 0, Role: role,
    TotpSecret: secret, TotpDernierPas: null, TotpCodesSecours: null };
  const db = {
    u, cfg: { server: 'x', port: 1433, database: 'PaieGestion' },
    async query(sql, p = {}) {
      if (/COUNT\(\*\) AS n FROM paie\.JournalAudit/.test(sql)) return [{ n: 0 }];
      if (/FROM paie\.Utilisateur u JOIN paie\.Role r ON r\.Id = u\.RoleId WHERE u\.Login = @l/.test(sql)) return p.l === u.Login ? [u] : [];
      if (/SELECT TotpSecret, TotpActif, TotpDernierPas, TotpCodesSecours FROM paie\.Utilisateur/.test(sql)) return [u];
      if (/SELECT TotpSecret, TotpActif, TotpDernierPas FROM paie\.Utilisateur/.test(sql)) return [u];
      if (/SELECT TotpActif, TotpCodesSecours FROM paie\.Utilisateur/.test(sql)) return [u];
      if (/UPDATE paie\.Utilisateur SET TotpSecret = @s, TotpActif = 1/.test(sql)) { Object.assign(u, { TotpSecret: p.s, TotpActif: 1, TotpDernierPas: p.p, TotpCodesSecours: p.c }); return []; }
      if (/UPDATE paie\.Utilisateur SET TotpDernierPas = @p/.test(sql)) { u.TotpDernierPas = p.p; return []; }
      if (/UPDATE paie\.Utilisateur SET TotpCodesSecours = @c WHERE/.test(sql)) { u.TotpCodesSecours = p.c; return []; }
      if (/SELECT Nom FROM paie\.Entreprise/.test(sql)) return [{ Nom: 'SFD' }];
      if (/COUNT\(\*\) AS n FROM paie\.Utilisateur/.test(sql)) return [{ n: 1 }];
      return [];
    },
    close: async () => {},
  };
  return db;
}
const fakeConfig = { loadConfig: () => ({ cfg: { server: 'x', database: 'PaieGestion' } }), saveConfig: () => ({ encrypted: true }), publicView: (c) => ({ ...c }) };

async function hote(db, opts = {}) {
  const host = createWebHost({ config: fakeConfig, Database: { test: async () => ({ ok: true }) }, openDatabase: async () => db, cleanCfg: (i) => i, ...opts });
  await host.init();
  const port = await host.listen();
  return { host, port };
}

/** Client minimal : garde ses cookies (une instance = un navigateur). */
function navigateur(port, { secure = false, ca = null, host = '127.0.0.1' } = {}) {
  const jar = {};
  const lib = secure ? https : http;
  const req = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
    const r = lib.request({ host: '127.0.0.1', port, method, path: p, ca, servername: 'localhost',
      headers: { Host: `${host}:${port}`, Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      for (const c of [].concat(res.headers['set-cookie'] || [])) { const m = /^([^=]+)=([^;]*)/.exec(c); jar[m[1]] = m[2]; }
      const ch = []; res.on('data', (x) => ch.push(x)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(ch).toString('utf8') }));
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
  const call = async (channel, ...args) => JSON.parse((await req('POST', '/api/call', { channel, args })).text);
  return { req, call, jar };
}

test("double authentification : obligatoire pour l'administrateur, activation, puis connexion en deux étapes", async () => {
  const db = base();
  const { host, port } = await hote(db);
  try {
    const nav = navigateur(port);
    await nav.req('GET', `/?k=${host.token}`);
    let r = await nav.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.equal(r.data.must2fa, true);
    r = await nav.call('emp:list');
    assert.match(r.error, /Double authentification obligatoire/);       // rien d'autre avant l'activation
    const st = (await nav.call('auth:totpStart')).data;
    assert.match(st.uri, /^otpauth:\/\/totp\/PaieGestion%20\(SFD\):pdiabel/);
    assert.match((await nav.call('auth:totpConfirm', { code: '000000' })).error, /Code incorrect/);
    r = await nav.call('auth:totpConfirm', { code: totp.code(st.secret, totp.pasCourant()) });
    assert.equal(r.data.codes.length, 8);
    assert.equal(r.data.user.must2fa, false);
    assert.equal(db.u.TotpActif, 1);
    const secours = r.data.codes;
    await nav.call('auth:logout');
    // nouvelle connexion : le mot de passe ne suffit plus
    r = await nav.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.deepEqual(r.data, { deuxFacteurs: true, login: 'pdiabel' });
    assert.equal((await nav.call('auth:status')).data.user, null);
    assert.match((await nav.call('auth:verify2fa', { code: '123456' })).error, /Code incorrect/);
    // le code déjà utilisé à l'activation est refusé (rejeu), un code de secours passe
    assert.match((await nav.call('auth:verify2fa', { code: totp.code(st.secret, totp.pasCourant()) })).error, /Code incorrect/);
    r = await nav.call('auth:verify2fa', { code: secours[0] });
    assert.equal(r.data.login, 'pdiabel');
    assert.equal(db.u.TotpCodesSecours.split(';').length, 7);
    assert.deepEqual((await nav.call('auth:totpStatus')).data, { actif: true, obligatoire: true, secoursRestants: 7 });
    assert.match((await nav.call('users:reset2fa', 3)).error, /propre double authentification/);
  } finally { await host.close(); }
});

test('double authentification : non obligatoire pour un gestionnaire ; sans 2e étape, pas de session', async () => {
  const db = base({ role: 'GESTIONNAIRE' });
  const { host, port } = await hote(db);
  try {
    const nav = navigateur(port);
    await nav.req('GET', `/?k=${host.token}`);
    const r = await nav.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.equal(r.data.must2fa, false);
    assert.equal(r.data.role, 'GESTIONNAIRE');
    assert.match((await nav.call('auth:verify2fa', { code: '123456' })).error, /Délai dépassé/);   // pas d'étape en attente
  } finally { await host.close(); }
});

test('mode développement (--dev) : code fixe 000000 accepté, activation non imposée ; refusé sans --dev et en mode réseau', async () => {
  // administrateur sans double authentification activée
  let db = base();
  let { host, port } = await hote(db, { codeDev: '000000' });
  try {
    const nav = navigateur(port);
    await nav.req('GET', `/?k=${host.token}`);
    let r = await nav.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.deepEqual(r.data, { deuxFacteurs: true, login: 'pdiabel' });
    assert.match((await nav.call('auth:verify2fa', { code: '123456' })).error, /Code incorrect/);
    r = await nav.call('auth:verify2fa', { code: '000 000' });
    assert.equal(r.data.login, 'pdiabel');
    assert.equal(r.data.must2fa, false);
    assert.ok(Array.isArray((await nav.call('emp:list')).data) || !(await nav.call('emp:list')).error?.match(/Double authentification/));
    // une seconde connexion avec le même code passe aussi (pas de refus de rejeu pour le code fixe)
    await nav.call('auth:logout');
    await nav.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.equal((await nav.call('auth:verify2fa', { code: '000000' })).data.login, 'pdiabel');
  } finally { await host.close(); }
  // administrateur avec double authentification activée : le code fixe passe aussi
  db = base({ totpActif: true, secret: totp.genererSecret() });
  ({ host, port } = await hote(db, { codeDev: '000000' }));
  try {
    const nav = navigateur(port);
    await nav.req('GET', `/?k=${host.token}`);
    await nav.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.equal((await nav.call('auth:verify2fa', { code: '000000' })).data.login, 'pdiabel');
  } finally { await host.close(); }
  // sans --dev : 000000 refusé
  db = base({ totpActif: true, secret: totp.genererSecret() });
  ({ host, port } = await hote(db));
  try {
    const nav = navigateur(port);
    await nav.req('GET', `/?k=${host.token}`);
    await nav.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.match((await nav.call('auth:verify2fa', { code: '000000' })).error, /Code incorrect/);
  } finally { await host.close(); }
});

test('mode réseau HTTPS : certificat auto-signé, une session par navigateur, cookie Secure, HSTS, hôte et origine contrôlés', async (t) => {
  const r = require('child_process').spawnSync('openssl', ['version']);
  if (r.status !== 0) { t.skip('openssl absent'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-https-'));
  const pfx = path.join(dir, 'c.pfx'); const cer = path.join(dir, 'c.cer');
  cert.creerAutoSigne(pfx, cer, 'secret-de-test', ['paie.exemple.sn']);
  const ca = fs.readFileSync(cer);
  const db = base({ role: 'GESTIONNAIRE' });
  const { host, port } = await hote(db, { reseau: { port: 0, adresse: '127.0.0.1', pfx: fs.readFileSync(pfx), passphrase: 'secret-de-test', noms: ['paie.exemple.sn'] }, codeDev: '000000' });
  try {
    const a = navigateur(port, { secure: true, ca, host: 'localhost' });
    const b = navigateur(port, { secure: true, ca, host: 'paie.exemple.sn' });
    const p = await a.req('GET', '/');
    assert.equal(p.status, 302);                                            // pas de jeton de lancement en réseau
    assert.match(String(p.headers['set-cookie']), /paies=[0-9a-f]{64}; HttpOnly; Secure; SameSite=Strict/);
    assert.equal(p.headers['strict-transport-security'], 'max-age=31536000');
    await b.req('GET', '/');
    assert.equal((await a.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' })).data.login, 'pdiabel');
    assert.equal((await a.call('auth:status')).data.user.login, 'pdiabel');
    assert.equal((await b.call('auth:status')).data.user, null);            // l'autre navigateur n'est pas connecté
    assert.equal(host.nombreSessions, 2);
    const c = navigateur(port, { secure: true, ca, host: 'pirate.exemple.com' });
    assert.equal((await c.req('GET', '/')).status, 403);                     // hôte inconnu (DNS rebinding)
    const o = await a.req('POST', '/api/call', { channel: 'auth:status', args: [] }, { Origin: 'https://pirate.exemple.com' });
    assert.equal(o.status, 403);                                             // autre site
    assert.equal((await a.req('POST', '/api/call', { channel: 'auth:status', args: [] }, { Origin: `https://localhost:${port}` })).status, 200);
    // configuration SQL : réservée à un administrateur (ou au serveur lui-même avant la première installation)
    const setup = JSON.parse((await b.req('POST', '/api/setup/test', { server: 'x' })).text);
    assert.match(setup.error, /non autorisé/);
    assert.equal(JSON.parse((await b.req('POST', '/api/setup/state', {})).text).config, null);
    // l'option --dev est sans effet en réseau : un administrateur doit activer sa vraie double authentification
    db.u.Role = 'ADMIN';
    const adm = await b.call('auth:login', { login: 'pdiabel', password: 'MotDePasse1' });
    assert.equal(adm.data.must2fa, true);
    db.u.Role = 'GESTIONNAIRE';
  } finally { await host.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
