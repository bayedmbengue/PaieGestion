'use strict';
// Sauvegarde de la base, rappel, script de restauration, diagnostic et fiche des paramètres à valider.
const test = require('node:test');
const assert = require('node:assert/strict');
const sv = require('../src/main/sauvegarde');
const diagnostic = require('../src/main/diagnostic');

test('dossier de sauvegarde : chemins complets acceptés, le reste refusé', () => {
  assert.equal(sv.validerDossier('D:\\Sauvegardes\\Paie\\'), 'D:\\Sauvegardes\\Paie');
  assert.equal(sv.validerDossier('\\\\NAS\\partage\\paie'), '\\\\NAS\\partage\\paie');
  assert.equal(sv.validerDossier('/var/opt/mssql/backup'), '/var/opt/mssql/backup');
  assert.throws(() => sv.validerDossier(''), /Indiquez/);
  assert.throws(() => sv.validerDossier('Sauvegardes'), /chemin complet/);
  assert.throws(() => sv.validerDossier("D:\\x'; DROP DATABASE PaieGestion;--"), /non autorisé/);
});

test('nom du fichier horodaté, séparateur du serveur', () => {
  const d = new Date(2026, 11, 5, 9, 7, 3);
  assert.equal(sv.cheminFichier('D:\\Bak', 'PaieGestion', d), 'D:\\Bak\\PaieGestion_2026-12-05_090703.bak');
  assert.equal(sv.cheminFichier('/bak', 'Paie Gestion', d), '/bak/Paie_Gestion_2026-12-05_090703.bak');
});

test('erreurs SQL Server traduites en consignes', () => {
  assert.match(sv.messageErreur({ number: 262, message: 'BACKUP DATABASE permission denied' }, 'D:\\Bak', 'PaieGestion'), /ALTER ROLE db_backupoperator ADD MEMBER/);
  assert.match(sv.messageErreur({ message: 'Operating system error 5(Access is denied.)' }, 'D:\\Bak'), /n'a pas le droit d'écrire dans « D:\\Bak »/);
  assert.match(sv.messageErreur({ message: 'Operating system error 3(The system cannot find the path specified.)' }, 'E:\\X'), /n'existe pas/);
});

/** Base simulée pour la sauvegarde. */
function fakeDb({ dossier = 'D:\\Bak', echec = null } = {}) {
  const params = new Map(dossier ? [['SAUVEGARDE_DOSSIER', dossier]] : []);
  const calls = [];
  return {
    cfg: { database: 'PaieGestion', user: 'paie_app' }, params, calls,
    async query(sql, p = {}) {
      calls.push({ sql, p });
      if (/SELECT Valeur FROM paie\.ParametreApp/.test(sql)) return params.has(p.k) ? [{ Valeur: params.get(p.k) }] : [];
      if (/MERGE paie\.ParametreApp/.test(sql)) { params.set(p.k, p.v); return []; }
      if (/InstanceDefaultBackupPath/.test(sql)) return [{ d: null }];
      if (/BACKUP DATABASE/.test(sql)) { if (echec) throw echec; return []; }
      if (/INSERT INTO paie\.JournalAudit/.test(sql)) return [];
      throw new Error('Requête inattendue : ' + sql.slice(0, 60));
    },
  };
}

test('sauvegarde : chemin passé en paramètre, vérification, date mémorisée, audit', async () => {
  const db = fakeDb();
  const r = await sv.sauvegarder(db, { id: 1 }, 'clôture');
  assert.match(r.fichier, /^D:\\Bak\\PaieGestion_\d{4}-\d{2}-\d{2}_\d{6}\.bak$/);
  const b = db.calls.find((c) => /BACKUP DATABASE/.test(c.sql));
  assert.ok(/WITH COPY_ONLY, INIT, CHECKSUM/.test(b.sql) && /RESTORE VERIFYONLY/.test(b.sql));
  assert.equal(b.p.f, r.fichier);
  assert.ok(!b.sql.includes('D:\\Bak'), 'le chemin ne doit pas être concaténé dans la requête');
  assert.equal(JSON.parse(db.params.get('SAUVEGARDE_DERNIERE')).motif, 'clôture');
  assert.ok(db.calls.some((c) => c.p.a === 'SAUVEGARDE'));
});

test('sauvegarde impossible : message clair et échec journalisé', async () => {
  const db = fakeDb({ echec: Object.assign(new Error('BACKUP DATABASE permission denied in database'), { number: 262 }) });
  await assert.rejects(() => sv.sauvegarder(db, { id: 1 }), /n'a pas le droit de sauvegarder/);
  assert.ok(db.calls.some((c) => c.p.a === 'ECHEC_SAUVEGARDE'));
  await assert.rejects(() => sv.sauvegarder(fakeDb({ dossier: null }), { id: 1 }), /Aucun dossier de sauvegarde/);
});

test('rappel : à faire sans sauvegarde ou après 7 jours', async () => {
  const db = fakeDb();
  assert.equal((await sv.rappel(db)).aFaire, true);
  db.params.set('SAUVEGARDE_DERNIERE', JSON.stringify({ date: '2026-12-01T10:00:00.000Z', fichier: 'x.bak', motif: 'manuelle' }));
  assert.deepEqual(await sv.rappel(db, new Date('2026-12-05T10:00:00Z')).then((r) => [r.jours, r.aFaire]), [4, false]);
  assert.deepEqual(await sv.rappel(db, new Date('2026-12-09T10:00:00Z')).then((r) => [r.jours, r.aFaire]), [8, true]);
});

test('script de restauration : nom de base et chemin échappés', () => {
  const s = sv.scriptRestauration({ cfg: { database: 'Paie]Gestion' } }, "D:\\Bak\\L'an_2026.bak");
  assert.ok(s.includes('ALTER DATABASE [Paie]]Gestion] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;'));
  assert.ok(s.includes("FROM DISK = N'D:\\Bak\\L''an_2026.bak' WITH REPLACE"));
  assert.throws(() => sv.scriptRestauration({ cfg: {} }, 'fichier.txt'), /\.bak/);
});

test('diagnostic : chaque contrôle donne un état ; une erreur SQL n\'arrête pas les autres', async () => {
  const db = {
    cfg: { database: 'PaieGestion', user: 'paie_app' },
    async query(sql) {
      if (/ProductVersion/.test(sql)) return [{ v: '16.0.1000.6', e: 'Express Edition', b: 'PaieGestion', c: 'paie_app' }];
      if (/db_datareader/.test(sql)) return [{ rd: 1, wr: 1, ow: 0 }];
      if (/db_backupoperator/.test(sql)) return [{ bo: 0, ow: 0, sa: 0 }];
      if (/COL_LENGTH\(N'paie\.Contrat', N'Motif'\)/.test(sql)) return [{ a: 1, b: 1, c: 1, d: 2 }];
      if (/OBJECT_ID\(N'paie\.ArchiveBulletin'/.test(sql)) return [{ a: 1, b: 1, c: 1 }];
      if (/OBJECT_ID\(N'paie\.RegleConvention'/.test(sql)) return [{ a: 1, b: 1, c: 1, d: 1 }];
      if (/COUNT\(\*\) AS n FROM paie\.Convention WHERE Code IN/.test(sql)) return [{ n: 2 }];
      if (/COL_LENGTH\(N'paie\.Entreprise', N'PrimeAncienneteBase'\)/.test(sql)) return [{ c: 40 }];
      if (/COL_LENGTH\(N'paie\.Entreprise', N'TreiziemeActif'\)/.test(sql)) return [{ c: 1, n: 1 }];
      if (/OBJECT_ID\(N'paie\.ExclusionPaie'/.test(sql)) return [{ t: 1 }];
      if (/OBJECT_ID\(N'paie\.RemboursementPret'/.test(sql)) return [{ t: 1, c: 1 }];
      if (/COL_LENGTH\(N'paie\.Rubrique', N'TauxDefaut'\)/.test(sql)) return [{ c: 9 }];
      if (/COL_LENGTH\(N'paie\.Employe', N'NombreEpouses'\)/.test(sql)) return [{ c: 1, v: 1, e: 1 }];
      if (/Code = N'SMIG_MENSUEL'/.test(sql)) return [{ n: 1 }];
      if (/COL_LENGTH\(N'paie\.JournalAudit', N'Apres'\)/.test(sql)) return [{ r: 1, v: 1, a: 1 }];
      if (/Code = N'FIN_CDD_PCT'\) AS p/.test(sql)) return [{ r: 5, p: 1 }];
      if (/COL_LENGTH\(N'paie\.Employe', N'FinEssai'\)/.test(sql)) return [{ f: 1, a: 1, c: 1 }];
      if (/Code IN \(N'SMIG_MENSUEL', N'PRORATA_JOURS'\)/.test(sql)) return [{ n: 2 }];
      if (/SELECT ConventionCode, PrimeAncienneteAuto FROM paie\.Entreprise/.test(sql)) return [{ ConventionCode: null, PrimeAncienneteAuto: false }];
      if (/ParametreLegal WHERE Verifie=0/.test(sql)) return [{ p: 3, i: 0, t: 6 }];
      if (/FROM paie\.ArchiveBulletin a JOIN/.test(sql)) return [];
      if (/NOT EXISTS \(SELECT 1 FROM paie\.ArchiveBulletin/.test(sql)) return [{ Annee: 2026, Mois: 10 }];
      if (/ParametreApp/.test(sql)) return [];
      if (/ABS\(Net/.test(sql)) throw new Error('Invalid column name TRIMF');
      if (/NOT EXISTS \(SELECT 1 FROM paie\.Contrat/.test(sql)) return [];
      if (/NumeroIPRES/.test(sql)) return [{ n: 2 }];
      if (/r\.Code = N'ADMIN'/.test(sql)) return [{ n: 1 }];
      throw new Error('Requête inattendue : ' + sql.slice(0, 60));
    },
  };
  const r = await diagnostic.executer(db);
  const etat = (l) => r.checks.find((c) => c.libelle === l).etat;
  assert.equal(etat('Serveur SQL'), 'ok');
  assert.equal(etat('Mise à jour du schéma'), 'ok');
  assert.equal(etat('Sauvegarde de la base'), 'alerte');
  assert.equal(etat('Valeurs à faire valider'), 'alerte');
  assert.equal(etat('Périodes clôturées sans archive'), 'alerte');
  assert.equal(etat('Net des bulletins'), 'erreur');
  assert.equal(etat('Administrateurs actifs'), 'alerte');
  assert.equal(etat('Convention de l\'entreprise'), 'alerte');
  assert.equal(etat('Prime d\'ancienneté'), 'ok');
  assert.equal(r.checks.length, 14);
  assert.equal(r.resume.ok + r.resume.alerte + r.resume.erreur, 14);
});

test('fiche des paramètres à faire valider : une ligne par valeur, colonnes de visa', async () => {
  const db = { async query(sql) {
    if (/FROM paie\.ParametreLegal/.test(sql)) return [{ Code: 'TRIMF_REGLE', Libelle: 'Règle TRIMF', Valeur: 1, DateDebut: '2026-01-01', Source: 'À confirmer' }];
    if (/FROM paie\.BaremeIR/.test(sql)) return [];
    if (/FROM paie\.RegleConvention/.test(sql)) return [{ Type: 'ANCIENNETE', Valeur: '{"base":"GRILLE","mode":"CUMUL","debutAnnees":2,"tauxDebut":2,"paliers":[{"deAnnee":3,"points":1},{"deAnnee":8,"points":2}],"plafondAnnees":null}', DateDebut: '2023-01-01', Source: 'Avenant SFD 2023' }];
    return [{ SalaireMin: 0, SalaireMax: 599999, Montant: 900, DateDebut: '2026-01-01' }];
  } };
  const html = await diagnostic.ficheValidation(db, { Nom: 'SOCIÉTÉ TEST' });
  assert.ok(html.includes('Paramètres légaux à faire valider') && html.includes('TRIMF_REGLE') && html.includes('Barème TRIMF'));
  assert.ok(html.includes('Valeur confirmée') && html.includes('Visa / remarque'));
  assert.ok(html.includes('599 999'));
  assert.ok(html.includes('Prime d') && html.includes('+2 pt/an dès la 8e année'));
});
