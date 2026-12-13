-- PaieGestion — migration 17 : SMIG mensuel (contrôle des salaires de base).
-- Sans danger si relancée ; ne remplace pas une valeur déjà saisie.
IF NOT EXISTS (SELECT 1 FROM paie.ParametreLegal WHERE Code = N'SMIG_MENSUEL')
  INSERT INTO paie.ParametreLegal (Code, Libelle, Valeur, DateDebut, Source, Verifie)
  VALUES (N'SMIG_MENSUEL', N'SMIG mensuel (contrôle des salaires de base, temps plein)', 64223, '2023-07-01', N'Décret n° 2023-1710 — à vérifier', 0);
