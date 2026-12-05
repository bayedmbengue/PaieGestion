/* PaieGestion — migration 08 : fiabilisation (phase 1).
   - Table paie.ArchiveBulletin : copie figée de chaque bulletin au moment de la clôture, avec son empreinte SHA-256 ;
   - Colonne paie.Utilisateur.DoitChangerMdp : mot de passe à changer à la prochaine connexion ;
   - Table paie.ParametreApp : réglages de l'application (dossier de sauvegarde…) ;
   - Index du journal d'audit pour la recherche par action et par utilisateur.
   À exécuter UNE SEULE FOIS dans SSMS (base PaieGestion sélectionnée). Sans danger si relancé.
   L'application l'exécute aussi toute seule au démarrage si elle en a le droit. */

IF OBJECT_ID(N'paie.BulletinPaie', N'U') IS NULL
BEGIN
  RAISERROR(N'Sélectionnez la base PaieGestion (barre d''outils de SSMS) avant d''exécuter ce script.', 16, 1);
  RETURN;
END;

IF OBJECT_ID(N'paie.ArchiveBulletin', N'U') IS NULL
  CREATE TABLE paie.ArchiveBulletin (
    Id            INT IDENTITY(1,1) CONSTRAINT PK_ArchiveBulletin PRIMARY KEY,
    PeriodeId     INT NOT NULL CONSTRAINT FK_Archive_Periode REFERENCES paie.PeriodePaie(Id),
    Version       INT NOT NULL,                   -- 1 à la première clôture, +1 à chaque nouvelle clôture après réouverture
    EmployeId     INT NOT NULL CONSTRAINT FK_Archive_Employe REFERENCES paie.Employe(Id),
    Matricule     NVARCHAR(20)  NOT NULL,
    NomComplet    NVARCHAR(150) NOT NULL,
    Net           DECIMAL(18,2) NOT NULL,
    Html          NVARCHAR(MAX) NOT NULL,         -- bulletin tel qu'il a été clôturé (document HTML autonome)
    Empreinte     CHAR(64)      NOT NULL,         -- SHA-256 du HTML, en hexadécimal
    DateArchivage DATETIME2     NOT NULL CONSTRAINT DF_Archive_Date DEFAULT SYSDATETIME(),
    UtilisateurId INT NULL CONSTRAINT FK_Archive_Utilisateur REFERENCES paie.Utilisateur(Id),
    CONSTRAINT UQ_Archive UNIQUE (PeriodeId, Version, EmployeId)
  );

IF COL_LENGTH(N'paie.Utilisateur', N'DoitChangerMdp') IS NULL
  EXEC (N'ALTER TABLE paie.Utilisateur ADD DoitChangerMdp BIT NOT NULL CONSTRAINT DF_Utilisateur_DoitChangerMdp DEFAULT 0');

IF OBJECT_ID(N'paie.ParametreApp', N'U') IS NULL
  CREATE TABLE paie.ParametreApp (
    Cle    NVARCHAR(50)  NOT NULL CONSTRAINT PK_ParametreApp PRIMARY KEY,
    Valeur NVARCHAR(400) NULL
  );

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Audit_Action' AND object_id = OBJECT_ID(N'paie.JournalAudit'))
  CREATE INDEX IX_Audit_Action ON paie.JournalAudit(Action, DateAction);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Audit_Utilisateur' AND object_id = OBJECT_ID(N'paie.JournalAudit'))
  CREATE INDEX IX_Audit_Utilisateur ON paie.JournalAudit(UtilisateurId, DateAction);

/* Sauvegarde depuis l'application : le compte de l'application doit pouvoir lancer BACKUP DATABASE.
   Décommentez la ligne suivante si l'application se connecte avec le compte « paie_app » (voir Creer_compte_SQL.sql). */
-- ALTER ROLE db_backupoperator ADD MEMBER paie_app;
