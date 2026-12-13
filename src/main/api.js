'use strict';
/**
 * Canaux de l'application (données, calculs, exports), partagés par les deux modes de lancement :
 *  - fenêtre Electron (main.js) ;
 *  - serveur local + navigateur (server.js), utile quand Electron est bloqué par la stratégie de sécurité de Windows.
 * L'hôte fournit handle(canal, droit, fonction) et l'environnement E (base, utilisateur, enregistrement de fichiers…).
 */
const repo = require('./repo');
const { verifyPassword, hashPassword, Throttle, BLOCAGE, INACTIVITE_MS } = require('./auth');
const archive = require('./archive');
const sauvegarde = require('./sauvegarde');
const diagnostic = require('./diagnostic');
const complements = require('./complements');
const importation = require('./importation');
const convention = require('./convention');
const treizieme = require('./treizieme');
const tableauRubriques = require('./tableauRubriques');
const exclusions = require('./exclusions');
const prets = require('./prets');
const { calcParts } = require('./parts');
const conges = require('./conges');
const { bulletinsDocument } = require('./bulletin');
const rapportsRepo = require('./rapportsRepo');
const { reportToCsv, reportToHtml } = require('./rapports');

const PERMS = {
  ADMIN: ['read', 'write', 'paie', 'export', 'admin', 'valider'],
  GESTIONNAIRE: ['read', 'write', 'paie', 'export'],
  VALIDATEUR: ['read', 'export', 'valider'],     // valide la paie calculée par un autre ; ne saisit ni ne calcule
  COMPTABLE: ['read', 'export'],
  LECTEUR: ['read'],
};
const MDP_A_CHANGER = 'Changement de mot de passe obligatoire : choisissez un nouveau mot de passe pour continuer.';
const DFA_A_ACTIVER = 'Double authentification obligatoire pour les administrateurs : activez-la pour continuer.';
const totp = require('./totp');
const validation = require('./validation');
const auditDiff = require('./auditDiff');
const journal = require('./journal');
// Double authentification retirée à la demande de l'administrateur (décembre 2026) : connexion par mot de passe seul.
// Le code reste en place ; repasser à true pour la rétablir.
const DEUX_FACTEURS = false;
const DFA_RETIREE = "La double authentification n'est pas utilisée dans cette version.";
/**
 * Fabrique la fonction de contrôle des droits à partir de l'utilisateur courant.
 * Ferme aussi la session après INACTIVITE_MS sans action, et bloque tout tant qu'un mot de passe imposé n'est pas changé.
 */
function makeNeed(getUser, clearUser = () => {}, { idleMs = INACTIVITE_MS, now = () => Date.now() } = {}) {
  return (perm) => {
    const u = getUser();
    if (!u) throw new Error('Session expirée : reconnectez-vous.');
    const t = now();
    if (u.vu && t - u.vu > idleMs) { clearUser(); throw new Error('Session expirée après 30 minutes d\'inactivité : reconnectez-vous.'); }
    u.vu = t;
    if (u.mustChange) throw new Error(MDP_A_CHANGER);
    if (u.must2fa) throw new Error(DFA_A_ACTIVER);
    if (!(PERMS[u.role] || []).includes(perm)) throw new Error('Droits insuffisants pour cette action.');
  };
}

const throttle = new Throttle();
const DUMMY = hashPassword('dummy-password-for-timing');

function registerApi(handle, E) {
  // « db » suit toujours la connexion courante de l'hôte (elle change si l'on reconfigure SQL Server)
  const db = new Proxy({}, { get: (_, k) => { const d = E.db(); const v = d[k]; return typeof v === 'function' ? v.bind(d) : v; } });
  // Modifications sensibles : valeurs avant / après dans le journal d'audit (src/main/auditDiff.js)
  const enregistrer = handle;
  handle = (canal, perm, fn) => enregistrer(canal, perm, auditDiff.envelopper(canal, fn, () => db, () => E.user(), journal));

  // État propre à la session de connexion (navigateur : une par poste ; application de bureau : une seule)
  const localSes = {};
  const ses = () => (E.session ? E.session() : localSes);
  const PENDING_MS = 5 * 60 * 1000;
  const ouvrirSession = async (u, via) => {
    E.setUser({ id: u.Id, login: u.Login, nom: u.NomComplet, role: u.Role, mustChange: !!u.DoitChangerMdp,
      // double authentification obligatoire pour les administrateurs
      must2fa: DEUX_FACTEURS && u.Role === 'ADMIN' && !u.TotpActif, dfa: DEUX_FACTEURS && !!u.TotpActif, vu: Date.now() });
    await db.query('UPDATE paie.Utilisateur SET DernierLogin = SYSDATETIME() WHERE Id = @id', { id: u.Id });
    await repo.audit(db, E.user(), 'CONNEXION', 'Utilisateur', u.Id, via || null);
    return E.user();
  };

  // ───────────────────────── Authentification ─────────────────────────
  handle('auth:status', null, async () => ({ needsAdmin: await repo.needsAdmin(db), user: E.user() }));

  handle('auth:createAdmin', null, async (d) => {
    if (!(await repo.needsAdmin(db))) throw new Error("Un administrateur existe déjà.");
    await repo.createUser(db, d, null, { firstAdmin: true });
    return true;
  });

  handle('auth:login', null, async ({ login, password } = {}) => {
    const key = String(login || '').toLowerCase();
    const loginTxt = String(login || '').slice(0, 50);
    throttle.check(key);
    if (await repo.connexionBloquee(db, loginTxt, BLOCAGE)) {
      await repo.audit(db, null, 'CONNEXION_BLOQUEE', 'Utilisateur', null, `login=${loginTxt}`);
      throw new Error(`Connexion bloquée après ${BLOCAGE.echecs} essais incorrects. Réessayez dans ${BLOCAGE.minutes} minutes, ou demandez à un administrateur de débloquer le compte.`);
    }
    const u = (await db.query(`SELECT u.Id, u.Login, u.NomComplet, u.MotDePasseHash, u.Sel, u.Actif, u.DoitChangerMdp, u.TotpActif, r.Code AS Role
      FROM paie.Utilisateur u JOIN paie.Role r ON r.Id = u.RoleId WHERE u.Login = @l`, { l: String(login || '') }))[0];
    const ref = u || { MotDePasseHash: DUMMY.hash, Sel: DUMMY.salt };      // temps constant même si l'identifiant n'existe pas
    const good = verifyPassword(password, ref.MotDePasseHash, ref.Sel) && u && u.Actif;
    if (!good) {
      throttle.fail(key);
      await repo.audit(db, u ? { id: u.Id } : null, 'ECHEC_CONNEXION', 'Utilisateur', u ? u.Id : null, `login=${loginTxt}`);
      throw new Error('Identifiant ou mot de passe incorrect.');
    }
    throttle.ok(key);
    if (DEUX_FACTEURS && u.TotpActif) {
      // mot de passe correct : le code de l'application d'authentification est encore demandé
      E.setUser(null);
      ses().pending = { u, at: Date.now(), essais: 0 };
      return { deuxFacteurs: true, login: u.Login };
    }
    return ouvrirSession(u);
  });

  /** Second facteur : code à 6 chiffres de l'application, ou code de secours « XXXX-XXXX ». */
  handle('auth:verify2fa', null, async ({ code } = {}) => {
    const p = ses().pending;
    if (!p || Date.now() - p.at > PENDING_MS) { ses().pending = null; throw new Error('Délai dépassé : saisissez de nouveau votre identifiant et votre mot de passe.'); }
    const key = `2fa:${String(p.u.Login).toLowerCase()}`;
    throttle.check(key);
    const r = (await db.query('SELECT TotpSecret, TotpActif, TotpDernierPas, TotpCodesSecours FROM paie.Utilisateur WHERE Id = @id', { id: p.u.Id }))[0];
    const saisi = String(code || '').trim();
    let via = null;
    if (/^\d{6}$/.test(saisi.replace(/\s/g, ''))) {
      const pas = r && r.TotpActif ? totp.verifier(r.TotpSecret, saisi, { dernierPas: r.TotpDernierPas }) : null;
      if (pas != null) { await db.query('UPDATE paie.Utilisateur SET TotpDernierPas = @p WHERE Id = @id', { p: pas, id: p.u.Id }); via = 'double authentification'; }
    } else if (r && r.TotpActif) {
      const reste = totp.utiliserSecours(r.TotpCodesSecours, saisi);
      if (reste != null) { await db.query('UPDATE paie.Utilisateur SET TotpCodesSecours = @c WHERE Id = @id', { c: reste, id: p.u.Id }); via = `code de secours (${reste ? reste.split(';').length : 0} restant(s))`; }
    }
    if (!via) {
      throttle.fail(key); p.essais += 1;
      await repo.audit(db, { id: p.u.Id }, 'ECHEC_CONNEXION', 'Utilisateur', p.u.Id, `login=${p.u.Login} (code de double authentification)`);
      if (p.essais >= 5) { ses().pending = null; throw new Error('Trop de codes incorrects : reconnectez-vous.'); }
      throw new Error("Code incorrect ou expiré. Saisissez le code affiché maintenant dans l'application d'authentification.");
    }
    throttle.ok(key); ses().pending = null;
    return ouvrirSession(p.u, via);
  });

  /** Activation : nouveau secret (pas encore enregistré) à scanner dans l'application. */
  handle('auth:totpStart', null, async () => {
    if (!DEUX_FACTEURS) throw new Error(DFA_RETIREE);
    const u = E.user();
    if (!u) throw new Error('Session expirée : reconnectez-vous.');
    const secret = totp.genererSecret();
    ses().enrol = { secret, at: Date.now(), userId: u.id };
    const ent = (await db.query('SELECT Nom FROM paie.Entreprise WHERE Id = 1').catch(() => []))[0];
    return { secret, uri: totp.uri(secret, u.login, ent && ent.Nom ? `PaieGestion (${ent.Nom})` : 'PaieGestion') };
  });

  /** Confirmation par un premier code : la double authentification est activée ; codes de secours remis une fois. */
  handle('auth:totpConfirm', null, async ({ code } = {}) => {
    if (!DEUX_FACTEURS) throw new Error(DFA_RETIREE);
    const u = E.user(); const en = ses().enrol;
    if (!u || !en || en.userId !== u.id || Date.now() - en.at > 15 * 60 * 1000) throw new Error("Recommencez l'activation : le délai est dépassé.");
    const pas = totp.verifier(en.secret, code);
    if (pas == null) throw new Error("Code incorrect : vérifiez que l'heure du téléphone est juste et saisissez le code affiché maintenant.");
    const sec = totp.codesSecours();
    await db.query(`UPDATE paie.Utilisateur SET TotpSecret = @s, TotpActif = 1, TotpDernierPas = @p, TotpCodesSecours = @c WHERE Id = @id`,
      { s: en.secret, p: pas, c: sec.stockage, id: u.id });
    ses().enrol = null; u.must2fa = false; u.dfa = true; u.vu = Date.now();
    await repo.audit(db, u, 'ACTIVATION_2FA', 'Utilisateur', u.id, null);
    return { user: u, codes: sec.codes };
  });

  /** État de sa propre double authentification. */
  handle('auth:totpStatus', null, async () => {
    if (!DEUX_FACTEURS) throw new Error(DFA_RETIREE);
    const u = E.user();
    if (!u) throw new Error('Session expirée : reconnectez-vous.');
    const r = (await db.query('SELECT TotpActif, TotpCodesSecours FROM paie.Utilisateur WHERE Id = @id', { id: u.id }))[0] || {};
    return { actif: !!r.TotpActif, obligatoire: u.role === 'ADMIN', secoursRestants: String(r.TotpCodesSecours || '').split(';').filter(Boolean).length };
  });

  /** Nouveaux codes de secours (les anciens deviennent inutilisables), sur présentation d'un code valide. */
  handle('auth:totpNewCodes', null, async ({ code } = {}) => {
    if (!DEUX_FACTEURS) throw new Error(DFA_RETIREE);
    const u = E.user();
    if (!u) throw new Error('Session expirée : reconnectez-vous.');
    const r = (await db.query('SELECT TotpSecret, TotpActif, TotpDernierPas FROM paie.Utilisateur WHERE Id = @id', { id: u.id }))[0];
    const pas = r && r.TotpActif ? totp.verifier(r.TotpSecret, code, { dernierPas: r.TotpDernierPas }) : null;
    if (pas == null) throw new Error("Code incorrect : saisissez le code affiché dans l'application d'authentification.");
    const sec = totp.codesSecours();
    await db.query('UPDATE paie.Utilisateur SET TotpCodesSecours = @c, TotpDernierPas = @p WHERE Id = @id', { c: sec.stockage, p: pas, id: u.id });
    await repo.audit(db, u, 'CODES_SECOURS_2FA', 'Utilisateur', u.id, null);
    return { codes: sec.codes };
  });

  /** Désactivation par l'utilisateur lui-même (pas pour un administrateur : elle est obligatoire). */
  handle('auth:totpDisable', null, async ({ code } = {}) => {
    if (!DEUX_FACTEURS) throw new Error(DFA_RETIREE);
    const u = E.user();
    if (!u) throw new Error('Session expirée : reconnectez-vous.');
    if (u.role === 'ADMIN') throw new Error('La double authentification est obligatoire pour les administrateurs.');
    const r = (await db.query('SELECT TotpSecret, TotpActif, TotpDernierPas FROM paie.Utilisateur WHERE Id = @id', { id: u.id }))[0];
    if (!r || !r.TotpActif || totp.verifier(r.TotpSecret, code, { dernierPas: r.TotpDernierPas }) == null) throw new Error('Code incorrect.');
    await db.query('UPDATE paie.Utilisateur SET TotpActif = 0, TotpSecret = NULL, TotpCodesSecours = NULL, TotpDernierPas = NULL WHERE Id = @id', { id: u.id });
    u.dfa = false;
    await repo.audit(db, u, 'DESACTIVATION_2FA', 'Utilisateur', u.id, null);
    return true;
  });

  /** Changement de son propre mot de passe (aussi quand il est imposé : aucun autre droit n'est demandé). */
  handle('auth:changePassword', null, async ({ ancien, nouveau } = {}) => {
    const u = E.user();
    if (!u) throw new Error('Session expirée : reconnectez-vous.');
    await repo.changePassword(db, u, ancien, nouveau);
    u.mustChange = false; u.vu = Date.now();
    return E.user();
  });

  handle('auth:logout', null, async () => { E.setUser(null); ses().pending = null; ses().enrol = null; return true; });

  // ───────────────────────── Données ─────────────────────────
  handle('emp:list', 'read', () => repo.listEmployes(db));
  handle('emp:get', 'read', (id) => repo.getEmploye(db, Number(id)));
  handle('emp:save', 'write', (d) => repo.saveEmploye(db, d, E.user()));
  handle('emp:deactivate', 'write', (id) => repo.deactivateEmploye(db, Number(id), E.user()));
  handle('rub:list', 'read', () => repo.listRubriquesSaisie(db));
  handle('rub:all', 'read', () => repo.listRubriques(db));
  handle('rub:save', 'admin', (d) => repo.saveRubrique(db, d, E.user()));
  handle('emprub:list', 'read', (f) => repo.listEmployeRubriques(db, f || {}));
  handle('emprub:save', 'write', (d) => repo.saveEmployeRubrique(db, d, E.user()));
  handle('emprub:close', 'write', (id, dateFin) => repo.closeEmployeRubrique(db, Number(id), dateFin, E.user()));
  handle('emprub:delete', 'write', (id) => repo.deleteEmployeRubrique(db, Number(id), E.user()));
  handle('pret:detail', 'read', (id) => prets.detail(db, Number(id)));
  handle('pret:rembourser', 'paie', (d) => prets.rembourser(db, d || {}, E.user()));
  handle('pret:annuler', 'paie', (id) => prets.annulerRemboursement(db, Number(id), E.user()));
  handle('excl:list', 'read', (periodeId) => exclusions.lister((t, x) => db.query(t, x), periodeId));
  handle('excl:add', 'paie', (d) => exclusions.exclure(db, d || {}, E.user()));
  handle('excl:remove', 'paie', (d) => exclusions.reintegrer(db, d || {}, E.user()));
  handle('emprub:tableau', 'read', (date) => tableauRubriques.lire(db, date));
  handle('emprub:tableauMaj', 'write', (d) => { E.need('paie'); return tableauRubriques.appliquer(db, d || {}, E.user()); });
  handle('emp:parts', 'read', (d) => calcParts(d || {}));

  handle('per:get', 'read', (annee, mois) => repo.findPeriode(db, annee, mois));
  handle('per:open', 'paie', (annee, mois) => repo.getOrCreatePeriode(db, annee, mois));
  handle('per:close', 'paie', async (id) => {
    await validation.assertValidee(db, Number(id), 'clôturer');
    const a = await archive.cloturerEtArchiver(db, Number(id), E.user());
    // Sauvegarde automatique après la clôture : un échec (droits, dossier) n'annule pas la clôture, il est signalé.
    let save = null;
    try { save = { ok: true, ...(await sauvegarde.sauvegarder(db, E.user(), 'clôture')) }; } catch (e) { save = { ok: false, error: e.message }; }
    return { archive: a, sauvegarde: save };
  });
  handle('per:archive', 'read', (id) => archive.etatArchive(db, Number(id)));
  handle('per:ouverte', 'read', () => repo.periodeOuverte(db));
  handle('per:reopen', 'admin', (id, motif) => repo.rouvrirPeriode(db, Number(id), motif, E.user()));
  handle('var:list', 'read', (periodeId) => repo.listVariables(db, Number(periodeId)));
  handle('var:save', 'paie', (d) => repo.saveVariable(db, d, E.user()));
  handle('pres:list', 'read', (periodeId) => repo.listPresences(db, Number(periodeId)));
  handle('pres:save', 'paie', (d) => repo.savePresence(db, d, E.user()));
  handle('pres:delete', 'paie', (employeId, periodeId) => repo.deletePresence(db, Number(employeId), Number(periodeId), E.user()));
  handle('cumul:list', 'read', (annee) => repo.listCumuls(db, Number(annee)));
  handle('cumul:save', 'paie', (d) => repo.saveCumul(db, d, E.user()));
  handle('cumul:delete', 'paie', (employeId, annee) => repo.deleteCumul(db, Number(employeId), Number(annee), E.user()));
  handle('cumul:import', 'paie', (d) => repo.importCumuls(db, d, E.user()));
  handle('var:delete', 'paie', (id, periodeId) => repo.deleteVariable(db, Number(id), Number(periodeId), E.user()));

  handle('paie:calculer', 'paie', async (periodeId, employeIds) => {
    const r = await repo.calculerPeriode(db, Number(periodeId), E.user(), Array.isArray(employeIds) ? employeIds : null);
    await validation.apresCalcul(db, Number(periodeId), E.user());   // qui a calculé ; une validation antérieure est annulée
    return r;
  });
  // Validation de la paie par une seconde personne (src/main/validation.js)
  handle('paie:validation', 'read', async (periodeId) => ({ ...(await validation.etat(db, Number(periodeId))), rejet: await validation.dernierRejet(db, Number(periodeId)) }));
  handle('paie:valider', 'valider', (periodeId) => validation.valider(db, Number(periodeId), E.user()));
  handle('paie:rejeter', 'valider', (periodeId, motif) => validation.rejeter(db, Number(periodeId), motif, E.user()));
  handle('paie:journal', 'read', (periodeId) => repo.journal(db, Number(periodeId)));
  handle('paie:detail', 'read', async (periodeId, bulletinId) => {
    const d = await repo.getBulletins(db, Number(periodeId), Number(bulletinId));
    return d.bulletins[0] || null;
  });

  handle('paie:pdf', 'export', async (periodeId, bulletinId) => {
    // Période clôturée : le bulletin est délivré tel qu'il a été figé à la clôture (empreinte contrôlée)
    const per = (await db.query('SELECT Annee, Mois, Cloturee FROM paie.PeriodePaie WHERE Id=@id', { id: Number(periodeId) }))[0];
    if (per && per.Cloturee) {
      const doc = await archive.documentArchive(db, Number(periodeId), bulletinId ? Number(bulletinId) : null);
      if (doc) {
        const mm = String(per.Mois).padStart(2, '0');
        let nom = `Bulletins_${per.Annee}-${mm}.pdf`;
        if (bulletinId) {
          const m = (await db.query('SELECT e.Matricule FROM paie.BulletinPaie b JOIN paie.Employe e ON e.Id = b.EmployeId WHERE b.Id=@b', { b: Number(bulletinId) }))[0];
          nom = `Bulletin_${m ? m.Matricule : bulletinId}_${per.Annee}-${mm}.pdf`;
        }
        await repo.audit(db, E.user(), 'EXPORT_PDF', 'PeriodePaie', Number(periodeId), `${nom} (archive version ${doc.version})`);
        return E.deliverPdf(doc.html, nom);
      }
    }
    const data = await repo.getBulletins(db, Number(periodeId), bulletinId ? Number(bulletinId) : null);
    if (!data.bulletins.length) throw new Error('Aucun bulletin : calculez la paie avant de générer les PDF.');
    const { Annee, Mois } = data.periode;
    const name = bulletinId
      ? `Bulletin_${data.bulletins[0].Matricule}_${Annee}-${String(Mois).padStart(2, '0')}.pdf`
      : `Bulletins_${Annee}-${String(Mois).padStart(2, '0')}.pdf`;
    await repo.audit(db, E.user(), 'EXPORT_PDF', 'PeriodePaie', Number(periodeId), name);
    return E.deliverPdf(bulletinsDocument(data), name);
  });

  handle('paie:csv', 'export', async (periodeId) => {
    const per = (await db.query('SELECT Annee, Mois FROM paie.PeriodePaie WHERE Id=@id', { id: Number(periodeId) }))[0];
    const rows = await repo.journal(db, Number(periodeId));
    if (!rows.length) throw new Error('Aucun bulletin à exporter.');
    const head = ['Matricule', 'Nom', 'Prénom', 'Brut', 'Cotisations salariales', 'IR', 'TRIMF', 'Autres retenues', 'Net', 'Charges patronales', 'Coût employeur'];
    const cell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [head.map(cell).join(';')].concat(rows.map((r) =>
      [r.Matricule, r.Nom, r.Prenom, r.Brut, r.TotalCotisSalariales, r.ImpotRevenu, r.TRIMF, r.AutresRetenues, r.Net, r.TotalCotisPatronales, r.CoutEmployeur].map(cell).join(';')));
    const name = `Journal_paie_${per.Annee}-${String(per.Mois).padStart(2, '0')}.csv`;
    return E.saveFile(name, [{ name: 'CSV', extensions: ['csv'] }], '\uFEFF' + lines.join('\r\n'));
  });


  // ── Catégories et classes professionnelles
  handle('cat:list', 'read', () => repo.listCategories(db));
  handle('cat:save', 'admin', (kind, d) => repo.saveCategorie(db, kind, d, E.user()));

  // ── Congés et absences
  handle('conge:types', 'read', () => repo.listTypesConge(db));
  handle('conge:typeSave', 'admin', (d) => repo.saveTypeConge(db, d, E.user()));
  handle('conge:list', 'read', (f) => repo.listConges(db, f || {}));
  handle('conge:jours', 'read', (debut, fin) => conges.joursOuvrables(debut, fin));
  handle('conge:save', 'write', (d) => { if (d && d.Statut === 'APPROUVE') E.need('paie'); return repo.saveConge(db, d, E.user()); });
  handle('conge:statut', 'paie', (id, statut) => repo.setStatutConge(db, Number(id), statut, E.user()));
  handle('conge:delete', 'write', (id) => repo.deleteConge(db, Number(id), E.user()));
  handle('conge:soldes', 'read', (dateIso) => repo.soldesAt(db, String(dateIso || new Date().toISOString().slice(0, 10)).slice(0, 10)));
  handle('conge:soldeInit', 'write', (employeId, solde, dateIso) => repo.setSoldeInitial(db, Number(employeId), solde, dateIso, E.user()));

  // ── Comptabilité
  handle('compta:ecritures', 'read', (periodeId, opts) => repo.ecrituresOptions(db, Number(periodeId), opts || {}));
  handle('compta:reverser', 'read', (periodeId) => repo.reversementsPeriode(db, Number(periodeId)));
  handle('compta:plan', 'read', () => repo.listPlan(db));
  handle('compta:planSave', 'admin', (d) => repo.savePlanCompte(db, d, E.user()));
  handle('compta:rubriques', 'read', () => repo.listComptesRubriques(db));
  handle('compta:rubSave', 'admin', (d) => repo.saveCompteRubrique(db, d, E.user()));
  handle('compta:params', 'read', () => repo.listParamsCompta(db));
  handle('compta:paramSave', 'admin', (cle, valeur) => repo.saveParamCompta(db, cle, valeur, E.user()));

  const csvCell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const csvNum = (n) => String(Number(n || 0)).replace('.', ',');
  const frDate = (iso) => String(iso).slice(0, 10).split('-').reverse().join('/');

  handle('compta:provision', 'export', (date) => require('./comptaExport').provisionConges(db, date));
  handle('compta:provisionExport', 'export', async (date) => {
    const ce = require('./comptaExport');
    const p = await ce.provisionConges(db, date);
    const nom = `Provision_conges_${p.date}.csv`;
    await repo.audit(db, E.user(), 'EXPORT', 'Comptabilite', null, nom);
    const lines = [['Matricule', 'Salarié', 'Jours restants', 'Salaire moyen', 'Provision', 'Charges patronales'].map(csvCell).join(';')]
      .concat(p.lignes.map((l) => [l.matricule, l.nom, String(l.jours).replace('.', ','), csvNum(l.salaireMoyen), csvNum(l.provision), csvNum(l.charges)].map(csvCell).join(';')))
      .concat(['', ['Date', 'Journal', 'Pièce', 'Compte', 'Libellé', 'Débit', 'Crédit'].map(csvCell).join(';')])
      .concat(p.ecriture.lignes.map((l) => [frDate(p.date), p.ecriture.journal, p.ecriture.piece, l.compte, l.libelle, csvNum(l.debit), csvNum(l.credit)].map(csvCell).join(';')));
    return E.saveFile(nom, [{ name: 'CSV', extensions: ['csv'] }], '\uFEFF' + lines.join('\r\n'));
  });
  handle('compta:pdf', 'export', async (periodeId, opts) => {
    const e = await repo.ecrituresOptions(db, Number(periodeId), opts || {});
    if (e.vide) throw new Error('Aucun bulletin pour cette période : calculez la paie avant d\'imprimer les écritures.');
    const ent = (await repo.getEntreprise(db)) || {};
    const nom = `Ecritures_paie_${e.periode.Annee}-${e.cumul ? '01-' : ''}${String(e.periode.Mois).padStart(2, '0')}${e.consolide ? '_consolidees' : e.regroupe ? '_par_compte' : ''}${e.analytique ? '_analytique' : ''}.pdf`;
    await repo.audit(db, E.user(), 'EXPORT_PDF', 'PeriodePaie', Number(periodeId), nom);
    return E.deliverPdf(require('./comptaPdf').ecrituresHtml(e, ent), nom);
  });
  handle('compta:csv', 'export', async (periodeId, opts) => {
    const e = await repo.ecrituresOptions(db, Number(periodeId), opts || {});
    if (e.vide) throw new Error('Aucun bulletin pour cette période : calculez la paie avant d\'exporter les écritures.');
    if (e.consolide) {
      const rows = [['Date', 'Journal', 'Pièce', 'Compte', 'Intitulé du compte', 'Total débit', 'Total crédit', 'Solde débiteur', 'Solde créditeur'].map(csvCell).join(';')]
        .concat(e.lignes.map((l) => [frDate(e.date), e.journal, e.piece, l.compte, l.compteLibelle || l.libelle, csvNum(l.debit), csvNum(l.credit), csvNum(l.soldeDebit), csvNum(l.soldeCredit)].map(csvCell).join(';')));
      const nom = `Ecritures_paie_${e.periode.Annee}-${e.cumul ? '01-' : ''}${String(e.periode.Mois).padStart(2, '0')}_consolidees.csv`;
      await repo.audit(db, E.user(), 'EXPORT_COMPTA', 'PeriodePaie', Number(periodeId), nom);
      return E.saveFile(nom, [{ name: 'CSV', extensions: ['csv'] }], '\uFEFF' + rows.join('\r\n'));
    }
    const an = !!e.analytique;
    const lines = [['Date', 'Journal', 'Pièce', 'Compte', 'Libellé', 'Débit', 'Crédit'].concat(an ? ['Section analytique'] : []).map(csvCell).join(';')]
      .concat(e.lignes.map((l) => [frDate(e.date), e.journal, e.piece, l.compte, l.libelle, csvNum(l.debit), csvNum(l.credit)].concat(an ? [l.section || ''] : []).map(csvCell).join(';')));
    const name = `Ecritures_paie_${e.periode.Annee}-${e.cumul ? '01-' : ''}${String(e.periode.Mois).padStart(2, '0')}${e.regroupe ? '_par_compte' : ''}${an ? '_analytique' : ''}.csv`;
    await repo.audit(db, E.user(), 'EXPORT_COMPTA', 'PeriodePaie', Number(periodeId), name);
    return E.saveFile(name, [{ name: 'CSV', extensions: ['csv'] }], '\uFEFF' + lines.join('\r\n'));
  });

  handle('compta:virements', 'export', async (periodeId) => {
    await validation.assertValidee(db, Number(periodeId), "exporter l'ordre de virement");
    const per = (await db.query('SELECT Annee, Mois FROM paie.PeriodePaie WHERE Id=@id', { id: Number(periodeId) }))[0];
    const rows = await repo.virementsPeriode(db, Number(periodeId));
    if (!rows.length) throw new Error('Aucun bulletin pour cette période.');
    const lines = [['Matricule', 'Nom', 'Prénom', 'Mode de paiement', 'Banque', 'N° de compte', 'Net à payer'].map(csvCell).join(';')]
      .concat(rows.map((r) => [r.Matricule, r.Nom, r.Prenom, r.ModePaiement, r.Banque, r.NumeroCompte, csvNum(r.Net)].map(csvCell).join(';')));
    const name = `Ordre_virement_${per.Annee}-${String(per.Mois).padStart(2, '0')}.csv`;
    return E.saveFile(name, [{ name: 'CSV', extensions: ['csv'] }], '\uFEFF' + lines.join('\r\n'));
  });

  // ── Rapports (requêtes en lecture seule, exports soumis au droit 'export')
  handle('rapport:filters', 'read', () => rapportsRepo.getFilterOptions(db));
  // État 1024 : dates de versement, quittances, observations, ajustement et commissions (art. 185 CGI)
  handle('decl:1024', 'read', (annee) => require('./etat1024').saisies(db, Number(annee)));
  handle('decl:1024Save', 'paie', (annee, d) => require('./etat1024').enregistrer(db, Number(annee), d || {}, E.user(), repo.audit));
  handle('annee:bilan', 'paie', (annee) => require('./finAnnee').bilan(db, Number(annee)));
  handle('paie:controles', 'read', (periodeId) => require('./controles').controlesPeriode(db, Number(periodeId)));
  // Fin de contrat et allocation de congé (src/main/indemnites.js)
  const indem = require('./indemnites');
  const lieuEnt = async () => { const e = await repo.getEntreprise(db); return { ent: e || {}, lieu: (e && e.Ville) || 'Dakar' }; };
  handle('fin:calcul', 'paie', (o) => indem.soldeToutCompte(db, o || {}));
  handle('fin:reporter', 'paie', async (o) => indem.reporterDansPaie(db, await indem.soldeToutCompte(db, o || {}), E.user()));
  handle('fin:pdf', 'export', async (o, doc) => {
    const s = await indem.soldeToutCompte(db, o || {});
    const { ent, lieu } = await lieuEnt();
    const cert = doc === 'certificat';
    const nom = `${cert ? 'Certificat_travail' : 'Solde_tout_compte'}_${s.employe.matricule.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
    await repo.audit(db, E.user(), 'EXPORT_PDF', 'Employe', s.employe.id, nom);
    return E.deliverPdf(cert ? indem.certificatHtml(s, ent, lieu) : indem.soldeHtml(s, ent, lieu), nom);
  });
  handle('conge:allocation', 'read', (o) => indem.allocationConge(db, { employeId: Number(o && o.employeId), jours: o && o.jours, date: o && o.date }));
  handle('conge:allocationReporter', 'paie', async (o) => indem.reporterComplementConge(db, await indem.allocationConge(db, { employeId: Number(o && o.employeId), jours: o && o.jours, date: o && o.date }), E.user()));
  // Ayants droit et échéances de contrat (src/main/ayantsDroit.js)
  handle('ayant:list', 'read', (employeId) => require('./ayantsDroit').lister(db, Number(employeId)));
  handle('ayant:save', 'write', (d) => require('./ayantsDroit').enregistrer(db, d || {}, E.user()));
  handle('ayant:delete', 'write', (id) => require('./ayantsDroit').supprimer(db, Number(id), E.user()));
  handle('emp:echeances', 'read', () => require('./ayantsDroit').echeances(db));
  handle('rapport:data', 'read', async (type, filters) => (await rapportsRepo.runReport(db, String(type || ''), filters || {})).report);
  handle('rapport:csv', 'export', async (type, filters) => {
    const { report } = await rapportsRepo.runReport(db, String(type || ''), filters || {});
    if (!report.rows.length) throw new Error('Aucune donnée à exporter pour ces critères.');
    return E.saveFile(`${report.filenameBase}.csv`, [{ name: 'CSV', extensions: ['csv'] }], reportToCsv(report));
  });
  handle('rapport:pdf', 'export', async (type, filters) => {
    const { report } = await rapportsRepo.runReport(db, String(type || ''), filters || {});
    if (!report.rows.length) throw new Error('Aucune donnée à exporter pour ces critères.');
    const ent = await rapportsRepo.getEntreprise(db);
    return E.deliverPdf(reportToHtml(report, ent), `${report.filenameBase}.pdf`);
  });

  handle('params:list', 'read', () => repo.listParams(db));
  handle('params:save', 'admin', (kind, d) => repo.saveRow(db, kind, d, E.user()));
  handle('params:delete', 'admin', (kind, id) => repo.deleteRow(db, kind, id, E.user()));
  handle('ent:get', 'read', () => repo.getEntreprise(db));
  handle('ent:save', 'admin', (d) => repo.saveEntreprise(db, d, E.user()));

  // ── Convention collective
  handle('treiz:detail', 'read', () => treizieme.detail(db));
  handle('treiz:save', 'admin', (d) => treizieme.enregistrer(db, d || {}, E.user(), repo.audit));
  handle('conv:detail', 'read', () => convention.detail(db));
  handle('conv:choisir', 'admin', (d) => convention.choisir(db, d || {}, E.user(), repo.audit));
  handle('conv:regle', 'admin', (d) => convention.enregistrerRegle(db, d || {}, E.user(), repo.audit));
  handle('conv:verifier', 'admin', (id, v) => convention.marquerVerifiee(db, Number(id), !!v, E.user(), repo.audit));
  handle('conv:grille', 'admin', (d) => convention.enregistrerGrille(db, d || {}, E.user(), repo.audit));
  handle('conv:grilleSuppr', 'admin', (d) => convention.supprimerGrille(db, d || {}, E.user(), repo.audit));
  handle('conv:regleSuppr', 'admin', (id) => convention.supprimerRegle(db, Number(id), E.user(), repo.audit));

  // ── Rappels de salaire, acomptes, du net au brut
  handle('contrat:rappel', 'read', (employeId) => complements.calculerRappel(db, Number(employeId)));
  handle('contrat:rappelAppliquer', 'paie', (employeId) => complements.appliquerRappel(db, Number(employeId), E.user()));
  handle('acompte:list', 'read', (periodeId) => complements.listAcomptes(db, Number(periodeId)));
  handle('acompte:save', 'paie', (d) => complements.saveAcompte(db, d || {}, E.user()));
  handle('acompte:delete', 'paie', (id) => complements.deleteAcompte(db, Number(id), E.user()));
  handle('acompte:recu', 'export', async (id) => E.deliverPdf(await complements.recuAcompte(db, Number(id)), `Recu_acompte_${Number(id)}.pdf`));
  handle('simu:netBrut', 'read', (d) => complements.brutDepuisNet(db, d || {}));

  // ── Importation Excel / CSV
  handle('import:modele', 'read', async (type) => {
    const t = importation.TYPES[type];
    if (!t) throw new Error("Type d'import inconnu.");
    return E.saveFile(`Maquette_import_${type}.csv`, [{ name: 'CSV', extensions: ['csv'] }], await t.modele(db));
  });
  handle('import:colonnes', 'read', (type) => importation.colonnes(type));
  handle('import:analyser', 'write', (type, nom, base64) => { if (type !== 'employes') E.need('paie'); return importation.analyser(db, type, nom, base64); });
  handle('import:executer', 'write', (type, nom, base64) => { if (type !== 'employes') E.need('paie'); return importation.importer(db, type, nom, base64, E.user()); });

  handle('users:list', 'admin', () => repo.listUsers(db));
  handle('users:create', 'admin', (d) => repo.createUser(db, d, E.user()));
  handle('users:setActive', 'admin', (id, actif) => repo.setUserActive(db, Number(id), !!actif, E.user()));
  handle('users:resetPassword', 'admin', (id, pw) => repo.resetPassword(db, Number(id), pw, E.user()));
  handle('users:unlock', 'admin', (id) => repo.debloquerUtilisateur(db, Number(id), E.user()));
  /** Téléphone perdu : l'utilisateur devra réactiver la double authentification à sa prochaine connexion (admin). */
  handle('users:reset2fa', 'admin', async (id) => {
    if (!DEUX_FACTEURS) throw new Error(DFA_RETIREE);
    const n = Number(id);
    if (E.user() && E.user().id === n) throw new Error("Vous ne pouvez pas réinitialiser votre propre double authentification : demandez-le à un autre administrateur.");
    await db.query('UPDATE paie.Utilisateur SET TotpActif = 0, TotpSecret = NULL, TotpCodesSecours = NULL, TotpDernierPas = NULL WHERE Id = @id', { id: n });
    await repo.audit(db, E.user(), 'REINITIALISATION_2FA', 'Utilisateur', n, null);
    return true;
  });

  // ── Journal d'audit (administrateur)
  handle('audit:list', 'admin', (f) => repo.listAudit(db, f || {}));
  handle('audit:csv', 'admin', async (f) => {
    const rows = (await repo.listAudit(db, { ...(f || {}), page: 1, parPage: 50000 })).rows;
    if (!rows.length) throw new Error('Aucune action à exporter pour ces critères.');
    const lines = [['Date', 'Utilisateur', 'Action', 'Objet', 'N°', 'Détails'].map(csvCell).join(';')]
      .concat(rows.map((r) => [String(r.DateAction).replace('T', ' ').slice(0, 19), r.Utilisateur || '', r.Action, r.Entite, r.EntiteId == null ? '' : r.EntiteId, r.Details || ''].map(csvCell).join(';')));
    await repo.audit(db, E.user(), 'EXPORT_AUDIT', 'JournalAudit', null, `${rows.length} ligne(s)`);
    return E.saveFile(`Journal_audit_${new Date().toISOString().slice(0, 10)}.csv`, [{ name: 'CSV', extensions: ['csv'] }], '\uFEFF' + lines.join('\r\n'));
  });

  // ── Sauvegarde (administrateur)
  handle('backup:state', 'admin', () => sauvegarde.etat(db));
  handle('backup:setFolder', 'admin', (dossier) => sauvegarde.definirDossier(db, dossier, E.user()));
  handle('backup:run', 'admin', () => sauvegarde.sauvegarder(db, E.user(), 'manuelle'));
  handle('backup:restoreScript', 'admin', (fichier) => sauvegarde.scriptRestauration(db, fichier));
  handle('backup:reminder', 'read', async () => {
    const r = await sauvegarde.rappel(db);
    try { const a = await require('./sauvegardeAuto').lireConfig(db); r.auto = { actif: a.auto, etat: a.etat }; } catch { /* réglage absent */ }
    return r;
  });
  // Sauvegarde automatique, copie et chiffrement (src/main/sauvegardeAuto.js)
  handle('backup:auto', 'admin', () => require('./sauvegardeAuto').lireConfig(db));
  handle('backup:autoSave', 'admin', (d) => require('./sauvegardeAuto').enregistrerConfig(db, d || {}, E.user()));
  handle('backup:autoRun', 'admin', () => require('./sauvegardeAuto').executer(db, E.user(), 'manuelle avec copie'));
  handle('backup:cleCreer', 'admin', async (phrase) => {
    const r = await require('./sauvegardeAuto').creerCle(db, phrase, E.user());
    const nom = `cle_sauvegarde_${String(db.cfg.database || 'PaieGestion').replace(/[^A-Za-z0-9_-]/g, '_')}_${r.empreinte.slice(0, 4)}.pem`;
    const f = await E.saveFile(nom, [{ name: 'Clé', extensions: ['pem'] }], r.clePrivee);
    return { empreinte: r.empreinte, fichier: f };
  });
  handle('backup:cleSupprimer', 'admin', () => require('./sauvegardeAuto').supprimerCle(db, E.user()));

  // ── Diagnostic de l'installation (administrateur) et paramètres à faire valider
  handle('diag:run', 'admin', () => diagnostic.executer(db));
  handle('params:aValider', 'export', async () => {
    const ent = await rapportsRepo.getEntreprise(db);
    return E.deliverPdf(await diagnostic.ficheValidation(db, ent), `Parametres_a_valider_${new Date().toISOString().slice(0, 10)}.pdf`);
  });

  handle('app:info', null, async () => {
    const c = db.cfg;
    return { version: E.version, server: `${c.server}${c.instance ? '\\' + c.instance : ':' + (c.port || 1433)}`, database: c.database, roles: repo.ROLES };
  });
}

module.exports = {
  DFA_A_ACTIVER, registerApi, makeNeed, PERMS };
