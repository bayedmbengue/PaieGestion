-- PaieGestion — migration 15 : taux par défaut d'une rubrique en pourcentage du salaire de base.
-- Sans danger si relancée.
IF COL_LENGTH(N'paie.Rubrique', N'TauxDefaut') IS NULL
  ALTER TABLE paie.Rubrique ADD TauxDefaut DECIMAL(9,4) NULL;   -- % proposé à l'affectation (modifiable agent par agent)
