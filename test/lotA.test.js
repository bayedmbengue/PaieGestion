// Lot A : contrôles avant clôture, journal technique, sauvegarde automatique (planification, copie chiffrée, purge)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const controles = require('../src/main/controles');
const journal = require('../src/main/journal');
const auto = require('../src/main/sauvegardeAuto');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `pg-${n}-`));

test('contrôles : net négatif bloquant, net nul et salaire sous le SMIG en alerte ; la clôture est refusée', async () => {
  const db = { async query(sql) {
    if (/FROM paie\.BulletinPaie b JOIN paie\.Employe e/.test(sql)) return [
      { EmployeId: 1, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa', SalaireBase: 300000, Brut: 300000, Net: 250000 },
      { EmployeId: 2, Matricule: 'M2', Nom: 'FALL', Prenom: 'Ali', SalaireBase: 120000, Brut: 120000, Net: -15000 },
      { EmployeId: 3, Matricule: 'M3', Nom: 'SARR', Prenom: 'Bintou', SalaireBase: 60000, Brut: 60000, Net: 0 },
    ];
    if (/Code = N'SMIG_MENSUEL'/.test(sql)) return [{ Valeur: 64223 }];
    throw new Error('Requête inattendue : ' + sql.slice(0, 60));
  } };
  const c = await controles.controlesPeriode(db, 5);
  assert.equal(c.smig, 64223);
  assert.equal(c.bloquants, 1);
  assert.equal(c.alertes, 2);
  assert.deepEqual(c.liste.map((x) => [x.matricule, x.code]), [['M2', 'NET_NEGATIF'], ['M3', 'NET_NUL'], ['M3', 'SOUS_SMIG']]);
  assert.match(c.liste[0].message, /-15 000/);
  await assert.rejects(controles.assertClotureAutorisee(db, 5), /Clôture impossible : 1 bulletin\(s\) à net négatif \(FALL Ali\)/);
});

test('contrôles : sans paramètre SMIG, pas d\'alerte SMIG ; aucun bloquant = clôture autorisée', async () => {
  const db = { async query(sql) {
    if (/FROM paie\.BulletinPaie b/.test(sql)) return [{ EmployeId: 1, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa', SalaireBase: 50000, Brut: 50000, Net: 45000 }];
    return [];
  } };
  const c = await controles.assertClotureAutorisee(db, 5);
  assert.deepEqual([c.smig, c.bloquants, c.alertes], [null, 0, 0]);
});

test('journal technique : une ligne datée par événement, un fichier par jour, purge après 30 jours', () => {
  const d = tmp('journal');
  journal._dossier(d);
  fs.writeFileSync(path.join(d, 'paiegestion-2020-01-01.log'), 'vieux\n');
  fs.writeFileSync(path.join(d, 'autre.txt'), 'à garder\n');
  journal.ecrire('ERREUR', '[paie:calculer] Paramètre manquant\nligne 2', new Date(2026, 11, 12, 14, 3, 22));
  const f = path.join(d, 'paiegestion-2026-12-12.log');
  assert.equal(fs.readFileSync(f, 'utf8').trim(), '2026-12-12 14:03:22 ERREUR [paie:calculer] Paramètre manquant | ligne 2');
  assert.ok(!fs.existsSync(path.join(d, 'paiegestion-2020-01-01.log')));
  assert.ok(fs.existsSync(path.join(d, 'autre.txt')));
});

test('planification : due après l\'heure si pas encore faite ; rattrapage le lendemain matin ; nouvel essai une heure après un échec', () => {
  const at = (j, h, m = 0) => new Date(2026, 11, j, h, m);
  const cfg = (etat) => ({ auto: true, heure: '13:00', etat });
  assert.equal(auto.estDue({ ...cfg(null), auto: false }, at(12, 14)), false);
  assert.equal(auto.estDue(cfg(null), at(12, 14)), true);
  assert.equal(auto.estDue(cfg({ ok: true, date: at(12, 13, 5).toISOString() }), at(12, 18)), false);   // faite aujourd'hui
  assert.equal(auto.estDue(cfg({ ok: true, date: at(11, 13, 5).toISOString() }), at(12, 12)), false);   // avant l'heure, faite hier
  assert.equal(auto.estDue(cfg({ ok: true, date: at(10, 13, 5).toISOString() }), at(12, 9)), true);     // rattrapage : rien depuis hier 13 h
  assert.equal(auto.estDue(cfg({ ok: false, date: at(12, 13).toISOString() }), at(12, 13, 30), at(12, 13).getTime()), false);
  assert.equal(auto.estDue(cfg({ ok: false, date: at(12, 13).toISOString() }), at(12, 14, 1), at(12, 13).getTime()), true);
  assert.equal(auto.validerHeure('9:05'), '09:05');
  assert.throws(() => auto.validerHeure('25:00'), /Heure invalide/);
});

test('purge : seuls les fichiers PaieGestion plus vieux que la conservation partent, 3 gardés au moins', () => {
  const d = tmp('purge');
  const mk = (nom, jours) => { const f = path.join(d, nom); fs.writeFileSync(f, 'x'); const t = (Date.now() - jours * 86400000) / 1000; fs.utimesSync(f, t, t); };
  mk('PaieGestion_a.bak', 100); mk('PaieGestion_b.pgbk', 90); mk('PaieGestion_c.bak', 80); mk('PaieGestion_d.bak', 70); mk('PaieGestion_e.bak', 1);
  mk('Autre_z.bak', 200); mk('PaieGestion_notes.txt', 200);
  const sup = auto.purger(d, 'PaieGestion', 30);
  assert.deepEqual(sup.sort(), ['PaieGestion_a.bak', 'PaieGestion_b.pgbk']);
  assert.deepEqual(fs.readdirSync(d).sort(), ['Autre_z.bak', 'PaieGestion_c.bak', 'PaieGestion_d.bak', 'PaieGestion_e.bak', 'PaieGestion_notes.txt']);
});

function fausseBase(dossierBak, params = {}) {
  const p = { SAUVEGARDE_DOSSIER: dossierBak, ...params };
  const audits = [];
  return { audits, p, cfg: { database: 'PaieGestion' }, async query(sql, a = {}) {
    if (/SELECT Valeur FROM paie\.ParametreApp WHERE Cle=@k/.test(sql)) return p[a.k] != null ? [{ Valeur: p[a.k] }] : [];
    if (/MERGE paie\.ParametreApp/.test(sql)) { p[a.k] = a.v; return []; }
    if (/BACKUP DATABASE @db TO DISK = @f/.test(sql)) { fs.writeFileSync(a.f, crypto.randomBytes(200000)); return []; }
    if (/INSERT INTO paie\.JournalAudit/.test(sql)) { audits.push(a); return []; }
    throw new Error('Requête inattendue : ' + sql.slice(0, 60));
  } };
}

test('exécution : sauvegarde, copie chiffrée lisible avec la clé privée, état enregistré', async () => {
  journal._dossier(tmp('j2'));
  const bak = tmp('bak'); const copie = tmp('copie');
  const db = fausseBase(bak);
  await auto.enregistrerConfig(db, { auto: true, heure: '13:00', conservation: 30, copie }, { id: 1 });
  const cle = await auto.creerCle(db, 'quatre mots bien choisis', { id: 1 });
  assert.match(cle.clePrivee, /BEGIN ENCRYPTED PRIVATE KEY/);
  const e = await auto.executer(db, null, 'automatique');
  assert.equal(e.ok, true, e.message);
  assert.equal(e.chiffree, true);
  assert.match(path.basename(e.copie), /^PaieGestion_.*\.pgbk$/);
  const lu = path.join(tmp('lu'), 'restaure.bak');
  await auto.dechiffrerFichier(e.copie, lu, cle.clePrivee, 'quatre mots bien choisis');
  assert.ok(fs.readFileSync(lu).equals(fs.readFileSync(e.fichier)));
  const cfg = await auto.lireConfig(db);
  assert.equal(cfg.etat.ok, true);
  assert.equal(cfg.chiffrement, true);
  assert.match(cfg.empreinteCle, /^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
  await assert.rejects(auto.creerCle(db, 'court', null), /12 caractères/);
});

test('exécution : échec enregistré sans lever d\'erreur ; dossier de copie inaccessible refusé', async () => {
  journal._dossier(tmp('j3'));
  const db = fausseBase(null);
  db.p.SAUVEGARDE_DOSSIER = undefined;
  db.query = ((q) => async (sql, a) => { if (/InstanceDefaultBackupPath/.test(sql)) return [{ d: null }]; return q(sql, a); })(db.query);
  const e = await auto.executer(db, null, 'automatique');
  assert.equal(e.ok, false);
  assert.match(e.message, /Aucun dossier de sauvegarde/);
  assert.equal(JSON.parse(db.p.SAUVEGARDE_AUTO_ETAT).ok, false);
  await assert.rejects(auto.enregistrerConfig(db, { auto: true, heure: '13:00', conservation: 3 }, null), /entre 7 et 3 650/);
});
