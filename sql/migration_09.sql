/* PaieGestion — migration 09 : compléments de paie (phase 2, premier lot).
   - Contrats : motif de l'avenant, date et auteur de la saisie (historique des contrats et des salaires) ;
   - Rubriques : mode de calcul « HEURES » et colonne Majoration (heures supplémentaires saisies en heures) ;
     rubriques HS_15, HS_40, HS_60, HS_100 (majorations À CONFIRMER avec votre comptable / la convention collective) ;
   - Rubrique RAPPEL_SAL : rappel de salaire après une augmentation rétroactive ;
   - Table paie.Acompte : acomptes versés, retenus automatiquement sur la paie du mois choisi.
   À exécuter UNE SEULE FOIS dans SSMS (base PaieGestion sélectionnée). Sans danger si relancé.
   L'application l'exécute aussi toute seule au démarrage si elle en a le droit. */

IF OBJECT_ID(N'paie.Contrat', N'U') IS NULL
BEGIN
  RAISERROR(N'Sélectionnez la base PaieGestion (barre d''outils de SSMS) avant d''exécuter ce script.', 16, 1);
  RETURN;
END;

-- ── Historique des contrats
IF COL_LENGTH(N'paie.Contrat', N'Motif') IS NULL
  EXEC (N'ALTER TABLE paie.Contrat ADD Motif NVARCHAR(200) NULL');
IF COL_LENGTH(N'paie.Contrat', N'DateSaisie') IS NULL
  EXEC (N'ALTER TABLE paie.Contrat ADD DateSaisie DATETIME2 NULL CONSTRAINT DF_Contrat_DateSaisie DEFAULT SYSDATETIME()');
IF COL_LENGTH(N'paie.Contrat', N'UtilisateurId') IS NULL
  EXEC (N'ALTER TABLE paie.Contrat ADD UtilisateurId INT NULL');

-- ── Heures supplémentaires saisies en heures
IF COL_LENGTH(N'paie.Rubrique', N'Majoration') IS NULL
  EXEC (N'ALTER TABLE paie.Rubrique ADD Majoration DECIMAL(6,2) NULL');
IF OBJECT_ID(N'paie.CK_Rubrique_ModeCalcul', N'C') IS NOT NULL
  EXEC (N'ALTER TABLE paie.Rubrique DROP CONSTRAINT CK_Rubrique_ModeCalcul');
EXEC (N'ALTER TABLE paie.Rubrique ADD CONSTRAINT CK_Rubrique_ModeCalcul CHECK (ModeCalcul IN (N''FIXE'', N''POURCENTAGE'', N''VARIABLE'', N''AUTO'', N''HEURES''))');

EXEC (N'
INSERT INTO paie.Rubrique (Code, Libelle, Type, Imposable, SoumisCotisation, SoumisCfceTrimf, ModeCalcul, ProrataJours, Ordre, Majoration)
SELECT v.Code, v.Libelle, N''GAIN'', 1, 1, 1, N''HEURES'', 0, v.Ordre, v.Maj
FROM (VALUES
  (N''HS_15'',  N''Heures supplémentaires +15 %'',  51, 15),
  (N''HS_40'',  N''Heures supplémentaires +40 %'',  52, 40),
  (N''HS_60'',  N''Heures supplémentaires +60 %'',  53, 60),
  (N''HS_100'', N''Heures supplémentaires +100 %'', 54, 100)
) v(Code, Libelle, Ordre, Maj)
WHERE NOT EXISTS (SELECT 1 FROM paie.Rubrique r WHERE r.Code = v.Code);');

-- ── Rappel de salaire
EXEC (N'
IF NOT EXISTS (SELECT 1 FROM paie.Rubrique WHERE Code = N''RAPPEL_SAL'')
  INSERT INTO paie.Rubrique (Code, Libelle, Type, Imposable, SoumisCotisation, SoumisCfceTrimf, ModeCalcul, ProrataJours, Ordre)
  VALUES (N''RAPPEL_SAL'', N''Rappel de salaire'', N''GAIN'', 1, 1, 1, N''VARIABLE'', 0, 55);');

-- Comptes comptables des nouvelles rubriques (rémunérations : 6611)
IF OBJECT_ID(N'paie.CompteRubrique', N'U') IS NOT NULL
  INSERT INTO paie.CompteRubrique (RubriqueId, CompteDebit, CompteCredit)
  SELECT r.Id, N'6611', NULL FROM paie.Rubrique r
  WHERE r.Code IN (N'HS_15', N'HS_40', N'HS_60', N'HS_100', N'RAPPEL_SAL')
    AND NOT EXISTS (SELECT 1 FROM paie.CompteRubrique c WHERE c.RubriqueId = r.Id);

-- ── Acomptes
IF OBJECT_ID(N'paie.Acompte', N'U') IS NULL
  CREATE TABLE paie.Acompte (
    Id             INT IDENTITY(1,1) CONSTRAINT PK_Acompte PRIMARY KEY,
    EmployeId      INT NOT NULL CONSTRAINT FK_Acompte_Employe REFERENCES paie.Employe(Id),
    PeriodeId      INT NOT NULL CONSTRAINT FK_Acompte_Periode REFERENCES paie.PeriodePaie(Id),   -- paie sur laquelle il est retenu
    DateVersement  DATE NOT NULL,
    Montant        DECIMAL(18,2) NOT NULL CONSTRAINT CK_Acompte_Montant CHECK (Montant > 0),
    ModePaiement   NVARCHAR(20) NOT NULL CONSTRAINT DF_Acompte_Mode DEFAULT N'ESPECES',
    Commentaire    NVARCHAR(200) NULL,
    DateSaisie     DATETIME2 NOT NULL CONSTRAINT DF_Acompte_DateSaisie DEFAULT SYSDATETIME(),
    UtilisateurId  INT NULL
  );
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Acompte_Periode' AND object_id = OBJECT_ID(N'paie.Acompte'))
  CREATE INDEX IX_Acompte_Periode ON paie.Acompte(PeriodeId, EmployeId);
