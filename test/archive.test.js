'use strict';
// Bulletins figés à la clôture : empreinte, versions, ordre clôture/archivage, refus d'une archive modifiée.
const test = require('node:test');
const assert = require('node:assert/strict');
const archive = require('../src/main/archive');

const BULLETINS = [
  { Id: 11, EmployeId: 1, Matricule: 'M1', Nom: 'DIOP', Prenom: 'Awa', Net: 410000, Brut: 520000, TotalCotisSalariales: 0, ImpotRevenu: 0, TRIMF: 0, AutresRetenues: 0, TotalCotisPatronales: 0, CoutEmployeur: 0, NombreParts: 1, ModePaiement: 'VIREMENT', lignes: [] },
  { Id: 12, EmployeId: 2, Matricule: 'M2', Nom: 'FALL', Prenom: 'Moussa', Net: 300000, Brut: 350000, TotalCotisSalariales: 0, ImpotRevenu: 0, TRIMF: 0, AutresRetenues: 0, TotalCotisPatronales: 0, CoutEmployeur: 0, NombreParts: 1, ModePaiement: 'VIREMENT', lignes: [] },
];

/** Base simulée : une période ouverte avec deux bulletins, archives en mémoire. */
function fakeDb({ cloturee = false, nbBulletins = 2, versionExistante = 0 } = {}) {
  const archives = [];
  const log = [];
  const run = async (sql, p = {}) => {
    log.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
    if (/MAX\(Version\)/.test(sql)) return [{ v: versionExistante + 1 }];
    if (/INSERT INTO paie\.ArchiveBulletin/.test(sql)) { archives.push({ ...p }); return []; }
    if (/SELECT Id, Annee, Mois, Cloturee FROM paie\.PeriodePaie WHERE Id=@id/.test(sql)) return [{ Id: 5, Annee: 2026, Mois: 11, Cloturee: cloturee }];
    if (/SELECT COUNT\(\*\) AS n FROM paie\.BulletinPaie/.test(sql)) return [{ n: nbBulletins }];
    if (/SELECT Cloturee FROM paie\.PeriodePaie/.test(sql)) return [{ Cloturee: cloturee }];
    if (/SELECT TOP 1 Id, Annee, Mois FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return cloturee ? [] : [{ Id: 5, Annee: 2026, Mois: 11 }];
    if (/FROM paie\.Entreprise/.test(sql)) return [{ Nom: 'SOCIÉTÉ TEST' }];
    if (/FROM paie\.BulletinPaie b JOIN paie\.Employe e/.test(sql)) return BULLETINS.slice(0, nbBulletins).map((b) => ({ ...b }));
    if (/FROM paie\.LigneBulletin/.test(sql)) return [];
    if (/UPDATE paie\.PeriodePaie SET Cloturee=1/.test(sql)) { cloturee = true; return []; }
    if (/INSERT INTO paie\.JournalAudit/.test(sql)) return [];
    if (/MIN\(DateArchivage\)/.test(sql)) return archives.length ? [{ Version: archives.at(-1).v, DateArchivage: '2026-12-05T10:00:00.000Z', n: archives.length }] : [];
    if (/SELECT EmployeId FROM paie\.BulletinPaie WHERE Id=@b/.test(sql)) return BULLETINS.filter((b) => b.Id === p.b).map((b) => ({ EmployeId: b.EmployeId }));
    if (/FROM paie\.ArchiveBulletin\s+WHERE PeriodeId=@p AND Version=@v/.test(sql)) {
      return archives.filter((a) => a.v === p.v && (p.e == null || a.e === p.e)).map((a) => ({ EmployeId: a.e, Matricule: a.m, NomComplet: a.n, Html: a.h, Empreinte: a.x }));
    }
    // cumuls annuels (getBulletins) : le bulletin du mois seul
    if (/SUM\(b\.Brut\) AS Brut/.test(sql)) return [{ EmployeId: 1, n: 1, Brut: 300000, BaseImposable: 300000, Cot: 20000, IR: 15000, TRIMF: 1000, Net: 264000 }];
    if (/FROM paie\.CumulAnterieur/.test(sql)) return [];
    // soldes de congés (getBulletins) : aucun
    if (/paie\.Conge|SoldeConges|DateEmbauche|FROM paie\.Employe/.test(sql)) return [];
    if (/CONGE_JOURS_PAR_MOIS/.test(sql)) return [{ Valeur: 2 }];
    throw new Error('Requête inattendue : ' + sql.slice(0, 90));
  };
  return { archives, log, query: run, tx: async (fn) => fn(run), get cloturee() { return cloturee; } };
}

test('empreinte SHA-256 stable et sensible au moindre changement', () => {
  const a = archive.empreinte('<p>Net : 410 000</p>');
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, archive.empreinte('<p>Net : 410 000</p>'));
  assert.notEqual(a, archive.empreinte('<p>Net : 410 001</p>'));
});

test('assembler : un document, styles du premier, pages à la suite', () => {
  const d = (x) => `<!DOCTYPE html><html><head><style>.p{}</style></head><body><section>${x}</section></body></html>`;
  const out = archive.assembler([d('A'), d('B')]);
  assert.equal((out.match(/<body>/g) || []).length, 1);
  assert.ok(out.includes('<section>A</section><section>B</section></body></html>'));
  assert.equal(archive.assembler([d('A')]), d('A'));
});

test('clôture : archive chaque bulletin (version 1) PUIS clôture la période', async () => {
  const db = fakeDb();
  const r = await archive.cloturerEtArchiver(db, 5, { id: 1 });
  assert.deepEqual(r, { version: 1, count: 2 });
  assert.equal(db.archives.length, 2);
  assert.ok(db.cloturee);
  for (const a of db.archives) {
    assert.equal(a.x, archive.empreinte(a.h));
    assert.ok(a.h.includes('BULLETIN DE PAIE') && a.h.includes('SOCIÉTÉ TEST'));
  }
  assert.ok(db.log.findIndex((l) => l.startsWith('INSERT INTO paie.ArchiveBulletin')) < db.log.findIndex((l) => l.startsWith('UPDATE paie.PeriodePaie')));
});

test('clôture refusée sans bulletin : rien n\'est archivé', async () => {
  const db = fakeDb({ nbBulletins: 0 });
  await assert.rejects(() => archive.cloturerEtArchiver(db, 5, { id: 1 }), /Aucun bulletin à clôturer/);
  assert.equal(db.archives.length, 0);
});

test('nouvelle clôture après réouverture = nouvelle version', async () => {
  const db = fakeDb({ versionExistante: 2 });
  const r = await archive.archiverPeriode(db, 5, { id: 1 });
  assert.equal(r.version, 3);
  assert.ok(db.archives.every((a) => a.v === 3));
});

test('PDF d\'une période clôturée : servi depuis l\'archive ; un bulletin seul ou tous', async () => {
  const db = fakeDb();
  await archive.cloturerEtArchiver(db, 5, { id: 1 });
  const tous = await archive.documentArchive(db, 5, null);
  assert.equal(tous.count, 2);
  assert.ok(tous.html.includes('DIOP') && tous.html.includes('FALL'));
  const un = await archive.documentArchive(db, 5, 12);
  assert.equal(un.count, 1);
  assert.ok(un.html.includes('FALL') && !un.html.includes('DIOP'));
});

test('archive modifiée dans la base : le bulletin est refusé', async () => {
  const db = fakeDb();
  await archive.cloturerEtArchiver(db, 5, { id: 1 });
  db.archives[0].h = db.archives[0].h.replace('410', '910');
  await assert.rejects(() => archive.documentArchive(db, 5, null), /Archive modifiée : le bulletin de DIOP Awa \(M1\)/);
});

test('pas d\'archive (période clôturée avant cette version) : null, le PDF est recalculé', async () => {
  assert.equal(await archive.documentArchive(fakeDb(), 5, null), null);
});

test('contrôle global des archives', async () => {
  const rows = [
    { Annee: 2026, Mois: 10, Version: 1, Matricule: 'M1', NomComplet: 'A', Html: 'x', Empreinte: archive.empreinte('x') },
    { Annee: 2026, Mois: 11, Version: 1, Matricule: 'M2', NomComplet: 'B', Html: 'y', Empreinte: archive.empreinte('z') },
  ];
  const r = await archive.controlerArchives({ query: async () => rows });
  assert.equal(r.total, 2);
  assert.deepEqual(r.alteres.map((a) => a.Matricule), ['M2']);
});
