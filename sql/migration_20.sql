-- PaieGestion — migration 20 : contrats (échéance du CDD, fin de la période d'essai), ayants droit,
-- comptes de la provision pour congés payés. Sans danger si relancée.
IF COL_LENGTH(N'paie.Employe', N'EcheanceContrat') IS NULL ALTER TABLE paie.Employe ADD EcheanceContrat DATE NULL;   -- terme du CDD
IF COL_LENGTH(N'paie.Employe', N'FinEssai') IS NULL ALTER TABLE paie.Employe ADD FinEssai DATE NULL;                 -- fin de la période d'essai

IF OBJECT_ID(N'paie.AyantDroit', N'U') IS NULL
CREATE TABLE paie.AyantDroit (
  Id             INT IDENTITY(1,1) CONSTRAINT PK_AyantDroit PRIMARY KEY,
  EmployeId      INT NOT NULL CONSTRAINT FK_AyantDroit_Employe REFERENCES paie.Employe(Id) ON DELETE CASCADE,
  Lien           NVARCHAR(20) NOT NULL CONSTRAINT CK_AyantDroit_Lien CHECK (Lien IN (N'CONJOINT', N'ENFANT', N'AUTRE')),
  Nom            NVARCHAR(100) NOT NULL,
  Prenom         NVARCHAR(100) NOT NULL,
  Sexe           NCHAR(1) NULL,
  DateNaissance  DATE NULL,
  ACharge        BIT NOT NULL CONSTRAINT DF_AyantDroit_ACharge DEFAULT 1,
  Commentaire    NVARCHAR(200) NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AyantDroit_Employe')
  CREATE INDEX IX_AyantDroit_Employe ON paie.AyantDroit(EmployeId);

MERGE paie.ParametreCompta AS t
USING (VALUES (N'COMPTE_PROV_CONGE_CHARGE', N'6611'), (N'COMPTE_PROV_CONGE', N'4282'),
              (N'COMPTE_PROV_CONGE_SOC', N'6641'), (N'COMPTE_PROV_CONGE_SOC_DETTE', N'4386')) AS s (Cle, Valeur)
ON t.Cle = s.Cle
WHEN NOT MATCHED THEN INSERT (Cle, Valeur) VALUES (s.Cle, s.Valeur);
