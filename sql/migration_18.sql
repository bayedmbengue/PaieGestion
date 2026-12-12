-- PaieGestion — migration 18 : séparation des tâches et piste d'audit détaillée.
--   Rôle VALIDATEUR ; période : qui a calculé, qui a validé ; journal d'audit : valeurs avant / après.
-- Sans danger si relancée.
IF NOT EXISTS (SELECT 1 FROM paie.Role WHERE Code = N'VALIDATEUR')
  INSERT INTO paie.Role (Code, Libelle) VALUES (N'VALIDATEUR', N'Validateur de la paie (DAF, DG)');

IF COL_LENGTH(N'paie.PeriodePaie', N'CalculeeLe') IS NULL ALTER TABLE paie.PeriodePaie ADD CalculeeLe DATETIME2 NULL;
IF COL_LENGTH(N'paie.PeriodePaie', N'CalculeePar') IS NULL ALTER TABLE paie.PeriodePaie ADD CalculeePar INT NULL;
IF COL_LENGTH(N'paie.PeriodePaie', N'ValideeLe') IS NULL ALTER TABLE paie.PeriodePaie ADD ValideeLe DATETIME2 NULL;
IF COL_LENGTH(N'paie.PeriodePaie', N'ValideePar') IS NULL ALTER TABLE paie.PeriodePaie ADD ValideePar INT NULL;

IF COL_LENGTH(N'paie.JournalAudit', N'Avant') IS NULL ALTER TABLE paie.JournalAudit ADD Avant NVARCHAR(MAX) NULL;
IF COL_LENGTH(N'paie.JournalAudit', N'Apres') IS NULL ALTER TABLE paie.JournalAudit ADD Apres NVARCHAR(MAX) NULL;
