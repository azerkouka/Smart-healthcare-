-- =============================================================================
-- Référentiel CNAM (valeurs SIMULÉES, inspirées de la nomenclature tunisienne)
-- Montants en dinars tunisiens (TND), 3 décimales.
-- =============================================================================

-- Nomenclature : tarif = coefficient × valeur de la lettre-clé
INSERT INTO acte_nomenclature (code, libelle, lettre_cle, coefficient, valeur_lettre) VALUES
    ('C',        'Consultation de médecine générale',      'C',   1,   45.000),
    ('CS',       'Consultation de spécialiste',            'CS',  1,   60.000),
    ('TLC',      'Téléconsultation',                       'TLC', 1,   40.000),
    ('K-ECG',    'Électrocardiogramme',                    'K',   8,    2.500),
    ('B-TROPO',  'Dosage de la troponine',                 'B',   120,  0.270),
    ('Z-THORAX', 'Radiographie thoracique',                'Z',   20,   1.500),
    ('TS-SMUR',  'Transport sanitaire médicalisé (SMUR)',  'TS',  1,  150.000);

-- Régimes de prise en charge (une par filière)
INSERT INTO prise_en_charge (code, libelle, filiere, tiers_payant, plafond_annuel) VALUES
    ('PEC-PUB',  'Filière publique (ticket modérateur)',            'PUBLIQUE',      TRUE,  NULL),
    ('PEC-PRIV', 'Filière privée (médecin de famille, tiers payant)', 'PRIVEE',      TRUE,  600.000),
    ('PEC-REMB', 'Système de remboursement',                        'REMBOURSEMENT', FALSE, 600.000);

-- Barème : publique 80 % partout ; privée 80 % sur les consultations, 50 % sur le reste ;
-- remboursement 50 % partout, téléconsultation NON couverte.
INSERT INTO taux_prise_en_charge (code_prise_en_charge, lettre_cle, couvert, taux) VALUES
    ('PEC-PUB',  'C',   TRUE,  80), ('PEC-PUB',  'CS', TRUE, 80), ('PEC-PUB',  'TLC', TRUE, 80),
    ('PEC-PUB',  'K',   TRUE,  80), ('PEC-PUB',  'B',  TRUE, 80), ('PEC-PUB',  'Z',   TRUE, 80),
    ('PEC-PUB',  'TS',  TRUE,  80),
    ('PEC-PRIV', 'C',   TRUE,  80), ('PEC-PRIV', 'CS', TRUE, 80), ('PEC-PRIV', 'TLC', TRUE, 80),
    ('PEC-PRIV', 'K',   TRUE,  50), ('PEC-PRIV', 'B',  TRUE, 50), ('PEC-PRIV', 'Z',   TRUE, 50),
    ('PEC-PRIV', 'TS',  TRUE,  50),
    ('PEC-REMB', 'C',   TRUE,  50), ('PEC-REMB', 'CS', TRUE, 50), ('PEC-REMB', 'TLC', FALSE, 0),
    ('PEC-REMB', 'K',   TRUE,  50), ('PEC-REMB', 'B',  TRUE, 50), ('PEC-REMB', 'Z',   TRUE, 50),
    ('PEC-REMB', 'TS',  TRUE,  50);

-- Médecins (identifiants partagés avec les autres services)
INSERT INTO medecin (identifiant, nom, prenom, specialite, conventionne) VALUES
    ('M001', 'Mejri',     'Leila', 'CARDIOLOGIE',       TRUE),
    ('M002', 'Kooli',     'Sami',  'PNEUMOLOGIE',       TRUE),
    ('M003', 'Saidi',     'Rim',   'MEDECINE_GENERALE', TRUE),
    ('M004', 'Zouari',    'Hatem', 'URGENCES',          TRUE),
    ('M005', 'Ferchichi', 'Ines',  'GERIATRIE',         TRUE);
