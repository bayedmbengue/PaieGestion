/* PaieGestion — migration 10 : conventions collectives.
   - paie.Convention : conventions disponibles (CCNI 2019, Systèmes Financiers Décentralisés…) ;
   - paie.RegleConvention : règles datées de chaque convention (prime d'ancienneté, congés, licenciement, retraite,
     préavis, décès), au format JSON, avec leur source et une case « vérifié » ;
   - paie.GrilleSalaire : salaires de base des catégories, par convention et par date d'effet ;
   - paie.Entreprise : convention appliquée et calcul automatique de la prime d'ancienneté ;
   - paie.Employe : date d'ancienneté (reprise d'ancienneté), si différente de la date d'embauche.
   Les règles sont chargées NON VÉRIFIÉES : faites-les confirmer par votre comptable (Paramètres > Convention collective).
   À exécuter UNE SEULE FOIS dans SSMS (base PaieGestion sélectionnée). Sans danger si relancé.
   L'application l'exécute aussi toute seule au démarrage si elle en a le droit. */

IF OBJECT_ID(N'paie.Entreprise', N'U') IS NULL
BEGIN
  RAISERROR(N'Sélectionnez la base PaieGestion (barre d''outils de SSMS) avant d''exécuter ce script.', 16, 1);
  RETURN;
END;

IF OBJECT_ID(N'paie.Convention', N'U') IS NULL
  CREATE TABLE paie.Convention (
    Id        INT IDENTITY(1,1) CONSTRAINT PK_Convention PRIMARY KEY,
    Code      NVARCHAR(30)  NOT NULL CONSTRAINT UQ_Convention_Code UNIQUE,
    Libelle   NVARCHAR(150) NOT NULL,
    Secteur   NVARCHAR(150) NULL,
    Reference NVARCHAR(300) NULL,
    Actif     BIT NOT NULL CONSTRAINT DF_Convention_Actif DEFAULT 1
  );

IF OBJECT_ID(N'paie.RegleConvention', N'U') IS NULL
  CREATE TABLE paie.RegleConvention (
    Id           INT IDENTITY(1,1) CONSTRAINT PK_RegleConvention PRIMARY KEY,
    ConventionId INT NOT NULL CONSTRAINT FK_Regle_Convention REFERENCES paie.Convention(Id),
    Type         NVARCHAR(30)  NOT NULL,         -- ANCIENNETE, CONGE, LICENCIEMENT, RETRAITE, PREAVIS, DECES
    Valeur       NVARCHAR(MAX) NOT NULL,         -- JSON
    DateDebut    DATE NOT NULL,
    DateFin      DATE NULL,
    Source       NVARCHAR(300) NULL,
    Verifie      BIT NOT NULL CONSTRAINT DF_Regle_Verifie DEFAULT 0,
    CONSTRAINT UQ_Regle UNIQUE (ConventionId, Type, DateDebut)
  );

IF OBJECT_ID(N'paie.GrilleSalaire', N'U') IS NULL
  CREATE TABLE paie.GrilleSalaire (
    Id            INT IDENTITY(1,1) CONSTRAINT PK_GrilleSalaire PRIMARY KEY,
    ConventionId  INT NOT NULL CONSTRAINT FK_Grille_Convention REFERENCES paie.Convention(Id),
    CategorieCode NVARCHAR(20)  NOT NULL,
    Montant       DECIMAL(18,2) NOT NULL CONSTRAINT CK_Grille_Montant CHECK (Montant > 0),
    DateDebut     DATE NOT NULL,
    DateFin       DATE NULL,
    Source        NVARCHAR(200) NULL,
    CONSTRAINT UQ_Grille UNIQUE (ConventionId, CategorieCode, DateDebut)
  );

IF COL_LENGTH(N'paie.Entreprise', N'ConventionCode') IS NULL
  EXEC (N'ALTER TABLE paie.Entreprise ADD ConventionCode NVARCHAR(30) NULL');
IF COL_LENGTH(N'paie.Entreprise', N'PrimeAncienneteAuto') IS NULL
  EXEC (N'ALTER TABLE paie.Entreprise ADD PrimeAncienneteAuto BIT NOT NULL CONSTRAINT DF_Entreprise_PrimeAncAuto DEFAULT 0');
IF COL_LENGTH(N'paie.Employe', N'DateAnciennete') IS NULL
  EXEC (N'ALTER TABLE paie.Employe ADD DateAnciennete DATE NULL');

-- ── Conventions
IF NOT EXISTS (SELECT 1 FROM paie.Convention WHERE Code = N'CCNI_2019')
  INSERT INTO paie.Convention (Code, Libelle, Secteur, Reference)
  VALUES (N'CCNI_2019', N'Convention collective nationale interprofessionnelle (2019)', N'Tous secteurs sans convention de branche',
          N'CCNI du Sénégal, 2019 : s''applique à défaut de convention de branche plus favorable');
IF NOT EXISTS (SELECT 1 FROM paie.Convention WHERE Code = N'SFD')
  INSERT INTO paie.Convention (Code, Libelle, Secteur, Reference)
  VALUES (N'SFD', N'Convention collective des Systèmes Financiers Décentralisés', N'Institutions de microfinance (SFD)',
          N'Convention AP/SFD-SNTMECAC de septembre 2010, avenant du 15 mars 2023, barème des salaires de janvier 2020');

DECLARE @ccni INT = (SELECT Id FROM paie.Convention WHERE Code = N'CCNI_2019');
DECLARE @sfd  INT = (SELECT Id FROM paie.Convention WHERE Code = N'SFD');

-- ── Règles (JSON). Prime d'ancienneté, mode CUMUL : taux = tauxDebut à « debutAnnees » ans, puis + points chaque année
--    selon le palier en vigueur (palier = première année à partir de laquelle s'appliquent ces points).
INSERT INTO paie.RegleConvention (ConventionId, Type, Valeur, DateDebut, DateFin, Source)
SELECT v.Conv, v.Type, v.Valeur, v.Debut, v.Fin, v.Source
FROM (VALUES
  (@ccni, N'ANCIENNETE', N'{"base":"GRILLE","mode":"CUMUL","debutAnnees":2,"tauxDebut":2,"paliers":[{"deAnnee":3,"points":1}],"plafondAnnees":null}',
     CAST('2019-01-01' AS DATE), CAST(NULL AS DATE), N'CCNI 2019, art. 52 : 2 % du salaire minimum de la catégorie après 2 ans, +1 point par année'),
  (@ccni, N'CONGE', N'{"joursParMois":2,"supplementsAnciennete":[]}', '2019-01-01', NULL, N'Code du travail : 2 jours ouvrables par mois ; CCNI 2019, art. 72 : allocation = 1/12'),
  (@ccni, N'LICENCIEMENT', N'{"base":"MOYENNE_12_MOIS","tranches":[{"jusquA":5,"pct":25},{"jusquA":10,"pct":30},{"jusquA":null,"pct":40}],"economiqueMoisBrut":0}',
     '2019-01-01', NULL, N'CCNI 2019, art. 80'),
  (@ccni, N'RETRAITE', N'{"base":"MOYENNE_12_MOIS","tranches":[{"jusquA":5,"pct":25},{"jusquA":10,"pct":30},{"jusquA":20,"pct":45},{"jusquA":null,"pct":50}],"primeMoisBrut":{"cadre":0,"nonCadre":0}}',
     '2019-01-01', NULL, N'CCNI 2019, art. 84 (tranche 11e-20e année peu lisible dans la source : à confirmer)'),

  (@sfd, N'ANCIENNETE', N'{"base":"GRILLE","mode":"CUMUL","debutAnnees":2,"tauxDebut":2,"paliers":[{"deAnnee":3,"points":1}],"plafondAnnees":30}',
     '2010-09-01', '2022-12-31', N'Convention SFD 2010, art. 52 : 2 % du salaire minimum de la catégorie après 2 ans, +1 % par an jusqu''à la 30e année'),
  (@sfd, N'ANCIENNETE', N'{"base":"GRILLE","mode":"CUMUL","debutAnnees":2,"tauxDebut":2,"paliers":[{"deAnnee":3,"points":1},{"deAnnee":8,"points":2},{"deAnnee":15,"points":3}],"plafondAnnees":null}',
     '2023-01-01', NULL, N'Avenant SFD du 15 mars 2023, art. 3 : +1 de 2 à 7 ans, +2 par an dès la 8e année, +3 par an dès la 15e ; base = grille de la catégorie'),
  (@sfd, N'CONGE', N'{"joursParMois":2,"supplementsAnciennete":[{"apresAnnees":10,"jours":1},{"apresAnnees":15,"jours":2},{"apresAnnees":20,"jours":3},{"apresAnnees":25,"jours":6},{"apresAnnees":30,"jours":8}]}',
     '2010-09-01', NULL, N'Convention SFD, art. 61 (durée) et 63 (allocation = 1/12 des sommes perçues)'),
  (@sfd, N'LICENCIEMENT', N'{"base":"MOYENNE_12_MOIS","tranches":[{"jusquA":5,"pct":25},{"jusquA":10,"pct":30},{"jusquA":null,"pct":40}],"economiqueMoisBrut":1}',
     '2010-09-01', NULL, N'Convention SFD, art. 35 ; art. 34 : 1 mois de salaire brut en plus, non imposable, en cas de licenciement économique'),
  (@sfd, N'RETRAITE', N'{"base":"MOYENNE_12_MOIS","tranches":[{"jusquA":5,"pct":30},{"jusquA":10,"pct":35},{"jusquA":null,"pct":50}],"primeMoisBrut":{"cadre":0,"nonCadre":0}}',
     '2010-09-01', '2022-12-31', N'Convention SFD, art. 38'),
  (@sfd, N'RETRAITE', N'{"base":"MOYENNE_12_MOIS","tranches":[{"jusquA":5,"pct":30},{"jusquA":10,"pct":35},{"jusquA":null,"pct":50}],"primeMoisBrut":{"cadre":3,"nonCadre":6}}',
     '2023-01-01', NULL, N'Convention SFD, art. 38 ; avenant 2023, art. 2 : prime de 3 mois de brut (cadres) ou 6 mois (non-cadres)'),
  (@sfd, N'PREAVIS', N'{"nonCadreMois":1,"cadreMois":3}', '2010-09-01', NULL, N'Convention SFD, art. 30 (travailleurs mensuels)'),
  (@sfd, N'DECES', N'{"commeRetraite":true,"ancienneteMinAnnees":1,"fraisFunerairesMoisBrut":2}', '2010-09-01', NULL, N'Convention SFD, art. 39')
) v(Conv, Type, Valeur, Debut, Fin, Source)
WHERE NOT EXISTS (SELECT 1 FROM paie.RegleConvention r WHERE r.ConventionId = v.Conv AND r.Type = v.Type AND r.DateDebut = v.Debut);

-- ── Catégories de la convention SFD (classe.catégorie) et grille des salaires de base (173,33 h)
INSERT INTO paie.Categorie (Code, Libelle, SalaireMinimum)
SELECT v.Code, v.Libelle, v.M2020
FROM (VALUES
  (N'SFD-I.1',   N'SFD Classe I cat. 1 — Personnel de soutien (gardien, agent d''entretien)', 62487.72),
  (N'SFD-I.2',   N'SFD Classe I cat. 2 — Personnel de soutien (vaguemestre, accueil)',      65948.04),
  (N'SFD-II.1',  N'SFD Classe II cat. 1 — Agents professionnels de soutien',                66374.64),
  (N'SFD-III.1', N'SFD Classe III cat. 1 — Agents de maîtrise (caissier, secrétaire)',      84814.80),
  (N'SFD-III.2', N'SFD Classe III cat. 2 — Agents de maîtrise (agent de crédit…)',          94938.90),
  (N'SFD-III.3', N'SFD Classe III cat. 3 — Agents de maîtrise (assistant comptable…)',     102454.80),
  (N'SFD-IV.1',  N'SFD Classe IV cat. 1 — Agents de maîtrise supérieurs (assistants)',     104913.90),
  (N'SFD-IV.2',  N'SFD Classe IV cat. 2 — Agents de maîtrise supérieurs (comptable)',      111780.90),
  (N'SFD-V.1',   N'SFD Classe V cat. 1 — Cadres supérieurs (chef d''agence…)',             114965.55),
  (N'SFD-V.2',   N'SFD Classe V cat. 2 — Cadres supérieurs (chef de service)',             121335.90),
  (N'SFD-VI.1',  N'SFD Classe VI cat. 1 — Cadres supérieurs de direction (dir. régional)', 129142.65),
  (N'SFD-VI.2',  N'SFD Classe VI cat. 2 — Cadres supérieurs de direction (dir. central)',  143862.60),
  (N'SFD-VII.1', N'SFD Classe VII cat. 1 — Cadres dirigeants (secrétaire général)',        159387.90),
  (N'SFD-VII.2', N'SFD Classe VII cat. 2 — Cadres dirigeants (directeur général adjoint)', 178680.60),
  (N'SFD-VII.3', N'SFD Classe VII cat. 3 — Cadres dirigeants (directeur général)',         190137.15)
) v(Code, Libelle, M2020)
WHERE NOT EXISTS (SELECT 1 FROM paie.Categorie c WHERE c.Code = v.Code);

INSERT INTO paie.GrilleSalaire (ConventionId, CategorieCode, Montant, DateDebut, DateFin, Source)
SELECT @sfd, v.Code, v.Montant, v.Debut, v.Fin, v.Source
FROM (VALUES
  (N'SFD-I.1',   57859.00, CAST('2010-09-01' AS DATE), CAST('2019-12-31' AS DATE), N'Convention SFD 2010, annexe III'),
  (N'SFD-I.2',   61063.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-II.1',  61458.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-III.1', 80776.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-III.2', 90418.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-III.3', 97576.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-IV.1',  99918.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-IV.2', 106458.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-V.1',  109491.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-V.2',  115558.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-VI.1', 122993.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-VI.2', 137012.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-VII.1',151798.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-VII.2',170172.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-VII.3',181083.00, '2010-09-01', '2019-12-31', N'Convention SFD 2010, annexe III'),
  (N'SFD-I.1',   62487.72, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+8 %)'),
  (N'SFD-I.2',   65948.04, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+8 %)'),
  (N'SFD-II.1',  66374.64, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+8 %)'),
  (N'SFD-III.1', 84814.80, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-III.2', 94938.90, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-III.3',102454.80, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-IV.1', 104913.90, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-IV.2', 111780.90, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-V.1',  114965.55, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-V.2',  121335.90, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-VI.1', 129142.65, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-VI.2', 143862.60, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-VII.1',159387.90, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-VII.2',178680.60, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)'),
  (N'SFD-VII.3',190137.15, '2020-01-01', NULL, N'Barème SFD de janvier 2020 (+5 %)')
) v(Code, Montant, Debut, Fin, Source)
WHERE NOT EXISTS (SELECT 1 FROM paie.GrilleSalaire g WHERE g.ConventionId = @sfd AND g.CategorieCode = v.Code AND g.DateDebut = v.Debut);
