'use strict';
/**
 * Test d'intégration sur un VRAI SQL Server (les tests unitaires utilisent de fausses bases qui ne vérifient pas le SQL).
 *
 *   PG_SQL_SERVER=localhost PG_SQL_USER=sa PG_SQL_PASSWORD='…' node scripts/test-sqlserver.js
 *
 * Crée une base jetable « PaieGestionTest », y exécute PaieGestion_schema.sql puis toutes les migrations (comme au
 * démarrage de l'application), et déroule un parcours complet : employés, affectations, calcul de deux mois, contrôles,
 * validation, clôture, états (journal, 1024, déclarations), écritures (regroupées, cumulées, analytiques), provision congés,
 * allocation de congé, solde de tout compte, ayants droit, audit avant/après. Toute erreur SQL fait échouer le test.
 * Utilisé par .github/workflows/tests.yml (service SQL Server 2022) ; utilisable aussi sur un serveur de test.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { Database } = require('../src/main/dbcore');
const { openDatabase } = require('../src/main/session');

const BASE = process.env.PG_SQL_DATABASE || 'PaieGestionTest';
const cfg = (database) => ({
  server: process.env.PG_SQL_SERVER || 'localhost', port: Number(process.env.PG_SQL_PORT || 1433), database,
  authType: 'sql', user: process.env.PG_SQL_USER || 'sa', password: process.env.PG_SQL_PASSWORD || '', encrypt: true, trustServerCertificate: true,
});

const etapes = [];
async function etape(nom, fn) {
  const t = Date.now();
  try { const r = await fn(); etapes.push([nom, 'OK', Date.now() - t]); console.log(`  OK  ${nom}`); return r; } catch (e) {
    etapes.push([nom, 'ÉCHEC', Date.now() - t]); console.error(`  ÉCHEC  ${nom}\n        ${e.message}`); throw e;
  }
}

(async () => {
  if (!/^[A-Za-z0-9_]+$/.test(BASE)) throw new Error('Nom de base invalide.');
  // garde-fou : la base est supprimée puis recréée ; son nom doit contenir « Test » (jamais la base de production)
  if (!/test/i.test(BASE)) throw new Error(`Refus : la base « ${BASE} » serait supprimée. Le nom de la base de test doit contenir « Test ».`);
  console.log(`Base de test : ${BASE}`);
  const master = new Database(cfg('master'));
  await master.connect();
  await master.batch(`IF DB_ID(N'${BASE}') IS NOT NULL BEGIN ALTER DATABASE [${BASE}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${BASE}]; END;
    CREATE DATABASE [${BASE}];`);
  await master.close();

  const brut = new Database(cfg(BASE));
  await brut.connect();
  await etape('schéma PaieGestion_schema.sql', async () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'PaieGestion_schema.sql'), 'utf8');
    // la base de test est déjà créée et sélectionnée : on retire « USE PaieGestion »
    const sansUse = sql.replace(/^\s*USE\s+\[?PaieGestion\]?\s*;?\s*$/gmi, '');
    for (const lot of sansUse.split(/^\s*GO\s*$/mi).map((x) => x.trim()).filter(Boolean)) await brut.batch(lot);
  });
  await brut.close();

  const db = await etape('migrations au démarrage (02 à 20)', () => openDatabase(cfg(BASE)));
  const repo = require('../src/main/repo');
  const validation = require('../src/main/validation');
  const controles = require('../src/main/controles');
  const ind = require('../src/main/indemnites');
  const ce = require('../src/main/comptaExport');
  const auditDiff = require('../src/main/auditDiff');
  const ayants = require('../src/main/ayantsDroit');
  const { runReport } = require('../src/main/rapportsRepo');
  try {
    const admin = await etape('premier administrateur', async () => {
      await repo.createUser(db, { Login: 'admin', NomComplet: 'Admin Test', Password: 'MotDePasse1', Role: 'ADMIN' }, null, { firstAdmin: true });
      return { id: (await db.query("SELECT Id FROM paie.Utilisateur WHERE Login = N'admin'"))[0].Id, role: 'ADMIN' };
    });
    await etape('paramètres légaux marqués vérifiés (test)', () => db.query('UPDATE paie.ParametreLegal SET Verifie = 1'));
    const emps = await etape('employés', async () => {
      const ids = [];
      const base = { Sexe: 'F', SituationFamiliale: 'M', NombreEnfants: 2, EstCadre: true, ModePaiement: 'VIREMENT', TypeContrat: 'CDI', Nationalite: 'Sénégalaise' };
      for (const [m, nom, sal, emb] of [['T001', 'DIOP', 650000, '2012-04-01'], ['T002', 'FALL', 420000, '2019-09-15'], ['T003', 'SARR', 180000, '2025-02-01']]) {
        await repo.saveEmploye(db, { ...base, Matricule: m, Nom: nom, Prenom: 'Test', SalaireBase: sal, DateEmbauche: emb, FinEssai: m === 'T003' ? '2026-12-20' : '' }, admin);
        ids.push((await db.query('SELECT Id FROM paie.Employe WHERE Matricule = @m', { m }))[0].Id);
      }
      return ids;
    });
    await etape('affectation de rubrique (taux par défaut, audit avant/après)', async () => {
      const r = (await db.query("SELECT Id FROM paie.Rubrique WHERE Code = N'PRIME_LOG'"))[0];
      await repo.saveEmployeRubrique(db, { EmployeId: emps[0], RubriqueId: r.Id, Montant: 100000, DateDebut: '2026-01-01' }, admin);
      const a = (await db.query('SELECT TOP 1 Id FROM paie.EmployeRubrique WHERE EmployeId = @e ORDER BY Id DESC', { e: emps[0] }))[0];
      const f = auditDiff.envelopper('emprub:save', (d) => repo.saveEmployeRubrique(db, d, admin), () => db, () => admin);
      await f({ Id: a.Id, EmployeId: emps[0], RubriqueId: r.Id, Montant: 120000, DateDebut: '2026-01-01' });
      const t = (await db.query("SELECT TOP 1 Avant, Apres FROM paie.JournalAudit WHERE Action = N'MODIFICATION_DETAIL' ORDER BY Id DESC"))[0];
      assert.ok(t && /Montant/.test(t.Apres || ''), 'avant/après non enregistré');
    });
    for (const mois of [11, 12]) {
      await etape(`calcul de la paie ${mois}/2026`, async () => {
        const per = await repo.getOrCreatePeriode(db, 2026, mois);
        await repo.calculerPeriode(db, per.Id, admin, null);
        await validation.apresCalcul(db, per.Id, admin);
        const n = (await db.query('SELECT COUNT(*) AS n FROM paie.BulletinPaie WHERE PeriodeId = @p', { p: per.Id }))[0].n;
        assert.equal(Number(n), 3);
        const c = await controles.controlesPeriode(db, per.Id);
        assert.equal(c.bloquants, 0);
        if (mois === 11) await repo.cloturerPeriode(db, per.Id, admin);
      });
    }
    const dec = await repo.periodeOuverte(db);
    await etape('validation : rôle Validateur, calculateur refusé, autre personne acceptée', async () => {
      await repo.createUser(db, { Login: 'daf', NomComplet: 'DAF Test', Password: 'MotDePasse1', Role: 'VALIDATEUR' }, admin);
      const daf = { id: (await db.query("SELECT Id FROM paie.Utilisateur WHERE Login = N'daf'"))[0].Id };
      await assert.rejects(validation.assertValidee(db, dec.Id), /doit d'abord être validée/);
      await assert.rejects(validation.valider(db, dec.Id, admin), /Vous avez calculé/);
      await validation.rejeter(db, dec.Id, 'Contrôle de test', daf);
      assert.equal((await validation.dernierRejet(db, dec.Id)).motif, 'Contrôle de test');
      await validation.valider(db, dec.Id, daf);
      await validation.assertValidee(db, dec.Id);
    });
    await etape('états : journal, 1024, IR, IPRES/CSS', async () => {
      for (const [type, f] of [['journal', { annee: 2026, mois: 12 }], ['decl_1024', { annee: 2026 }], ['decl_ir', { annee: 2026, moisDebut: 1, moisFin: 12 }], ['decl_ipres_css', { annee: 2026, moisDebut: 1, moisFin: 12 }]]) {
        const r = await runReport(db, type, f);
        assert.ok(r && r.report, type);
      }
    });
    await etape('écritures : détail, regroupées, cumulées, analytiques', async () => {
      for (const o of [{}, { regroupe: true }, { cumul: true }, { analytique: true }, { analytique: true, regroupe: true, cumul: true }]) {
        const e = await repo.ecrituresOptions(db, dec.Id, o);
        assert.ok(e.equilibre, JSON.stringify(o));
      }
    });
    await etape('provision pour congés payés', async () => { const p = await ce.provisionConges(db, '2026-12-31'); assert.ok(p.lignes.length >= 1); });
    await etape('allocation de congé', async () => { const a = await ind.allocationConge(db, { employeId: emps[0], jours: 12, date: '2026-12-01' }); assert.equal(typeof a.allocation, 'number'); });
    await etape('solde de tout compte et report dans la paie', async () => {
      const s = await ind.soldeToutCompte(db, { employeId: emps[1], dateSortie: '2026-12-31', motif: 'LICENCIEMENT', preavis: 'DISPENSE_EMPLOYEUR' });
      assert.ok(s.lignes.length >= 1);
      await ind.reporterDansPaie(db, s, admin);
      await repo.calculerPeriode(db, dec.Id, admin, [emps[1]]);
    });
    await etape('ayants droit et échéances', async () => {
      await ayants.enregistrer(db, { EmployeId: emps[0], Lien: 'ENFANT', Nom: 'DIOP', Prenom: 'Awa', DateNaissance: '2015-04-02' }, admin);
      assert.equal((await ayants.lister(db, emps[0])).ayants.length, 1);
      assert.ok(Array.isArray(await ayants.echeances(db, '2026-12-12')));
    });
    await etape('journal d\'audit (lecture avec avant/après)', async () => { const r = await repo.listAudit(db, { parPage: 20 }); assert.ok(r.rows.length > 0); });
  } finally {
    await db.close();
  }
  console.log(`\n${etapes.length} étape(s) réussie(s).`);
})().catch((e) => { console.error(`\nTest d'intégration en échec : ${e.message}`); process.exit(1); });
