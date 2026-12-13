'use strict';
const journal = require('../main/journal');
/**
 * Hôte « navigateur » : sert l'interface et les canaux de l'application.
 *  - Mode poste (par défaut) : écoute uniquement sur 127.0.0.1 ; jeton aléatoire par lancement (cookie HttpOnly
 *    SameSite=Strict) ; un seul utilisateur connecté.
 *  - Mode réseau (option `reseau`) : HTTPS obligatoire (certificat PFX), écoute sur le réseau local, une session par
 *    navigateur (cookie Secure HttpOnly SameSite=Strict), HSTS ; la configuration SQL ne se change que sur le serveur
 *    lui-même ou par un administrateur.
 * Dans les deux modes : contrôle de l'hôte et de l'origine (anti « DNS rebinding » / requêtes d'autres sites),
 * fichiers limités au dossier renderer.
 */
const http = require('http');
const https = require('https');
const os = require('os');
const { AsyncLocalStorage } = require('async_hooks');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { friendlyError } = require('../main/dbcore');
const { registerApi, makeNeed } = require('../main/api');

const RENDERER = path.join(__dirname, '..', '..', 'renderer');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

function createWebHost({ config, Database, openDatabase, cleanCfg, version = '1.0.0', token = crypto.randomBytes(24).toString('hex'),
  // Arrêt automatique : la fenêtre signale sa fermeture (/api/bye) ; sinon, filet de sécurité après une longue
  // absence de signe de vie. Les navigateurs ralentissent fortement les minuteries d'une fenêtre en arrière-plan
  // (réduite, ordinateur verrouillé) : un délai court arrêtait le serveur en plein travail (« Failed to fetch »).
  onIdle = () => {}, idleMs = 3 * 60 * 60 * 1000, byeMs = 15000, firstPingMs = 120000, checkMs = 2000,
  // Mode réseau : { port, pfx (Buffer), passphrase, noms: [noms d'hôte supplémentaires] } ; null = mode poste
  reseau = null, planifier = true, sessionMs = 12 * 60 * 60 * 1000 }) {
  let db = null;
  let planificateur = null;
  // Sessions : mode poste = une seule ; mode réseau = une par navigateur (cookie « paies »)
  const als = new AsyncLocalStorage();
  const sessionPoste = { user: null };
  const sessions = new Map();
  const cur = () => als.getStore() || sessionPoste;
  const tousLesUtilisateurs = (fn) => { fn(sessionPoste); for (const x of sessions.values()) fn(x); };
  let setupState = { cfg: null, error: null };
  let port = 0;
  let server = null;
  let timer = null;
  const started = Date.now();
  let lastPing = 0;
  let byeAt = 0;   // fermeture de la fenêtre signalée : arrêt dans byeMs sauf si elle revient (rechargement)

  const handlers = new Map();
  const handle = (channel, perm, fn) => handlers.set(channel, { perm, fn });
  const need = makeNeed(() => cur().user, () => { cur().user = null; });
  registerApi(handle, {
    db: () => db, user: () => cur().user, setUser: (u) => { cur().user = u; }, session: () => cur(), need, version,
    // Fichiers : téléchargés par le navigateur
    saveFile: async (name, _filters, content) => ({
      saved: true,
      download: { name, mime: name.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'application/octet-stream', base64: Buffer.from(content).toString('base64') },
    }),
    // PDF : le navigateur imprime le HTML (« Enregistrer au format PDF »)
    deliverPdf: async (html, name) => ({ saved: false, printHtml: html, name }),
  });

  async function call(channel, args) {
    const h = handlers.get(channel);
    if (!h) return { ok: false, error: `Canal inconnu : ${channel}` };
    try {
      if (!db) throw new Error('Base de données non connectée.');
      if (h.perm) need(h.perm);
      return { ok: true, data: await h.fn(...(Array.isArray(args) ? args : [])) };
    } catch (err) {
      if (!/Droits insuffisants|Session expirée/.test(err.message)) { console.error(`[${channel}]`, err.message); journal.erreur(`[${channel}] ${err.message}`); }
      return { ok: false, error: friendlyError(err) };
    }
  }

  async function init() {
    const loaded = config.loadConfig();
    if (!loaded) { setupState = { cfg: null, error: null }; return; }
    try { db = await openDatabase(loaded.cfg); setupState = { cfg: loaded.cfg, error: null }; }
    catch (err) { setupState = { cfg: loaded.cfg, error: err.message }; }
    // sauvegarde automatique quotidienne (vérifiée toutes les 5 minutes ; pas pendant les tests automatiques)
    if (planifier && !planificateur && !process.env.NODE_TEST_CONTEXT) planificateur = require('../main/sauvegardeAuto').demarrer(() => db);
  }

  // Réseau : la connexion SQL ne se configure que sur le serveur lui-même (première installation) ou par un administrateur
  const estLocal = (req) => !req || /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(String(req.socket && req.socket.remoteAddress));
  const setupAllowed = (req) => {
    const u = cur().user;
    if (u && u.role === 'ADMIN') return true;
    if (u) return false;
    return !reseau || (estLocal(req) && !db);
  };

  async function setupCall(name, input, req) {
    if (name === 'state') {
      if (reseau && !setupAllowed(req)) return { config: null, error: setupState.error ? 'Base de données indisponible : prévenez l\'administrateur.' : null };
      return { config: config.publicView(setupState.cfg), error: setupState.error };
    }
    if (!setupAllowed(req)) return { ok: false, error: 'Appel non autorisé.' };
    if (name === 'test') return Database.test(cleanCfg(input || {}, setupState.cfg));
    if (name === 'save') {
      const cfg = cleanCfg(input || {}, setupState.cfg);
      let d;
      try { d = await openDatabase(cfg); } catch (err) { return { ok: false, error: err.message }; }
      if (db) await db.close();
      db = d; tousLesUtilisateurs((x) => { x.user = null; }); setupState = { cfg, error: null };
      const r = config.saveConfig(cfg);
      return { ok: true, encrypted: r.encrypted, persisted: r.persisted };
    }
    if (name === 'open') {
      const loaded = config.loadConfig();
      if (db) { await db.close(); db = null; }
      tousLesUtilisateurs((x) => { x.user = null; }); setupState = { cfg: (loaded && loaded.cfg) || setupState.cfg, error: null };
      return { ok: true };
    }
    return { ok: false, error: 'Appel inconnu.' };
  }

  // ───────────── HTTP ─────────────
  const safeEq = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  // Noms sous lesquels le serveur répond : la machine, ses adresses, et ceux déclarés dans la configuration réseau
  const nomsAutorises = () => {
    const n = new Set(['127.0.0.1', 'localhost', '[::1]']);
    if (reseau) {
      const h = os.hostname().toLowerCase(); n.add(h); n.add(`${h}.local`);
      for (const l of Object.values(os.networkInterfaces())) for (const a of l || []) if (a.family === 'IPv4' || a.family === 4) n.add(a.address);
      for (const x of reseau.noms || []) n.add(String(x).toLowerCase());
    }
    return n;
  };
  let noms = nomsAutorises();
  const hostOk = (req) => {
    const m = /^(.+):(\d+)$/.exec(String(req.headers.host || '').toLowerCase());
    return !!m && Number(m[2]) === port && noms.has(m[1]);
  };
  const cookie = (req, nom) => { const m = new RegExp(`(?:^|;\\s*)${nom}=([0-9a-f]+)`).exec(String(req.headers.cookie || '')); return m ? m[1] : null; };
  const authed = (req) => { const c = cookie(req, 'paie'); return !!c && safeEq(c, token); };
  const originOk = (req) => {
    const o = req.headers.origin;
    if (!o) return true;
    if (reseau) return o === `https://${String(req.headers.host || '').toLowerCase()}`;
    return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
  };
  const securite = () => (reseau ? { 'Strict-Transport-Security': 'max-age=31536000', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' } : {});
  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...securite(), ...extra });
    res.end(body);
  };
  /** Mode réseau : session du navigateur (créée au premier passage). */
  function sessionReseau(req, res) {
    const now = Date.now();
    for (const [k, x] of sessions) if (now - x.vu > sessionMs) sessions.delete(k);   // ménage
    let sid = cookie(req, 'paies');
    let x = sid && sessions.get(sid);
    if (!x) {
      sid = crypto.randomBytes(32).toString('hex');
      x = { user: null, vu: now };
      sessions.set(sid, x);
      res.setHeader('Set-Cookie', `paies=${sid}; HttpOnly; Secure; SameSite=Strict; Path=/`);
    }
    x.vu = now;
    return x;
  }
  const json = (res, obj) => send(res, 200, JSON.stringify(obj), 'application/json; charset=utf-8');
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    // Au-delà de 5 Mo : on ignore la suite sans couper la connexion, pour pouvoir répondre un message clair
    req.on('data', (c) => { n += c.length; if (n <= 5 * 1024 * 1024) chunks.push(c); });
    req.on('end', () => { if (n > 5 * 1024 * 1024) reject(new Error('Fichier trop volumineux (5 Mo au plus) : découpez-le en plusieurs fichiers.')); });
    req.on('end', () => { if (n > 5 * 1024 * 1024) return; try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('JSON invalide.')); } });
    req.on('error', reject);
  });
  const redirect = (res, to, extra = {}) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', ...securite(), ...extra }); res.end(); };

  async function api(req, res, pathname) {
    if (!originOk(req)) return send(res, 403, 'Origine non autorisée');
    if (pathname === '/api/bye') { if (!reseau) byeAt = Date.now(); return send(res, 204, ''); }
    lastPing = Date.now(); byeAt = 0;   // toute requête de la fenêtre est un signe de vie
    if (!/^application\/json/i.test(String(req.headers['content-type'] || '')) && pathname !== '/api/ping') return send(res, 415, 'JSON attendu');
    if (pathname === '/api/ping') return json(res, { ok: true });
    let body;
    try { body = await readBody(req); } catch (err) { return json(res, { ok: false, error: err.message }); }
    if (pathname === '/api/call') return json(res, await call(String(body.channel || ''), body.args));
    if (pathname.startsWith('/api/setup/')) return json(res, await setupCall(pathname.slice('/api/setup/'.length), body, req));
    if (pathname === '/api/openSetup') {
      if (!setupAllowed(req)) return json(res, { ok: false, error: 'Réservé aux administrateurs.' });
      return json(res, await setupCall('open', null, req));
    }
    return send(res, 404, 'Introuvable');
  }

  function serveStatic(res, pathname) {
    if (pathname === '/') return redirect(res, db ? '/index.html' : '/setup.html');
    if (pathname === '/index.html' && !db) return redirect(res, '/setup.html');
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, 'Requête invalide'); }
    if (rel.includes('\0') || rel.split(/[\\/]/).includes('..')) return send(res, 403, 'Accès refusé');
    const file = path.join(RENDERER, rel);
    if (!file.startsWith(RENDERER + path.sep)) return send(res, 403, 'Accès refusé');
    const type = MIME[path.extname(file).toLowerCase()];
    if (!type) return send(res, 404, 'Introuvable');
    fs.readFile(file, (err, data) => (err ? send(res, 404, 'Introuvable') : send(res, 200, data, type)));
  }

  async function onRequest(req, res) {
    try {
      const url = new URL(req.url, 'http://local');
      if (!hostOk(req)) return send(res, 403, 'Hôte non autorisé');
      let session = sessionPoste;
      if (reseau) {
        // réseau : pas de jeton de lancement ; chaque navigateur a sa session, la connexion à l'application fait le reste
        session = sessionReseau(req, res);
      } else {
        const k = url.searchParams.get('k');
        if (k !== null) {   // amorçage : le lanceur ouvre /?k=JETON, qui pose le cookie puis redirige
          if (!safeEq(k, token)) return send(res, 403, 'Jeton invalide');
          return redirect(res, '/', { 'Set-Cookie': `paie=${token}; HttpOnly; SameSite=Strict; Path=/` });
        }
        if (!authed(req)) return send(res, 403, "Accès refusé : ouvrez PaieGestion avec son raccourci.");
      }
      return await als.run(session, async () => {
        if (req.method === 'POST') return api(req, res, url.pathname);
        if (req.method === 'GET') return serveStatic(res, url.pathname);
        return send(res, 405, 'Méthode non autorisée');
      });
    } catch (err) {
      console.error('[http]', err.message);
      if (!res.headersSent) send(res, 500, 'Erreur interne');
    }
  }

  function listen() {
    return new Promise((resolve, reject) => {
      if (reseau) {
        server = https.createServer({ pfx: reseau.pfx, passphrase: reseau.passphrase, minVersion: 'TLSv1.2' }, onRequest);
        server.on('error', reject);
        server.listen(reseau.port != null ? Number(reseau.port) : 8443, reseau.adresse || '0.0.0.0', () => {
          port = server.address().port; noms = nomsAutorises();
          resolve(port);   // serveur permanent : pas d'arrêt automatique
        });
        return;
      }
      server = http.createServer(onRequest);
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        // Arrêt automatique quand la fenêtre est fermée (plus de signal de vie)
        timer = setInterval(() => {
          const now = Date.now();
          if ((byeAt && now - byeAt > byeMs) || (lastPing && now - lastPing > idleMs) || (!lastPing && now - started > firstPingMs)) onIdle();
        }, checkMs);
        if (timer.unref) timer.unref();
        resolve(port);
      });
    });
  }

  async function close() {
    if (timer) clearInterval(timer);
    if (planificateur) { planificateur.arreter(); planificateur = null; }
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.close();
    db = null;
  }

  return { init, listen, close, token, get port() { return port; }, setUserForTests: (u) => { sessionPoste.user = u; }, handlers, get nombreSessions() { return sessions.size; } };
}

module.exports = { createWebHost };
