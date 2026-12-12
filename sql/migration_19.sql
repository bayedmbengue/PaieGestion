-- PaieGestion — migration 19 : congés payés et fin de contrat.
--   Rubriques variables utilisées par l'allocation de congé et le solde de tout compte ;
--   paramètre légal de l'indemnité de fin de CDD (7 %, à vérifier au regard du Code du travail de 2026).
-- Sans danger si relancée ; ne modifie pas une rubrique déjà présente.
DECLARE @r TABLE (Code NVARCHAR(30), Libelle NVARCHAR(100), Imp BIT, Cot BIT, Cfce BIT, Ordre INT);
INSERT INTO @r VALUES
 (N'COMPL_CONGE',  N'Complément d''allocation de congé',          1, 1, 1, 80),
 (N'IND_CONGE',    N'Indemnité compensatrice de congés payés',    1, 1, 1, 81),
 (N'IND_PREAVIS',  N'Indemnité compensatrice de préavis',         1, 1, 1, 82),
 (N'IND_FIN_CDD',  N'Indemnité de fin de contrat (CDD)',          1, 1, 1, 83),
 (N'IND_LICENC',   N'Indemnité de licenciement',                  0, 0, 0, 84),
 (N'IND_LIC_ECO',  N'Indemnité complémentaire (licenciement économique)', 0, 0, 0, 85),
 (N'IND_RETRAITE', N'Indemnité de départ à la retraite',          0, 0, 0, 86),
 (N'PRIME_RETRAITE', N'Prime de départ à la retraite',            1, 0, 1, 87),
 (N'FRAIS_FUNER',  N'Frais funéraires',                           0, 0, 0, 88);
INSERT INTO paie.Rubrique (Code, Libelle, Type, Imposable, SoumisCotisation, SoumisCfceTrimf, ModeCalcul, Ordre)
SELECT r.Code, r.Libelle, N'GAIN', r.Imp, r.Cot, r.Cfce, N'VARIABLE', r.Ordre FROM @r r
WHERE NOT EXISTS (SELECT 1 FROM paie.Rubrique x WHERE x.Code = r.Code);

IF NOT EXISTS (SELECT 1 FROM paie.ParametreLegal WHERE Code = N'FIN_CDD_PCT')
  INSERT INTO paie.ParametreLegal (Code, Libelle, Valeur, DateDebut, Source, Verifie)
  VALUES (N'FIN_CDD_PCT', N'Indemnité de fin de CDD (% de la rémunération brute totale du contrat)', 7, '1998-01-01', N'Code du travail — à vérifier (loi 2026-18)', 0);
