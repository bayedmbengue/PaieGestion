'use strict';
/**
 * Assistant de fin d'année : liste ordonnée des travaux à terminer avant d'ouvrir janvier.
 * Chaque étape : { code, titre, statut: 'ok' | 'afaire' | 'attention' | 'info', message, details?, page? }.
 *  - « afaire » empêche de considérer l'année comme terminée ; « attention » est un point à vérifier.
 * Rien n'est modifié ici : l'écran renvoie vers la page où l'on agit (paie, déclarations, comptabilité, paramètres).
 */
const NOMS_MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

const liste = (mois) => mois.map((m) => NOMS_MOIS[m - 1]).join(', ');

async function sur(fn, defaut) { try { return await fn(); } catch { return defaut; } }

async function bilan(db, annee, maintenant = new Date()) {
  const a = Number(annee);
  if (!(a >= 2000 && a <= 2100)) throw new Error('Année invalide.');
  const etapes = [];

  // 1. Les douze paies calculées, validées le cas échéant, clôturées
  const pers = await db.query(`SELECT p.Mois, p.Cloturee, (SELECT COUNT(*) FROM paie.BulletinPaie b WHERE b.PeriodeId = p.Id) AS Nb
    FROM paie.PeriodePaie p WHERE p.Annee = @a ORDER BY p.Mois`, { a });
  const parMois = new Map(pers.map((p) => [Number(p.Mois), p]));
  const absents = []; const nonCalcules = []; const ouverts = [];
  for (let m = 1; m <= 12; m++) {
    const p = parMois.get(m);
    if (!p) absents.push(m); else if (!Number(p.Nb)) nonCalcules.push(m); else if (!p.Cloturee) ouverts.push(m);
  }
  const reste = absents.length + nonCalcules.length + ouverts.length;
  etapes.push({
    code: 'PERIODES', titre: 'Paies de l\'année clôturées', page: 'paie', statut: reste ? 'afaire' : 'ok',
    message: reste ? `${12 - reste} mois sur 12 clôturés.` : 'Les douze mois sont calculés et clôturés.',
    details: [absents.length && `Jamais ouverts : ${liste(absents)}.`, nonCalcules.length && `Ouverts mais non calculés : ${liste(nonCalcules)}.`,
      ouverts.length && `Calculés, à valider et clôturer : ${liste(ouverts)}.`].filter(Boolean),
  });

  // 2. 13ème mois (si activé dans les paramètres)
  const t = await sur(() => require('./treizieme').lire((q, p) => db.query(q, p)), null);
  if (t && t.actif) {
    const n = (await db.query(`SELECT COUNT(*) AS n FROM paie.LigneBulletin l JOIN paie.Rubrique r ON r.Id = l.RubriqueId
      JOIN paie.BulletinPaie b ON b.Id = l.BulletinId JOIN paie.PeriodePaie p ON p.Id = b.PeriodeId
      WHERE r.Code = N'TREIZIEME' AND p.Annee = @a`, { a }))[0].n;
    etapes.push({
      code: 'TREIZIEME', titre: '13ème mois', page: 'paie', statut: Number(n) ? 'ok' : 'afaire',
      message: Number(n) ? `Versé à ${n} salarié(s).` : `Activé (paie de ${NOMS_MOIS[t.mois - 1]}) mais aucun bulletin de ${a} ne le contient : recalculez la paie de ${NOMS_MOIS[t.mois - 1]}.`,
    });
  } else {
    etapes.push({ code: 'TREIZIEME', titre: '13ème mois', page: 'params', statut: 'info', message: 'Non activé dans les paramètres : rien à faire si l\'entreprise ne le verse pas.' });
  }

  // 3. Quittances des versements d'impôts (état 1024)
  const vers = await sur(() => db.query(`SELECT Mois FROM paie.VersementFiscal WHERE Annee = @a AND Mois BETWEEN 1 AND 12
    AND DateVersement IS NOT NULL AND NumeroQuittance IS NOT NULL AND LEN(NumeroQuittance) > 0`, { a }), []);
  const saisis = new Set(vers.map((v) => Number(v.Mois)));
  const manquants = []; for (let m = 1; m <= 12; m++) if (!saisis.has(m)) manquants.push(m);
  etapes.push({
    code: 'VERSEMENTS', titre: 'Versements et quittances (état 1024)', page: 'declarations', statut: manquants.length ? 'afaire' : 'ok',
    message: manquants.length ? `${manquants.length} mois sans date de versement ou numéro de quittance.` : 'Les douze versements sont renseignés : l\'état 1024 peut être déposé.',
    details: manquants.length ? [`Mois à compléter : ${liste(manquants)} (Déclarations › État 1024 › Versements et quittances).`] : [],
  });

  // 4. Contrats à durée déterminée arrivés à échéance dans l'année, salarié toujours présent
  const cdd = await sur(() => db.query(`SELECT Matricule, Nom, Prenom, EcheanceContrat FROM paie.Employe
    WHERE Actif = 1 AND DateSortie IS NULL AND EcheanceContrat IS NOT NULL AND EcheanceContrat <= @fin ORDER BY EcheanceContrat`, { fin: `${a}-12-31` }), []);
  etapes.push({
    code: 'CONTRATS', titre: 'Contrats arrivés à échéance', page: 'employes', statut: cdd.length ? 'attention' : 'ok',
    message: cdd.length ? `${cdd.length} contrat(s) échu(s) au 31/12/${a} sans date de sortie : renouvelez le contrat ou faites le départ (solde de tout compte).` : 'Aucun contrat échu sans suite.',
    details: cdd.slice(0, 10).map((e) => `${e.Matricule} ${e.Nom} ${e.Prenom} — échéance ${new Date(e.EcheanceContrat).toISOString().slice(0, 10).split('-').reverse().join('/')}`),
  });

  // 5. Provision pour congés payés au 31 décembre (écriture d'inventaire)
  etapes.push({
    code: 'PROVISION', titre: 'Provision pour congés payés', page: 'compta', statut: 'info',
    message: `Éditez la provision au 31/12/${a} (Comptabilité › Provision congés payés) et transmettez le fichier au comptable.`,
  });

  // 6. Paramètres légaux de la nouvelle année
  const nv = Number(await sur(() => require('./repo').unverifiedCount(db), 0)) || 0;
  etapes.push({
    code: 'PARAMETRES', titre: `Paramètres légaux ${a + 1}`, page: 'params', statut: nv ? 'attention' : 'info',
    message: (nv ? `${nv} paramètre(s) ou tranche(s) non vérifié(s). ` : '')
      + `Avant la paie de janvier ${a + 1}, vérifiez la loi de finances ${a + 1} (barème IR, TRIMF), les plafonds IPRES et CSS et le SMIG.`,
  });

  // 7. Sauvegarde de fin d'exercice
  const s = await sur(() => require('./sauvegarde').rappel(db, maintenant), null);
  const recente = s && s.derniere && s.jours != null && s.jours < 1;
  etapes.push({
    code: 'SAUVEGARDE', titre: 'Sauvegarde de fin d\'année', page: 'params', statut: recente ? 'ok' : 'afaire',
    message: recente ? 'Une sauvegarde a été faite aujourd\'hui : conservez-la à part, c\'est l\'archive de l\'exercice.'
      : 'Faites une sauvegarde après la clôture de décembre et conservez-la à part (archive de l\'exercice).',
  });

  // 8. Ouverture de janvier
  const jan = (await db.query('SELECT Id, Cloturee FROM paie.PeriodePaie WHERE Annee = @a AND Mois = 1', { a: a + 1 }))[0];
  etapes.push({
    code: 'OUVERTURE', titre: `Ouverture de janvier ${a + 1}`, page: 'paie', statut: jan ? 'ok' : 'info',
    message: jan ? `La période de janvier ${a + 1} est ouverte.` : `Une fois les étapes ci-dessus terminées, ouvrez janvier ${a + 1} depuis la page Paie mensuelle.`,
  });

  const afaire = etapes.filter((e) => e.statut === 'afaire').length;
  const attention = etapes.filter((e) => e.statut === 'attention').length;
  return { annee: a, etapes, afaire, attention, termine: afaire === 0 };
}

module.exports = { bilan, NOMS_MOIS };
