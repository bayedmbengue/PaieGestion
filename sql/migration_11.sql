-- PaieGestion — migration 11 : base de calcul de la prime d'ancienneté choisie par l'entreprise
-- (salaire de base de l'employé, ou salaire de la grille de sa catégorie), pour toutes les périodes.
-- Sans danger si relancée.
IF COL_LENGTH(N'paie.Entreprise', N'PrimeAncienneteBase') IS NULL
BEGIN
  ALTER TABLE paie.Entreprise ADD PrimeAncienneteBase NVARCHAR(20) NULL
    CONSTRAINT CK_Entreprise_PrimeAncBase CHECK (PrimeAncienneteBase IN (N'GRILLE', N'SALAIRE_BASE'));
  -- Pratique des SFD retenue par l'entreprise : la prime se calcule sur le salaire de base
  EXEC(N'UPDATE paie.Entreprise SET PrimeAncienneteBase = N''SALAIRE_BASE'' WHERE ConventionCode = N''SFD''');
END
