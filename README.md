# PaieGestion Desktop — gestion de la paie (Sénégal)

Application Windows hors ligne : **Electron + SQL Server**, même technologie que ImmoGestion.
Aucun logiciel supplémentaire à installer si ImmoGestion fonctionne déjà chez vous (Node.js).

## 1. Préparer SQL Server (une seule fois)
1. Le script `PaieGestion_schema.sql` doit avoir été exécuté sur la base `PaieGestion` (c'est fait chez vous).
2. L'application n'utilise **pas** l'authentification Windows de SSMS. Il faut un compte SQL :
   * SSMS → clic droit sur le serveur → Propriétés → Sécurité → **« Mode d'authentification SQL Server et Windows »** → redémarrer le service SQL Server.
   * Gestionnaire de configuration SQL Server → Protocoles → **TCP/IP activé** (port 1433).
   * Modifiez le mot de passe dans `Creer_compte_SQL.sql`, puis exécutez-le dans SSMS : il crée le compte `paie_app`.

## 2. Lancer
```
npm install      # si le dossier node_modules n'est pas présent (ou copiez celui d'ImmoGestion)
npm start
```
1er lancement : écran de connexion SQL (serveur `DELL-PMBENGUE` ou `localhost`, base `PaieGestion`, compte `paie_app`) ;
puis création du compte administrateur de l'application.

## 2 bis. Lancer SANS Electron (si Windows bloque electron.exe)
Certains postes (Smart App Control, AppLocker, stratégie d'entreprise) empêchent de lancer `electron.exe`. Dans ce cas :
```
npm run web            # ou double-clic sur Lancer_PaieGestion_Web.bat
```
Un petit serveur local démarre et l'application s'ouvre dans une fenêtre Edge/Chrome « application » (sans barre d'adresse). Aucun réglage de sécurité de Windows n'est modifié : seuls `node.exe` et Microsoft Edge sont utilisés.
* Le serveur n'écoute que sur 127.0.0.1, avec un jeton secret différent à chaque lancement (cookie HttpOnly, SameSite=Strict) ; il s'arrête tout seul quand la fenêtre est fermée.
* **Bulletins** : bouton PDF → fenêtre d'impression du navigateur → choisir « Enregistrer au format PDF ». **Exports CSV** : fichiers placés dans le dossier Téléchargements.
* Le mot de passe SQL est protégé par Windows (DPAPI, lié à votre session) ; s'il ne peut pas l'être, il est redemandé à chaque lancement (jamais écrit en clair).

## 3. Utiliser
* **Employés** : fiche complète, contrat, primes fixes.
* **Paie mensuelle** : choisir le mois → *Variables du mois* (heures sup., absences…) → *Calculer la paie* → *Détail* / *PDF* par employé ou tous → *Clôturer*.
* **Paramètres** : taux et plafonds IPRES/CSS/CFCE, barème IR, barème TRIMF, entreprise, utilisateurs (admin).
  Toute valeur marquée « non vérifiée » déclenche un avertissement au calcul.

Rôles : Administrateur (tout) · Gestionnaire de paie (employés, paie) · Comptable (lecture + exports) · Lecture seule.

## 4. Installeur Windows
```
npm run dist     # → dist/PaieGestion Setup 1.0.0.exe (fonctionne sans internet)
```

## 5. Mise à jour du 22/11 : parts IR/TRIMF et IPM
* Une colonne `ConjointTravaille` est ajoutée à la table des employés. Si l'application n'a pas le droit de la créer, elle affiche la ligne SQL à exécuter dans SSMS :
  `ALTER TABLE paie.Employe ADD ConjointTravaille BIT NOT NULL CONSTRAINT DF_Employe_ConjointTravaille DEFAULT 0;`
* IPM : 5 % salarié (plafonné à 12 500 FCFA/mois) / 6 % employeur (plafonné à 15 000), paramètres `IPM_*`.
* Calcul recoupé avec un bulletin de référence (octobre 2026, cadre marié, 2 enfants, conjoint sans revenus) : tous les montants sont retrouvés au franc près (test automatique). Règles confirmées : IPRES cadre sur tout le salaire jusqu'à 1 296 000 ; IR calculé sur le brut imposable annualisé, sans déduction des cotisations ; TRIMF doublée si le conjoint ne travaille pas ; CFCE sur le brut imposable.
* Base de toutes les retenues (IPRES, IPM, CSS), de la CFCE et de la TRIMF = **brut imposable** (salaire total − exonérations). Transport exonéré jusqu'à 26 000 FCFA/mois (paramètre `EXO_PRIME_TRANS`), l'excédent est imposable.
* Onglet **Paramètres > Rubriques de paie** : créer vos primes (sursalaire, prime de responsabilité…), dire si elles sont imposables, et fixer un plafond d'exonération mensuel.

## 6. Modules congés/absences, comptabilité, catégories (mise à jour du 23/11)
**Avant de relancer** : exécutez UNE FOIS `sql/migration_02.sql` dans SSMS (base PaieGestion sélectionnée). Il ajoute les tables et colonnes nécessaires ; sans danger si relancé.
* **Congés et absences** : demandes (en attente / approuvé / refusé), soldes de congés payés (acquis par mois de service, reprise de solde), types de congé (rémunéré ou non). Une absence **non rémunérée approuvée** est retenue automatiquement sur la paie (salaire de base ÷ 30 × jours) et réduit le brut. Le solde de congés figure sur le bulletin.
* **Comptabilité** : écriture de paie du mois (équilibrée) exportable en CSV, montants à reverser par organisme (IPRES, CSS, IPM, IR, TRIMF, CFCE), ordre de virement CSV, plan comptable et compte de chaque rubrique modifiables. Comptes SYSCOHADA proposés : à faire valider par votre comptable.
* **Catégories et classes professionnelles** (Paramètres) : listes modifiables, choisies dans la fiche employé et imprimées sur le bulletin ; salaire minimum facultatif par catégorie (avertissement si dépassé par le bas).
* Paramètres à confirmer : `CONGE_JOURS_PAR_MOIS` (2 jours ouvrables par mois) et `ABSENCE_DIVISEUR` (30).

## 7. Points d'attention
* **Valeurs légales indicatives** (`Verifie = 0`) et **méthode de calcul de l'IR indicative** : à faire valider par un comptable / la DGID avant tout usage réel.
* **TRIMF** : barème annuel du support de cours IR/CFCE/TRIMF (900 → 36 000 FCFA/an) chargé automatiquement, retenu par douzième. La règle d'articulation avec l'IR est le paramètre `TRIMF_REGLE` (à confirmer). **CFCE** : 3 % des éléments imposables. **IR** : abattement 30 % plafonné à 900 000 FCFA/an, barème à 7 tranches, puis réduction d'impôt pour charges de famille (parts calculées automatiquement : tableau p. 31 du support de cours). Les pourcentages et minimum/maximum de cette réduction (paramètres `RED_FAM_*`) sont à CONFIRMER : seuls 2, 2,5 et 5 parts ont pu être recoupés.
* Pas encore géré : prêts/avances (tables prêtes), prorata du salaire du mois de départ, déclarations IPRES/CSS au format officiel.
* Cette application a été testée (`npm test`, 57 tests : calculs, mots de passe, bulletin, flux de calcul avec base simulée) mais **pas contre un vrai SQL Server ni dans la fenêtre Electron** : validez-la sur votre poste et signalez toute erreur.

## 8. Mise à jour du 25/11 : cumul annuel de l'IR et de la TRIMF, régularisation de départ
**Avant de relancer** : exécutez UNE FOIS `sql/migration_04.sql` dans SSMS (l'application tente de le faire seule au démarrage). Il ajoute deux colonnes aux bulletins (`BrutImposable`, `BrutCfceTrimf`) et le paramètre `IR_SORTIE_MODE`.
* **IR et TRIMF sont des impôts annuels** retenus par acomptes mensuels. La retenue du mois = impôt dû sur le **cumul de l'année** − retenues déjà effectuées. Le cumul retenu ne dépasse donc jamais l'impôt dû (retenue plafonnée à 0 en cours d'année).
* Salaire constant : mêmes montants qu'avant (le bulletin de référence d'octobre reste exact au franc près).
* **Décembre** : régularisation annuelle sur le revenu réellement perçu dans l'année (comme pour un départ). Le total retenu devient exactement l'impôt annuel dû ; un trop-perçu est remboursé (retenue négative, ligne « régularisation annuelle »). Exemple : agent arrivé le 01/11, 2 mois payés → décembre rembourse la différence. Pour un agent présent toute l'année, le résultat est le même qu'avec l'annualisation. `IR_SORTIE_MODE` = 2 désactive ce calcul sur revenu réel.
* **Départ en cours d'année** (date de sortie dans le mois calculé) : régularisation de fin de contrat sur le dernier bulletin. Paramètre `IR_SORTIE_MODE` : 1 = IR calculé sur le revenu réellement perçu dans l'année (défaut) ; 2 = revenu moyen annualisé au prorata des mois. **À confirmer avec votre comptable / la DGID.**
* **TRIMF** : montant annuel (selon la tranche du revenu annualisé) dû au prorata des mois travaillés ; un changement de tranche en cours d'année est rattrapé automatiquement.
* Les bulletins d'avant la migration n'ont pas les nouvelles colonnes : leur brut sert de valeur de repli (écart possible si une prime exonérée y figurait).
* Seuls les bulletins des mois précédents de la même année sont cumulés : calculez les mois dans l'ordre. Employé venant d'un autre employeur dans l'année : ses revenus et retenues antérieurs ne sont pas connus de l'application.

## 9. Mise à jour : prêts échelonnés, base de retenue, déclarations sur salaires
**Avant de relancer** : exécutez UNE FOIS `sql/migration_05.sql` dans SSMS (l'application tente de le faire seule au démarrage).
* **Remboursement de prêt** : dans « Rubriques de paie » > « Affectations aux employés », choisissez la rubrique « Remboursement prêt » (rubrique marquée « Remboursement échelonné »), saisissez le **montant du prêt** et la **durée en mois** : la mensualité est calculée et retenue chaque mois, à partir du mois de la date de début, avec le reliquat d'arrondi sur la dernière échéance. La date de fin est calculée automatiquement ; la ligne du bulletin affiche « (n/durée) ». Toute autre retenue peut aussi être marquée « échelonnée » dans le catalogue.
* **Base de la retenue** (catalogue des rubriques, type Retenue) : « net après impôt » (défaut : déduite du net à payer) ou « brut imposable » (déduite avant l'impôt : elle réduit la base de calcul de l'IR ; les cotisations sociales, la CFCE et la TRIMF ne sont pas modifiées). **À faire confirmer par votre comptable.**
* **Déclarations** (nouvelle page) : Impôt sur le revenu, TRIMF, CFCE, IPRES & CSS, IPM (mensuelles ou sur une plage de mois) et État 1024 (annuel). Chaque état s'affiche à l'écran et s'exporte en CSV et en PDF, avec le récapitulatif par organisme pour IPRES/CSS. L'**État 1024** est un état de travail (récapitulatif annuel par salarié) : la mise en forme officielle de la DGID (imprimé ou télé-procédure) est à vérifier avant dépôt.

## 9. Jours travaillés (proratisation des rubriques)
Exécutez `sql/migration_07.sql` (ou laissez l'application le faire au démarrage).
* Chaque **gain** a la case « Proratisée selon les jours travaillés ». La migration la coche pour tous les gains existants **sauf** logement, congé, retraite, prime incitative et prime de performance ; le salaire de base est toujours proratisé.
* **Paie → Variables du mois → Jours travaillés** : saisissez, pour un employé qui n'a pas travaillé tout le mois, ses jours (0 à 31, demi-journées acceptées). Sans saisie, le mois est complet.
* Montant du bulletin = montant plein × jours travaillés / 26 (paramètre `JOURS_REFERENCE_MOIS`). Sur le bulletin : colonne Base = montant plein, colonne Taux = jours travaillés, colonne Gain = montant proratisé. Exemple : 122 959 × 18 / 26 = 85 125.
* L'IR, les cotisations, la CFCE et la TRIMF sont calculés sur les montants proratisés. Ne pas cumuler avec une « absence non rémunérée » du module Congés pour les mêmes jours (double déduction).
* Les montants plafonnés d'exonération (ex. transport) ne sont pas proratisés ; un gain déjà inférieur au plafond reste donc entièrement exonéré.

## 10. Fiabilisation (phase 1)
Exécutez `sql/migration_08.sql` (ou laissez l'application le faire au démarrage si le compte SQL en a le droit).
* **Bulletins figés à la clôture** : à chaque clôture, chaque bulletin est enregistré tel qu'il est imprimé, avec son empreinte SHA-256 (table `paie.ArchiveBulletin`). Les PDF d'une période clôturée sont produits à partir de cette copie : modifier ensuite une fiche employé, l'entreprise ou un paramètre ne change plus un bulletin clôturé. Une copie modifiée directement dans la base est refusée. Après une réouverture, la nouvelle clôture crée une version 2 ; la version 1 est conservée.
* **Sauvegarde** (Paramètres > Sauvegarde, administrateur) : sauvegarde complète vérifiée, automatique à chaque clôture et à la demande. Le dossier est un dossier de l'ordinateur où tourne SQL Server. Le compte de l'application a besoin du rôle `db_backupoperator` :
  `USE PaieGestion; ALTER ROLE db_backupoperator ADD MEMBER paie_app;` (déjà inclus dans `Creer_compte_SQL.sql`). La restauration se fait dans SSMS : le bouton « Restaurer… » fournit le script. Un rappel s'affiche sur l'accueil après 7 jours sans sauvegarde.
* **Connexions** : blocage de 15 minutes après 5 mots de passe incorrects en 15 minutes (compté dans le journal d'audit, donc valable sur tous les postes) ; « Débloquer » dans Paramètres > Utilisateurs. Mots de passe : 8 caractères, au moins une lettre et un chiffre, sans l'identifiant. Le mot de passe donné par un administrateur est provisoire et doit être changé à la connexion suivante. Chacun change le sien en cliquant sur son nom en haut à droite. Session fermée après 30 minutes sans action.
* **Journal d'audit** (Paramètres > Journal d'audit, administrateur) : recherche par dates, utilisateur, action et texte ; export CSV.
* **Diagnostic** (Paramètres > Diagnostic, administrateur) : contrôles en lecture seule sur la vraie base (droits du compte SQL, mise à jour du schéma, paramètres non vérifiés, intégrité des bulletins archivés, dernière sauvegarde, cohérence des bulletins, employés sans contrat ou sans numéro IPRES/CSS, nombre d'administrateurs). À lancer après chaque mise à jour.
* **Paramètres à faire valider** : bouton « Fiche à faire valider (PDF) » dans les onglets de paramètres légaux. La fiche liste les valeurs en vigueur non vérifiées avec une colonne pour la valeur confirmée et le visa du comptable.

## 11. Version 1.1.0 : compléments de paie (phase 2, premier lot)
Exécutez `sql/migration_09.sql` (ou laissez l'application le faire au démarrage si le compte SQL en a le droit).
* **Historique des contrats** : quand le salaire, le type de contrat, la catégorie ou la classe change, la fiche demande s'il s'agit d'un **avenant** (date d'effet + motif : l'ancien contrat se termine la veille, le nouveau commence à cette date) ou de la **correction** d'une erreur de saisie (modification sur place). Chaque mois est payé avec le contrat en vigueur le dernier jour du mois. L'historique s'affiche dans la fiche.
* **Rappel de salaire** : après un avenant dont la date d'effet tombe sur des mois déjà clôturés, PaieGestion calcule pour chaque mois : salaire de base réellement payé × (nouveau ÷ ancien − 1), puis l'ajoute aux variables du mois ouvert (rubrique « Rappel de salaire », imposable et soumise à cotisations). Les primes en % du salaire de base ne sont pas reprises.
* **Heures supplémentaires en heures** : rubriques HS_15, HS_40, HS_60 et HS_100 (catalogue des rubriques). Dans les variables du mois, on saisit un nombre d'heures ; montant = heures × taux horaire × (1 + majoration), taux horaire = salaire de base ÷ heures mensuelles du contrat (173,33 h). **Les majorations sont à confirmer avec votre comptable et votre convention collective** (modifiables dans le catalogue).
* **Acomptes** (Paie mensuelle > Acomptes) : saisie de l'avance versée, reçu PDF à faire signer, retenue automatique sur le bulletin du mois (« Acompte versé le … »).
* **Du net au brut** (page Employés) : salaire de base qui donne un net souhaité, avec les taux et barèmes en vigueur.
* **Import Excel ou CSV** : employés (page Employés > Importer) et variables du mois (Variables du mois > Importer depuis Excel). Modèle à télécharger ; chaque ligne est contrôlée et le résultat affiché avant tout enregistrement. Formats : .xlsx (première feuille) ou .csv ; pas l'ancien .xls.

## 12. Version 1.2.0 : conventions collectives

Au démarrage, PaieGestion applique la migration `sql/migration_10.sql` (sinon : l'exécuter une fois dans SSMS, base PaieGestion sélectionnée).

1. **Paramètres > Convention collective** : choisissez la convention de votre secteur (ex. *Systèmes Financiers Décentralisés* pour la microfinance) et cochez « Calculer automatiquement la prime d'ancienneté ».
2. **Fiche de chaque employé** : la catégorie du contrat doit être une catégorie de la grille (`SFD-I.1` à `SFD-VII.3`). Renseignez la *date d'ancienneté* si une ancienneté antérieure est reprise.
3. **Rubriques affectées** : retirez la prime d'ancienneté saisie à la main (elle est ignorée quand le calcul est automatique ; le Diagnostic la signale).
4. **Faites vérifier les règles** par votre comptable, puis cliquez « Marquer vérifiée ». Les règles non vérifiées figurent dans la fiche « Paramètres à faire valider ».

Calcul : prime = salaire de la grille de la catégorie (en vigueur le mois de paie) × taux. Taux SFD depuis le 1er janvier 2023 (avenant du 15 mars 2023) : 2 % après 2 ans, +1 point par an jusqu'à 7 ans, +2 points par an dès la 8e année, +3 points par an dès la 15e (7 % à 7 ans, 13 % à 10 ans, 24 % à 15 ans, 39 % à 20 ans). Avant 2023 : +1 point par an, plafonné à 30 ans.

Une nouvelle grille ou une nouvelle version de règle prend effet à une date donnée ; les mois antérieurs ne changent pas.

### Version 1.2.1
- Migration `sql/migration_11.sql` (appliquée au démarrage) : base de calcul de la prime d'ancienneté choisie par l'entreprise, pour toutes les périodes (Paramètres > Convention collective). Pour la convention SFD, elle est réglée sur le **salaire de base**.
- Paie mensuelle : « Calculer pour… » et « Recalculer » sur chaque ligne.

## 13. Version 1.3.0 : 13ème mois

Migration `sql/migration_12.sql` (appliquée au démarrage) : rubrique « 13ème mois » (gain imposable, soumis à cotisations, compte 6612) et paramètres de l'entreprise.

Paramètres > 13ème mois : activer, choisir le mois de versement (décembre par défaut) et le montant :
- **somme des rubriques** cochées, telles qu'affectées à chaque agent le mois du versement (salaire de base du contrat, prime d'ancienneté, indemnités…) ;
- ou **forfait** identique pour tous ;
- option **au prorata** du temps de présence dans l'année (au jour près) pour les agents embauchés en cours d'année.

Forfait propre à un agent : lui affecter la rubrique « 13ème mois » avec le montant (fiche, Rubriques de paie ou Variables du mois). Hors du mois de versement, la rubrique n'est jamais payée. Le montant entre dans le brut imposable du mois : l'IR de décembre (régularisation annuelle) et les cotisations en tiennent compte.

## 14. Version 1.4.0 : imports et maquettes

Trois imports (fichier Excel .xlsx ou CSV « ; »), chacun avec sa maquette téléchargeable et une analyse avant enregistrement :

| Import | Où | Colonnes obligatoires |
|---|---|---|
| Employés | Employés > Importer | Matricule, Nom, Prénom, Date d'embauche, Salaire de base |
| Variables du mois (période ouverte) | Paie mensuelle > Variables > Importer | Matricule ; Rubrique + Heures ou Montant, ou Jours travaillés ; Période (MM/AAAA) facultative |
| Rubriques affectées sur une période | Rubriques de paie > Affectations > Importer | Matricule, Rubrique, Date de début (+ Montant mensuel, Taux %, ou Montant du prêt et Durée) |

## 15. Version 1.5.0 : montants des rubriques par agent

Rubriques de paie > **Montants par agent** : un agent par ligne, une rubrique par colonne (montant mensuel, ou taux pour une rubrique en %).
- Modification directe dans le tableau, avec une **date d'effet** (par défaut le 1er jour de la période ouverte). Une affectation commencée avant est clôturée la veille et une nouvelle commence à la date d'effet : l'historique est conservé. Case vidée = rubrique retirée.
- **Exporter vers Excel** : fichier CSV pré-rempli avec les montants en vigueur. On le modifie dans Excel puis **Importer** : case vide = inchangé, 0 = retirer ; seuls les montants qui changent sont listés et appliqués.
- Rubriques en heures et prêts échelonnés : hors tableau (variables du mois, affectations).

## 16. Version 1.6.0 : employés exclus d'un mois de paie

Migration `sql/migration_13.sql` (appliquée au démarrage). Paie mensuelle > **Exclus du mois…** : un ou plusieurs employés, avec un motif (suspension du contrat, congé sans solde…), ne perçoivent pas de salaire ce mois-là ; aucun bulletin n'est calculé et un bulletin déjà calculé est supprimé. L'employé reste actif et revient le mois suivant. « Réintégrer » annule l'exclusion (puis « Recalculer »). Seule la période ouverte se modifie ; l'IR en cumul tient compte de ce mois sans revenu.

## 17. Version 1.7.0 : sécurité (HTTPS, double authentification), contrôles et prêts

Migration `sql/migration_14.sql` (appliquée au démarrage) : remboursements de prêts, colonnes de double authentification.

### Double authentification
- **Retirée** (décembre 2026, à la demande de l'administrateur) : la connexion se fait par identifiant et mot de passe seuls. Les codes déjà activés sur un téléphone ne sont plus demandés.
- Le code est conservé : pour la rétablir, passer `DEUX_FACTEURS` à `true` dans `src/main/api.js` et remettre les boutons de l'interface.

### Mode réseau HTTPS (plusieurs postes)
- Sur le serveur : `node server.js --reseau` (port 8443 ; `--port 9443` pour un autre). Les adresses à ouvrir depuis les postes s'affichent (`https://NOM-DU-SERVEUR:8443/`). Ouvrir le port dans le pare-feu Windows.
- Chaque navigateur a sa propre session ; cookie `Secure`, HSTS ; noms d'hôte contrôlés ; la connexion SQL ne se configure que sur le serveur ou par un administrateur.
- Certificat : celui de votre organisation dans `%PROGRAMDATA%\PaieGestion\reseau.json` (`{"certificat": "C:\\...\\paie.pfx", "motDePasse": "...", "noms": ["paie.mon-sfd.sn"]}`) ; sinon un certificat auto-signé est créé au premier lancement, avec un fichier `.cer` à installer sur les postes (Autorités de certification racines de confiance) pour supprimer l'avertissement.
- Le mode poste (`node server.js` sans option) reste inchangé : 127.0.0.1 seulement, jeton de lancement.

### Contrôles et états
- Rapports > **Comparaison M-1** (et bouton « Écarts M-1 » de la paie) ; la clôture rappelle le nombre d'écarts.
- Rapports > **Par rubrique** ; bulletins avec **cumuls de l'année**.
- Prêts : **Échéancier** (Rubriques de paie > Affectations), **remboursement anticipé**, **solde**. La mensualité suit le reste dû.

## 18. Taux par défaut des rubriques en pourcentage

Migration `sql/migration_15.sql` (appliquée au démarrage). Dans le catalogue des rubriques, une rubrique « Pourcentage du salaire de base » porte un **taux** : il est proposé à chaque affectation (et repris à l'import quand la colonne « Taux (%) » est vide), puis reste modifiable agent par agent. Changer ce taux ne modifie pas les affectations déjà enregistrées.

## 19. Comptabilité regroupée par compte et état 1024 (DGID)

Migration `sql/migration_16.sql` (appliquée au démarrage).

### Écritures regroupées par compte
Comptabilité > Écritures de paie : « Présentation » = détail par rubrique ou **regroupé par compte** (une ligne par compte, débit et crédit compensés, rubriques regroupées indiquées) ; « Période » = le mois ou le **cumul depuis janvier**. L'export CSV suit le choix affiché.

### État 1024
Déclarations > État 1024 : au format de l'imprimé de la DGID.
- **En-tête** : effectifs sénégalais et étrangers (hommes, femmes), salaires versés et CFCE par nationalité, commissions et honoraires (art. 185 CGI, saisis).
- **Versements effectués** : pour chaque mois, IR, TRIMF et CFCE des bulletins, montant global ; date du versement, n° de quittance et observations saisis avec « Versements et quittances… » ; ligne d'ajustement saisie.
- **Une ligne par salarié** : matricule, type et n° de pièce, civilité, prénom, nom, adresse, nationalité (S/E), sexe, situation, enfants, épouses, parts, mois travaillés, salaire annuel (brut imposable hors avantages en nature), avantages en nature (rubrique AVANTAGE_NAT ou compte 6617), total brut imposable, IR, TRIMF, CFCE, indemnités pour frais d'emploi (part non imposable du brut).
- Fiche employé : nationalité, type de pièce d'identité, nombre d'épouses (aussi dans l'import des employés).
- Un avertissement s'affiche si les totaux par salarié et par mois ne concordent pas.

## 20. Contrôles, journal technique et sauvegarde automatique

Migration `sql/migration_17.sql` (paramètre légal SMIG_MENSUEL, 64 223 FCFA, à vérifier).

- **Contrôles de la paie** (écran Paie mensuelle) : net à payer négatif = **bloquant** (clôture refusée) ; net nul et salaire de base inférieur au SMIG = alertes.
- **Journal technique** : `%PROGRAMDATA%\PaieGestion\journaux\paiegestion-AAAA-MM-JJ.log` (démarrage, arrêt, erreurs, sauvegardes), conservé 30 jours. Aucune donnée de paie n'y est écrite.
- **Sauvegarde automatique** (Paramètres > Sauvegarde) : chaque jour à l'heure choisie si PaieGestion est ouvert, sinon dès son prochain démarrage ; copie dans un second dossier (disque externe, partage) ; conservation réglable (3 copies gardées au moins) ; échec signalé dans « À traiter » à l'accueil.
- **Chiffrement des copies** : « Créer la clé de chiffrement » télécharge un fichier de clé protégé par une phrase secrète (12 caractères au moins). Le serveur ne garde que la clé publique. Restauration d'une copie chiffrée :
  `node scripts\dechiffrer-sauvegarde.js "copie.pgbk" "cle_sauvegarde_….pem"` puis restauration du `.bak` obtenu comme d'habitude.
  Sans le fichier de clé ET la phrase, les copies chiffrées sont illisibles.

## 21. Validation de la paie (séparation des tâches) et audit avant / après

Migration `sql/migration_18.sql`.

- **Rôle « Validateur de la paie »** (DAF, DG) : consulte et valide, ne saisit ni ne calcule. Dès qu'un utilisateur Validateur **actif** existe, la validation devient **obligatoire** : la clôture et l'export de l'ordre de virement sont refusés tant que la paie n'est pas validée.
- La personne qui a fait le **dernier calcul ne peut pas valider** (un administrateur peut valider la paie calculée par un autre).
- Un nouveau calcul **annule** la validation (tracé). Le validateur peut **rejeter** avec un motif, affiché à l'écran Paie et sur l'accueil jusqu'au recalcul.
- **Journal d'audit avant / après** : pour les fiches employés (banque, compte, salaire, contrat…), les affectations de rubriques, les rubriques, les paramètres légaux et barèmes, l'activation des utilisateurs, seuls les champs modifiés sont tracés (« Banque : CBAO → SGBS »).

## 22. Congés payés et fin de contrat

Migration `sql/migration_19.sql` (rubriques variables de congé et de fin de contrat ; paramètre FIN_CDD_PCT = 7 %, à vérifier).
Les taux viennent des règles de la **convention collective** (Paramètres > Convention collective : CONGE, PREAVIS, LICENCIEMENT, RETRAITE, DECES) et des paramètres légaux : ils s'adaptent sans changer le programme (nouveau Code du travail, loi n° 2026-18).

- **Soldes de congés** : les jours supplémentaires d'ancienneté de la convention (SFD : +1 j après 10 ans, +2 après 15…) sont acquis à chaque anniversaire.
- **Allocation de congé** (Congés > bouton « Allocation… » sur un congé annuel approuvé) : salaire moyen des 12 derniers bulletins × jours / 24 ; le salaire habituel étant maintenu, seul le **complément** est ajouté à la paie (rubrique COMPL_CONGE).
- **Départ** (Employés > Actions > « Départ / solde de tout compte… ») : indemnité compensatrice de congés, préavis non effectué à la demande de l'employeur, indemnité de licenciement (tranches par année, fractions au mois près ; supplément économique), départ à la retraite (tranches + prime), décès (+ frais funéraires), fin de CDD (7 % du brut perçu). Faute lourde : seuls les congés.
  Boutons : **reçu pour solde de tout compte** (PDF), **certificat de travail** (PDF), **report dans la paie du mois de sortie** (variables + date de sortie ; recalculer ensuite l'employé, la régularisation IR de sortie s'applique).

## 23. Analytique, provision congés, contrats et ayants droit

Migration `sql/migration_20.sql`.

- **Analytique** : case « Ventiler les charges par service » ; la section est le code du service (Département) de chaque salarié. Les charges (classe 6) sont réparties par section, les comptes de tiers restent globaux ; l'écriture reste équilibrée. Valable pour l'affichage et l'export CSV (colonne « Section analytique »).
- **Provision pour congés payés** (Comptabilité > Provision congés payés) : jours restants × salaire moyen / 24 par salarié, charges patronales au taux moyen des 12 derniers mois ; écriture 6611/4282 et 6641/4386 (comptes modifiables), export CSV.
- **Contrats** : terme du CDD et fin de la période d'essai sur la fiche ; l'accueil signale les CDD à échéance sous 30 jours et les fins d'essai sous 15 jours.
- **Ayants droit** (Employés > Actions > « Ayants droit… ») : conjoint(e), enfants avec date de naissance et âge ; écart signalé avec le nombre d'enfants de la fiche (qui détermine les parts).


## 24. Fin d'année, aide intégrée, tests sur SQL Server

- **Fin d'année** (menu Paie, droit « paie ») : pour l'exercice choisi, liste ordonnée de ce qu'il reste à faire — douze paies clôturées, 13ème mois, quittances de l'état 1024, contrats échus, provision pour congés, paramètres légaux de l'année suivante, sauvegarde d'archive, ouverture de janvier. Chaque ligne ouvre la page où l'on agit ; l'assistant ne modifie rien.
- **Aide** (menu Administration, tous les rôles) : fiches pratiques avec recherche. Le bouton « ? » de l'en-tête ouvre la fiche de la page en cours. Le contenu est dans `renderer/aide.js`.
- **Test d'intégration sur un vrai SQL Server** : `scripts/test-sqlserver.js` crée une base jetable `PaieGestionTest`, y exécute `PaieGestion_schema.sql` et toutes les migrations, puis déroule un exercice complet (employés, calcul de deux mois, contrôles, validation, clôture, états, écritures, provision, solde de tout compte, audit). Il tourne automatiquement sur GitHub à chaque envoi (onglet *Actions*, SQL Server 2022). Pour le lancer sur un serveur de test : `set PG_SQL_SERVER=…` `set PG_SQL_USER=…` `set PG_SQL_PASSWORD=…` puis `node scripts\test-sqlserver.js` (le compte doit pouvoir créer une base ; **ne jamais viser la base de production**, le script supprime et recrée `PaieGestionTest`).

- **Écritures consolidées par numéro de compte** (Comptabilité › Écritures de paie › Présentation) : une ligne par compte, triée dans l'ordre du plan, avec total débit, total crédit, solde débiteur et solde créditeur ; export CSV correspondant. Le bouton **Imprimer** produit le PDF de la présentation affichée (détail, regroupée ou consolidée).
