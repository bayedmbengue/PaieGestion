'use strict';
/* Aide intégrée : fiches pratiques affichées par la page « Aide » et par le bouton « ? » de l'en-tête
   (qui ouvre la fiche de la page en cours). pages : identifiants des pages du menu concernées. */
const AIDE = [
  { id: 'demarrer', titre: 'Premiers pas', pages: ['accueil'], html: `
<p>La page d'accueil résume le mois en cours et liste, dans « À traiter », ce qui attend une action : paie à valider ou rejetée, congés à approuver, contrats et périodes d'essai qui arrivent à échéance, sauvegarde en retard.</p>
<ol><li>Renseignez l'entreprise (Paramètres › Entreprise) : nom, NINEA, numéros IPRES et CSS.</li>
<li>Vérifiez les paramètres légaux (Paramètres › Paramètres légaux) : un paramètre non vérifié est signalé partout.</li>
<li>Créez les employés (Employés › Nouvel employé) ou importez-les depuis Excel (Employés › Importer).</li>
<li>Affectez les rubriques récurrentes (primes, indemnités) dans la fiche de chaque employé.</li></ol>` },

  { id: 'employes', titre: 'Employés, contrats et ayants droit', pages: ['employes'], html: `
<p>La fiche employé porte l'état civil, le contrat, le salaire de base et les rubriques affectées. Les parts fiscales se calculent à partir de la situation familiale et du nombre d'enfants à charge de la fiche.</p>
<ul><li><b>Échéances</b> : renseignez la fin de période d'essai et, pour un CDD, l'échéance du contrat. L'accueil les signale 15 et 30 jours avant.</li>
<li><b>Ayants droit</b> (menu Actions de la ligne de l'employé) : conjoint(s) et enfants. Un écart avec le nombre d'enfants de la fiche est signalé.</li>
<li><b>Départ / solde de tout compte</b> (même menu) : calcule le solde de tout compte selon le motif, le reporte dans la paie et édite le certificat de travail.</li></ul>` },

  { id: 'paie', titre: 'Paie du mois : calcul, validation, clôture', pages: ['paie'], html: `
<ol><li><b>Ouvrir</b> le mois puis saisir les variables (heures supplémentaires, absences, primes exceptionnelles, acomptes).</li>
<li><b>Calculer</b> la paie. Les contrôles s'affichent aussitôt : un net négatif est bloquant ; un net nul ou un salaire sous le SMIG sont des alertes.</li>
<li><b>Valider</b> : si un utilisateur a le rôle Validateur, la paie doit être validée par une autre personne que celle qui l'a calculée. Un rejet indique un motif, visible par le gestionnaire. Tout nouveau calcul annule la validation.</li>
<li><b>Clôturer</b> : la période devient non modifiable (archive des bulletins). Seul un administrateur peut la rouvrir, avec un motif.</li></ol>
<p>Le bouton « Actions ▾ » de chaque ligne donne le bulletin, le détail et les opérations propres au salarié.</p>` },

  { id: 'rubriques', titre: 'Rubriques de paie', pages: ['rubriques'], html: `
<p>Une rubrique est un gain, une retenue ou une cotisation. Pour une rubrique en pourcentage, le <b>taux par défaut</b> est repris lors d'une affectation sans taux. Les rubriques légales (IPRES, CSS, IR, TRIMF, CFCE) sont calculées d'après les paramètres légaux et ne se modifient pas ici.</p>` },

  { id: 'conges', titre: 'Congés et absences', pages: ['conges'], html: `
<p>Les droits s'acquièrent chaque mois (paramètre CONGE_JOURS_PAR_MOIS), avec les jours supplémentaires d'ancienneté prévus par la convention.</p>
<ul><li>Une demande est saisie, puis approuvée ou refusée.</li>
<li><b>Allocation de congé</b> (bouton sur la ligne d'un congé annuel) : le calcul compare la moyenne des 12 derniers mois au salaire habituel maintenu et reporte le complément éventuel dans la paie.</li></ul>` },

  { id: 'declarations', titre: 'Déclarations et état 1024', pages: ['declarations'], html: `
<p>Les déclarations IR, TRIMF, CFCE, IPRES / CSS et IPM se produisent pour un mois ou une période, en PDF ou en CSV.</p>
<p><b>État 1024</b> (annuel, format DGID) : saisissez pour chaque mois la date de versement et le numéro de quittance (bouton « Versements et quittances… » de l'onglet État 1024), ainsi que les commissions et honoraires éventuels, puis éditez l'état.</p>` },

  { id: 'compta', titre: 'Comptabilité', pages: ['compta'], html: `
<ul><li>Les écritures de paie sont générées d'après les comptes paramétrés (Comptabilité › Comptes et paramètres).</li>
<li><b>Présentation</b> : détail par rubrique ; <b>regroupé par compte</b> (débit et crédit compensés, par section si l'analytique est cochée) ; <b>consolidé par numéro de compte</b> (une ligne par compte, triée, avec total débit, total crédit et solde). <b>Cumul</b> : de janvier au mois choisi.</li>
<li><b>Imprimer</b> : édite en PDF la présentation affichée, avec l'en-tête de l'entreprise et les zones « Établi par » et « Visa du comptable ».</li>
<li><b>Analytique</b> : les charges sont ventilées par service (code du département) ; l'export CSV ajoute une colonne « Section analytique ».</li>
<li><b>Provision congés</b> : à une date donnée (en général le 31 décembre), droits acquis non pris valorisés avec les charges, écriture 6611/4282 et 6641/4386 (comptes modifiables).</li></ul>` },

  { id: 'rapports', titre: 'Rapports', pages: ['rapports'], html: `
<p>Journal de paie, récapitulatif annuel, historique, cotisations, impôts, soldes de congés, prêts, écarts d'un mois à l'autre. Chaque rapport s'imprime en PDF ou s'exporte en CSV (ouvrable dans Excel).</p>` },

  { id: 'finannee', titre: 'Fin d\'année', pages: ['finannee'], html: `
<p>L'assistant liste ce qu'il reste à faire pour terminer l'exercice : douze paies clôturées, 13ème mois, quittances de l'état 1024, contrats échus, provision pour congés, paramètres légaux de l'année suivante, sauvegarde d'archive, puis ouverture de janvier. Chaque ligne mène à la page où l'on agit ; l'assistant ne modifie rien lui-même.</p>` },

  { id: 'sauvegardes', titre: 'Sauvegardes', pages: ['params'], html: `
<ul><li><b>Sauvegarde automatique</b> (Paramètres › Sauvegarde) : chaque jour à l'heure choisie, tant que le serveur PaieGestion tourne. Une sauvegarde manquée est rattrapée au démarrage ; un échec est signalé à l'accueil.</li>
<li><b>Copie hors du serveur</b> : dossier réseau ou disque externe. Avec une clé de chiffrement, la copie est chiffrée (.pgbk) : sans la clé privée et sa phrase secrète, elle est illisible.</li>
<li><b>Conservez la clé privée hors du serveur</b> (clé USB au coffre). Pour relire une copie : <code>node scripts\\dechiffrer-sauvegarde.js fichier.pgbk cle.pem</code>, puis restaurez le .bak obtenu.</li>
<li><b>Restauration</b> : l'application fournit le script à exécuter dans SSMS par l'administrateur SQL Server.</li></ul>` },

  { id: 'utilisateurs', titre: 'Utilisateurs et rôles', pages: ['params'], html: `
<ul><li><b>Administrateur</b> : tout, y compris paramètres, utilisateurs et réouverture de période.</li>
<li><b>Gestionnaire de paie</b> : employés, variables, calcul et clôture.</li>
<li><b>Validateur</b> : consulte et valide ou rejette la paie ; ne la calcule pas.</li>
<li><b>Comptable</b> : écritures, déclarations et exports. <b>Lecteur</b> : consultation seule.</li></ul>
<p>Après 5 mots de passe erronés, le compte est bloqué 15 minutes. Chaque modification est tracée dans le journal d'audit, avec la valeur avant et après.</p>` },

  { id: 'import', titre: 'Importation depuis Excel', pages: ['employes', 'rubriques'], html: `
<p>Bouton « Importer » des pages Employés et Rubriques de paie (affectations, variables du mois) : téléchargez le modèle, remplissez-le, puis importez. L'application contrôle chaque ligne avant d'enregistrer et affiche un aperçu : les lignes en erreur sont listées avec la raison et ne sont pas importées.</p>` },

  { id: 'depannage', titre: 'En cas de problème', pages: [], html: `
<ul><li><b>L'ancien affichage persiste après une mise à jour</b> : rechargez la page avec Ctrl+F5.</li>
<li><b>« Les tables de la paie sont absentes »</b> : le script PaieGestion_schema.sql n'a pas été exécuté sur cette base.</li>
<li><b>Une mise à jour de la base est demandée</b> : Paramètres › Diagnostic indique le script SQL à exécuter.</li>
<li><b>Une erreur inattendue</b> : elle est enregistrée dans le journal du jour (dossier PaieGestion\\journaux de ProgramData) ; transmettez ce fichier avec la description de l'opération.</li></ul>` },
];
