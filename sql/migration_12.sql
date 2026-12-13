-- PaieGestion — migration 12 : 13ème mois.
-- Rubrique « 13ème mois » (gain imposable et soumis à cotisations) et paramètres de versement de l'entreprise.
-- Sans danger si relancée.
IF NOT EXISTS (SELECT 1 FROM paie.Rubrique WHERE Code = N'TREIZIEME')
  EXEC(N'INSERT INTO paie.Rubrique (Code, Libelle, Type, ModeCalcul, Imposable, SoumisCotisation, SoumisCfceTrimf, Ordre, EstSysteme, Actif)
         VALUES (N''TREIZIEME'', N''13ème mois'', N''GAIN'', N''FIXE'', 1, 1, 1, 65, 0, 1)');

IF NOT EXISTS (SELECT 1 FROM paie.CompteRubrique x JOIN paie.Rubrique r ON r.Id = x.RubriqueId WHERE r.Code = N'TREIZIEME')
  INSERT INTO paie.CompteRubrique (RubriqueId, CompteDebit, CompteCredit)
  SELECT Id, N'6612', NULL FROM paie.Rubrique WHERE Code = N'TREIZIEME';

IF COL_LENGTH(N'paie.Entreprise', N'TreiziemeActif') IS NULL
BEGIN
  ALTER TABLE paie.Entreprise ADD
    TreiziemeActif     BIT            NOT NULL CONSTRAINT DF_Ent_TreizActif DEFAULT 0,
    TreiziemeMois      TINYINT        NOT NULL CONSTRAINT DF_Ent_TreizMois DEFAULT 12,
    TreiziemeMode      NVARCHAR(10)   NOT NULL CONSTRAINT DF_Ent_TreizMode DEFAULT N'RUBRIQUES',
    TreiziemeMontant   DECIMAL(18,2)  NULL,
    TreiziemeRubriques NVARCHAR(500)  NULL,
    TreiziemeProrata   BIT            NOT NULL CONSTRAINT DF_Ent_TreizProrata DEFAULT 0;
  EXEC(N'UPDATE paie.Entreprise SET TreiziemeRubriques = N''SALBASE,PRIME_ANC''');
END
