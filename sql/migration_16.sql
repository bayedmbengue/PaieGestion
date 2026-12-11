-- PaieGestion — migration 16 : état 1024 (DGID).
--   Employé : type de pièce d'identité, nombre d'épouses.
--   Versements mensuels des impôts sur salaires : date, numéro de quittance, observations (mois 13 = ligne d'ajustement).
--   Commissions, honoraires et redevances versés (art. 185 CGI), par exercice.
-- Sans danger si relancée.
IF COL_LENGTH(N'paie.Employe', N'TypePiece') IS NULL
  ALTER TABLE paie.Employe ADD TypePiece NVARCHAR(40) NULL;
IF COL_LENGTH(N'paie.Employe', N'NombreEpouses') IS NULL
  ALTER TABLE paie.Employe ADD NombreEpouses TINYINT NULL;

IF OBJECT_ID(N'paie.VersementFiscal', N'U') IS NULL
CREATE TABLE paie.VersementFiscal (
  Annee            INT NOT NULL,
  Mois             TINYINT NOT NULL CONSTRAINT CK_VersementFiscal_Mois CHECK (Mois BETWEEN 1 AND 13),
  DateVersement    DATE NULL,
  NumeroQuittance  NVARCHAR(40) NULL,
  Observations     NVARCHAR(200) NULL,
  MontantIR        DECIMAL(18,2) NULL,     -- ligne d'ajustement uniquement
  MontantTRIMF     DECIMAL(18,2) NULL,
  MontantCFCE      DECIMAL(18,2) NULL,
  CONSTRAINT PK_VersementFiscal PRIMARY KEY (Annee, Mois)
);

IF OBJECT_ID(N'paie.Etat1024', N'U') IS NULL
CREATE TABLE paie.Etat1024 (
  Annee                  INT NOT NULL CONSTRAINT PK_Etat1024 PRIMARY KEY,
  CommissionsHonoraires  DECIMAL(18,2) NOT NULL CONSTRAINT DF_Etat1024_Comm DEFAULT 0
);
