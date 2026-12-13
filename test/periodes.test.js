'use strict';
// Ouverture / clôture des périodes : une seule période de travail, les autres en lecture seule, réouverture motivée.
const test = require('node:test');
const assert = require('node:assert/strict');
const repo = require('../src/main/repo');

/** Base simulée : périodes = [{ Id, Annee, Mois, Cloturee }] */
function fakeDb(periodes, bulletins = 5) {
  const audits = [];
  return {
    periodes, audits,
    async query(sql, p = {}) {
      const ordre = () => periodes.filter((x) => !x.Cloturee).sort((a, b) => a.Annee * 12 + a.Mois - (b.Annee * 12 + b.Mois));
      if (/SELECT TOP 1 Id, Annee, Mois FROM paie\.PeriodePaie WHERE Cloturee = 0/.test(sql)) return ordre().slice(0, 1);
      if (/WHERE Annee=@a AND Mois=@m/.test(sql)) return periodes.filter((x) => x.Annee === p.a && x.Mois === p.m);
      if (/INSERT INTO paie\.PeriodePaie/.test(sql)) { periodes.push({ Id: periodes.length + 1, Annee: p.a, Mois: p.m, Cloturee: false }); return []; }
      if (/SELECT Cloturee FROM paie\.PeriodePaie WHERE Id=@id/.test(sql) || /SELECT Id, Annee, Mois, Cloturee FROM paie\.PeriodePaie WHERE Id=@id/.test(sql)) return periodes.filter((x) => x.Id === p.id);
      if (/COUNT\(\*\) AS n FROM paie\.BulletinPaie/.test(sql)) return [{ n: bulletins }];
      if (/UPDATE paie\.PeriodePaie SET Cloturee=1/.test(sql)) { periodes.find((x) => x.Id === p.id).Cloturee = true; return []; }
      if (/UPDATE paie\.PeriodePaie SET Cloturee=0/.test(sql)) { periodes.find((x) => x.Id === p.id).Cloturee = false; return []; }
      if (/FROM paie\.PeriodePaie WHERE Cloturee=1 AND/.test(sql)) return periodes.filter((x) => x.Cloturee && x.Annee * 12 + x.Mois > p.k);
      if (/INSERT INTO paie\.JournalAudit/.test(sql)) { audits.push(p); return []; }
      if (/MAX\(Annee \* 12 \+ Mois\) AS dernier/.test(sql)) return [{ dernier: periodes.length ? Math.max(...periodes.map((x) => x.Annee * 12 + x.Mois)) : null }];
      return [];
    },
  };
}
const P = (Id, Mois, Cloturee) => ({ Id, Annee: 2026, Mois, Cloturee });

test('ouvrir un nouveau mois est refusé tant qu\'une autre période est ouverte', async () => {
  const db = fakeDb([P(1, 11, false)]);
  await assert.rejects(() => repo.getOrCreatePeriode(db, 2026, 12), /Novembre 2026 est ouverte : clôturez-la avant d'ouvrir Décembre 2026/);
  assert.equal(db.periodes.length, 1);
});

test('ouvrir un nouveau mois est possible quand toutes les périodes sont clôturées ; une période existante se consulte toujours', async () => {
  const db = fakeDb([P(1, 10, true), P(2, 11, true)]);
  const nouvelle = await repo.getOrCreatePeriode(db, 2026, 12);
  assert.equal(nouvelle.Mois, 12);
  assert.equal((await repo.getOrCreatePeriode(db, 2026, 10)).Id, 1);   // existante : renvoyée sans contrôle
});

test('seule la période ouverte est modifiable : un mois clôturé ou une autre période sont en lecture seule', async () => {
  const db = fakeDb([P(1, 10, true), P(2, 11, false)]);
  await assert.doesNotReject(() => repo.deleteVariable(db, 9, 2, null));
  await assert.rejects(() => repo.deleteVariable(db, 9, 1, null), /clôturée : lecture seule/);
  const db2 = fakeDb([P(1, 11, false), P(2, 12, false)]);   // anciennes données : deux périodes ouvertes
  await assert.doesNotReject(() => repo.deleteVariable(db2, 9, 1, null));
  await assert.rejects(() => repo.deleteVariable(db2, 9, 2, null), /Seule la période Novembre 2026/);
});

test('clôture : seule la période de travail, avec des bulletins calculés', async () => {
  const db = fakeDb([P(1, 11, false), P(2, 12, false)]);
  await assert.rejects(() => repo.cloturerPeriode(db, 2, null), /Seule la période Novembre 2026/);
  await repo.cloturerPeriode(db, 1, null);
  assert.equal(db.periodes[0].Cloturee, true);
  assert.equal((await repo.periodeOuverte(db)).Id, 2);   // Décembre devient la période de travail
  await assert.rejects(() => repo.cloturerPeriode(fakeDb([P(1, 11, false)], 0), 1, null), /Aucun bulletin/);
});

test('réouverture : motif obligatoire, refusée si une période est ouverte, tracée, et signale les mois suivants', async () => {
  const db = fakeDb([P(1, 10, true), P(2, 11, true)]);
  await assert.rejects(() => repo.rouvrirPeriode(db, 1, '  ', null), /motif/);
  const r = await repo.rouvrirPeriode(db, 1, 'Correction d\'une prime d\'octobre', null);
  assert.equal(r.Cloturee, false);
  assert.deepEqual(r.suivantes, ['Novembre 2026']);
  assert.equal(db.audits.length, 1);
  assert.equal(db.audits[0].a, 'REOUVERTURE');
  assert.match(db.audits[0].d, /Correction d'une prime/);
  await assert.rejects(() => repo.rouvrirPeriode(db, 2, 'Autre correction', null), /Octobre 2026 est ouverte : clôturez-la avant de rouvrir Novembre 2026/);
  await assert.rejects(() => repo.rouvrirPeriode(db, 1, 'Encore', null), /déjà ouverte/);
});

test("les mois s'ouvrent dans l'ordre : ni mois sauté, ni mois antérieur à un mois existant", async () => {
  const db = fakeDb([P(1, 10, true), P(2, 12, true)]);
  await assert.rejects(() => repo.getOrCreatePeriode(db, 2026, 11), /Novembre 2026 ne peut pas être ouverte : Décembre 2026 existe déjà/);
  const db2 = fakeDb([P(1, 9, true)]);
  await assert.rejects(() => repo.getOrCreatePeriode(db2, 2026, 11), /Ouvrez d'abord Octobre 2026/);
  const db3 = fakeDb([P(1, 12, true)]);
  assert.equal((await repo.getOrCreatePeriode(db3, 2027, 1)).Mois, 1);   // janvier suit décembre
  const db4 = fakeDb([]);
  assert.equal((await repo.getOrCreatePeriode(db4, 2026, 6)).Mois, 6);   // première période : libre
});
