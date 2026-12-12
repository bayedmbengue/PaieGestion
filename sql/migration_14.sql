-- PaieGestion — migration 14 : remboursements de prêts (anticipé, solde) et double authentification.
-- Sans danger si relancée.
IF OBJECT_ID(N'paie.RemboursementPret', N'U') IS NULL
CREATE TABLE paie.RemboursementPret (
  Id                INT IDENTITY(1,1) CONSTRAINT PK_RemboursementPret PRIMARY KEY,
  EmployeRubriqueId INT NOT NULL CONSTRAINT FK_RembPret_Affectation REFERENCES paie.EmployeRubrique(Id) ON DELETE CASCADE,
  DateOperation     DATE NOT NULL,
  Montant           DECIMAL(18,2) NOT NULL CONSTRAINT CK_RembPret_Montant CHECK (Montant > 0),
  Type              NVARCHAR(10) NOT NULL CONSTRAINT CK_RembPret_Type CHECK (Type IN (N'ANTICIPE', N'SOLDE')),
  Option_           NVARCHAR(12) NOT NULL CONSTRAINT DF_RembPret_Option DEFAULT N'DUREE'
                    CONSTRAINT CK_RembPret_Option CHECK (Option_ IN (N'DUREE', N'MENSUALITE')),
  Commentaire       NVARCHAR(200) NULL,
  UtilisateurId     INT NULL,
  CreeLe            DATETIME2 NOT NULL CONSTRAINT DF_RembPret_CreeLe DEFAULT SYSDATETIME()
);

IF COL_LENGTH(N'paie.Utilisateur', N'TotpSecret') IS NULL
  ALTER TABLE paie.Utilisateur ADD
    TotpSecret       NVARCHAR(64)  NULL,      -- secret de l'application d'authentification (base32)
    TotpActif        BIT NOT NULL CONSTRAINT DF_Utilisateur_TotpActif DEFAULT 0,
    TotpCodesSecours NVARCHAR(1000) NULL,     -- empreintes des codes de secours non utilisés, séparées par « ; »
    TotpDernierPas   BIGINT NULL;             -- dernier pas de 30 s accepté (un code ne sert qu'une fois)
