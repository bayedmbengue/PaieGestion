'use strict';
// Sécurité des connexions : règles de mot de passe, blocage durable, mot de passe imposé, inactivité, changement de mot de passe.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { validatePassword, hashPassword } = require('../src/main/auth');
const { makeNeed, registerApi } = require('../src/main/api');
const repo = require('../src/main/repo');

test('règles de mot de passe : longueur, lettre + chiffre, sans identifiant', () => {
  assert.throws(() => validatePassword('court1', 'awa'), /au moins 8 caractères/);
  assert.throws(() => validatePassword('motdepasse', 'awa'), /une lettre et un chiffre/);
  assert.throws(() => validatePassword('12345678', 'awa'), /une lettre et un chiffre/);
  assert.throws(() => validatePassword('Pdiop2026x', 'pdiop'), /identifiant/);
  assert.doesNotThrow(() => validatePassword('Teranga2026', 'pdiop'));
  assert.doesNotThrow(() => validatePassword('éléphant7', 'ab'));         // identifiant trop court pour être recherché
});

test('makeNeed : mot de passe imposé = tout est bloqué sauf le changement', () => {
  const u = { role: 'ADMIN', mustChange: true };
  const need = makeNeed(() => u);
  assert.throws(() => need('read'), /Changement de mot de passe obligatoire/);
  u.mustChange = false;
  assert.doesNotThrow(() => need('admin'));
});

test('makeNeed : session fermée après 30 minutes sans action', () => {
  let t = 1000;
  let u = { role: 'GESTIONNAIRE', vu: t };
  const need = makeNeed(() => u, () => { u = null; }, { now: () => t });
  t += 29 * 60 * 1000; need('paie');                       // activité : le compteur repart
  t += 29 * 60 * 1000; need('paie');
  t += 31 * 60 * 1000;
  assert.throws(() => need('read'), /Session expirée après 30 minutes/);
  assert.equal(u, null);
  assert.throws(() => need('read'), /Session expirée/);
});

/** Base simulée pour la connexion : un utilisateur, un journal d'audit en mémoire. */
function loginDb({ echecsRecents = 0, doitChanger = false } = {}) {
  const pw = hashPassword('Teranga2026');
  const audits = [];
  const db = {
    cfg: { database: 'PaieGestion' }, audits,
    async query(sql, p = {}) {
      if (/COUNT\(\*\) AS n FROM paie\.JournalAudit a/.test(sql)) { db.lastBlocage = p; return [{ n: echecsRecents }]; }
      if (/FROM paie\.Utilisateur u JOIN paie\.Role r ON r\.Id = u\.RoleId WHERE u\.Login = @l/.test(sql)) {
        return p.l === 'awa' ? [{ Id: 3, Login: 'awa', NomComplet: 'Awa Diop', MotDePasseHash: pw.hash, Sel: pw.salt, Actif: true, DoitChangerMdp: doitChanger, Role: 'GESTIONNAIRE' }] : [];
      }
      if (/INSERT INTO paie\.JournalAudit/.test(sql)) { audits.push(p); return []; }
      if (/UPDATE paie\.Utilisateur SET DernierLogin/.test(sql)) return [];
      throw new Error('Requête inattendue : ' + sql.slice(0, 70));
    },
  };
  return db;
}
function hote(db) {
  const h = new Map();
  let user = null;
  registerApi((c, perm, fn) => h.set(c, fn), { db: () => db, user: () => user, setUser: (u) => { user = u; }, version: 't' });
  return { h, user: () => user };
}

test('connexion bloquée après 5 échecs récents, même avec le bon mot de passe', async () => {
  const db = loginDb({ echecsRecents: 5 });
  const { h, user } = hote(db);
  await assert.rejects(() => h.get('auth:login')({ login: 'awa', password: 'Teranga2026' }), /Connexion bloquée après 5 essais incorrects/);
  assert.equal(user(), null);
  assert.equal(db.audits.at(-1).a, 'CONNEXION_BLOQUEE');
  assert.equal(db.lastBlocage.d, 'login=awa');
  assert.equal(db.lastBlocage.m, 15);
});

test('connexion réussie sous le seuil ; échec journalisé avec l\'identifiant', async () => {
  const db = loginDb({ echecsRecents: 4 });
  const { h, user } = hote(db);
  await assert.rejects(() => h.get('auth:login')({ login: 'awa', password: 'mauvais1' }), /incorrect/);
  assert.equal(db.audits.at(-1).a, 'ECHEC_CONNEXION');
  assert.equal(db.audits.at(-1).d, 'login=awa');
  const u = await h.get('auth:login')({ login: 'awa', password: 'Teranga2026' });
  assert.equal(u.mustChange, false);
  assert.equal(user().role, 'GESTIONNAIRE');
});

test('mot de passe provisoire : la session est ouverte avec mustChange', async () => {
  const { h } = hote(loginDb({ doitChanger: true }));
  const u = await h.get('auth:login')({ login: 'awa', password: 'Teranga2026' });
  assert.equal(u.mustChange, true);
});

test('repo.connexionBloquee : seuil atteint ou non', async () => {
  const db = (n) => ({ query: async () => [{ n }] });
  assert.equal(await repo.connexionBloquee(db(4), 'awa', { echecs: 5, minutes: 15 }), false);
  assert.equal(await repo.connexionBloquee(db(5), 'awa', { echecs: 5, minutes: 15 }), true);
});

/** Base simulée pour les comptes. */
function usersDb() {
  const pw = hashPassword('Ancien2026');
  const calls = [];
  return {
    calls,
    async query(sql, p = {}) {
      calls.push({ sql, p });
      if (/SELECT Id, Login, MotDePasseHash, Sel FROM paie\.Utilisateur/.test(sql)) return [{ Id: 3, Login: 'awa', MotDePasseHash: pw.hash, Sel: pw.salt }];
      if (/SELECT Login FROM paie\.Utilisateur/.test(sql)) return [{ Login: 'awa' }];
      return [];
    },
  };
}

test('changer son mot de passe : ancien exigé, règles appliquées, indicateur remis à 0', async () => {
  const db = usersDb();
  await assert.rejects(() => repo.changePassword(db, { id: 3 }, 'faux', 'Nouveau2026'), /actuel incorrect/);
  assert.ok(db.calls.some((c) => c.p.a === 'ECHEC_CHANGEMENT_MDP'));
  await assert.rejects(() => repo.changePassword(db, { id: 3 }, 'Ancien2026', 'Ancien2026'), /différent/);
  await assert.rejects(() => repo.changePassword(db, { id: 3 }, 'Ancien2026', 'faible'), /au moins 8/);
  await repo.changePassword(db, { id: 3 }, 'Ancien2026', 'Nouveau2026');
  const upd = db.calls.find((c) => /UPDATE paie\.Utilisateur SET MotDePasseHash=@h, Sel=@s, DoitChangerMdp=0/.test(c.sql));
  assert.ok(upd);
  assert.ok(db.calls.some((c) => c.p.a === 'CHANGEMENT_MDP'));
});

test('réinitialisation par un administrateur : mot de passe provisoire (DoitChangerMdp=1)', async () => {
  const db = usersDb();
  await assert.rejects(() => repo.resetPassword(db, 3, 'awa12345', { id: 1 }), /identifiant/);
  await repo.resetPassword(db, 3, 'Provisoire9', { id: 1 });
  assert.ok(db.calls.some((c) => /DoitChangerMdp=1/.test(c.sql)));
});

test('création : compte d\'un administrateur = provisoire ; premier administrateur = définitif', async () => {
  const db = usersDb();
  await repo.createUser(db, { Login: 'moussa', NomComplet: 'Moussa Fall', Password: 'Provisoire9', Role: 'LECTEUR' }, { id: 1 });
  await repo.createUser(db, { Login: 'admin', NomComplet: 'Admin', Password: 'Teranga2026' }, null, { firstAdmin: true });
  const ins = db.calls.filter((c) => /INSERT INTO paie\.Utilisateur/.test(c.sql));
  assert.deepEqual(ins.map((c) => c.p.c), [1, 0]);
});

test('journal d\'audit : filtres paramétrés, jokers LIKE neutralisés, pagination', async () => {
  const calls = [];
  const db = { query: async (sql, p) => { calls.push({ sql, p }); if (/COUNT/.test(sql)) return [{ n: 120 }]; if (/DISTINCT Action/.test(sql)) return [{ Action: 'CONNEXION' }]; return []; } };
  const r = await repo.listAudit(db, { texte: '50%_[x]', page: 3, parPage: 50, action: 'CLOTURE', du: '2026-12-01', au: 'pas une date' });
  assert.equal(r.total, 120);
  const p = calls[0].p;
  assert.equal(p.t, '%50[%][_][[]x]%');
  assert.equal(p.off, 100);
  assert.equal(p.du, '2026-12-01');
  assert.equal(p.au, null);
  assert.ok(!calls.some((c) => c.sql.includes('50%')), 'le texte ne doit jamais être concaténé dans la requête');
});

test('preload.js et l\'API exposent les nouveaux canaux', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const h = new Map();
  registerApi((c) => h.set(c, true), { db: () => ({}), user: () => null, setUser() {}, version: 't' });
  for (const ch of ['auth:changePassword', 'per:archive', 'users:unlock', 'audit:list', 'audit:csv', 'backup:state', 'backup:setFolder', 'backup:run', 'backup:restoreScript', 'backup:reminder', 'diag:run', 'params:aValider']) {
    assert.ok(preload.includes(`'${ch}'`), `canal absent de preload.js : ${ch}`);
    assert.ok(h.has(ch), `canal non déclaré dans l'API : ${ch}`);
  }
});
