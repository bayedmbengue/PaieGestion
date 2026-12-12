-- PaieGestion — migration 13 : employés exclus d'un mois de paie (pas de salaire, pas de bulletin ce mois-là).
-- Sans danger si relancée.
IF OBJECT_ID(N'paie.ExclusionPaie', N'U') IS NULL
CREATE TABLE paie.ExclusionPaie (
  Id            INT IDENTITY(1,1) CONSTRAINT PK_ExclusionPaie PRIMARY KEY,
  PeriodeId     INT NOT NULL CONSTRAINT FK_ExclusionPaie_Periode REFERENCES paie.PeriodePaie(Id) ON DELETE CASCADE,
  EmployeId     INT NOT NULL CONSTRAINT FK_ExclusionPaie_Employe REFERENCES paie.Employe(Id) ON DELETE CASCADE,
  Motif         NVARCHAR(200) NOT NULL,
  UtilisateurId INT NULL,
  CreeLe        DATETIME2 NOT NULL CONSTRAINT DF_ExclusionPaie_CreeLe DEFAULT SYSDATETIME(),
  CONSTRAINT UQ_ExclusionPaie UNIQUE (PeriodeId, EmployeId)
);
