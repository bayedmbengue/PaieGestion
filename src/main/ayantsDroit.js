'use strict';
/** Ayants droit d'un salarié (conjoint, enfants) : identité et date de naissance, à charge ou non. */
const LIENS = ['CONJOINT', 'ENFANT', 'AUTRE'];

async function lister(db, employeId) {
  const rows = await db.query(`SELECT Id, EmployeId, Lien, Nom, Prenom, Sexe, DateNaissance, ACharge, Commentaire FROM paie.AyantDroit
    WHERE EmployeId = @e ORDER BY CASE Lien WHEN N'CONJOINT' THEN 0 WHEN N'ENFANT' THEN 1 ELSE 2 END, DateNaissance`, { e: employeId });
  const emp = (await db.query('SELECT NombreEnfants, SituationFamiliale FROM paie.Employe WHERE Id = @e', { e: employeId }))[0] || {};
  const enfantsACharge = rows.filter((r) => r.Lien === 'ENFANT' && r.ACharge).length;
  const ecart = rows.length && Number(emp.NombreEnfants || 0) !== enfantsACharge
    ? `La fiche indique ${Number(emp.NombreEnfants || 0)} enfant(s) à charge, la liste en compte ${enfantsACharge} : les parts fiscales dépendent du nombre de la fiche.` : null;
  return { ayants: rows, enfantsACharge, nombreEnfantsFiche: Number(emp.NombreEnfants || 0), ecart };
}

async function enregistrer(db, d, user) {
  const repo = require('./repo');
  const lien = String(d.Lien || '');
  if (!LIENS.includes(lien)) throw new Error('Lien de parenté invalide.');
  const nom = String(d.Nom || '').trim().slice(0, 100); const prenom = String(d.Prenom || '').trim().slice(0, 100);
  if (!nom || !prenom) throw new Error('Le nom et le prénom sont obligatoires.');
  const naissance = d.DateNaissance ? String(d.DateNaissance).slice(0, 10) : null;
  if (naissance && !/^\d{4}-\d{2}-\d{2}$/.test(naissance)) throw new Error('Date de naissance invalide.');
  if (naissance && naissance > new Date().toISOString().slice(0, 10)) throw new Error('La date de naissance est dans le futur.');
  const p = { e: Number(d.EmployeId), l: lien, n: nom, pr: prenom, s: d.Sexe === 'M' || d.Sexe === 'F' ? d.Sexe : null, dn: naissance,
    c: d.ACharge === false || d.ACharge === 0 || d.ACharge === '0' ? 0 : 1, co: String(d.Commentaire || '').trim().slice(0, 200) || null };
  if (!p.e) throw new Error('Salarié manquant.');
  if (d.Id) {
    await db.query(`UPDATE paie.AyantDroit SET Lien=@l, Nom=@n, Prenom=@pr, Sexe=@s, DateNaissance=CAST(@dn AS DATE), ACharge=@c, Commentaire=@co
      WHERE Id=@id AND EmployeId=@e`, { ...p, id: Number(d.Id) });
  } else {
    await db.query(`INSERT INTO paie.AyantDroit (EmployeId, Lien, Nom, Prenom, Sexe, DateNaissance, ACharge, Commentaire)
      VALUES (@e, @l, @n, @pr, @s, CAST(@dn AS DATE), @c, @co)`, p);
  }
  await repo.audit(db, user, d.Id ? 'MODIFICATION' : 'CREATION', 'AyantDroit', d.Id ? Number(d.Id) : null, `salarié ${p.e} : ${lien.toLowerCase()} ${prenom} ${nom}`);
  return lister(db, p.e);
}

async function supprimer(db, id, user) {
  const repo = require('./repo');
  const r = (await db.query('SELECT EmployeId, Prenom, Nom FROM paie.AyantDroit WHERE Id = @id', { id }))[0];
  if (!r) throw new Error('Ayant droit introuvable.');
  await db.query('DELETE FROM paie.AyantDroit WHERE Id = @id', { id });
  await repo.audit(db, user, 'SUPPRESSION', 'AyantDroit', id, `salarié ${r.EmployeId} : ${r.Prenom} ${r.Nom}`);
  return lister(db, r.EmployeId);
}

/** Échéances à venir : fin de CDD dans 30 jours, fin d'essai dans 15 jours (pour l'accueil). */
async function echeances(db, aujourdhui = new Date().toISOString().slice(0, 10)) {
  return db.query(`SELECT Id, Matricule, Nom, Prenom, EcheanceContrat, FinEssai FROM paie.Employe
    WHERE Actif = 1 AND DateSortie IS NULL AND (
      (EcheanceContrat IS NOT NULL AND EcheanceContrat BETWEEN CAST(@d AS DATE) AND DATEADD(DAY, 30, CAST(@d AS DATE)))
      OR (FinEssai IS NOT NULL AND FinEssai BETWEEN CAST(@d AS DATE) AND DATEADD(DAY, 15, CAST(@d AS DATE))))
    ORDER BY COALESCE(FinEssai, EcheanceContrat)`, { d: aujourdhui });
}

module.exports = { lister, enregistrer, supprimer, echeances, LIENS };
