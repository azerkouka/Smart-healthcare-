-- =============================================================================
-- Données de démo : 10 patients aux situations variées (voir docs/CONCEPTION.md § 6).
-- L'historique des actes n'est PAS écrit en SQL : il est généré au démarrage par
-- InitialisationDonneesDemo via le vrai service de facturation, de sorte que les
-- montants, plafonds et empreintes sont calculés par la logique métier elle-même.
-- =============================================================================

INSERT INTO patient (identifiant, nom, prenom, date_naissance, sexe) VALUES
    ('P001', 'Ben Salah', 'Mohamed', DATE '1959-03-12', 'M'),
    ('P002', 'Trabelsi',  'Fatma',   DATE '1954-07-21', 'F'),
    ('P003', 'Gharbi',    'Ali',     DATE '1981-01-05', 'M'),
    ('P004', 'Jlassi',    'Amel',    DATE '1988-09-14', 'F'),
    ('P005', 'Mansouri',  'Karim',   DATE '1972-04-30', 'M'),
    ('P006', 'Hamdi',     'Sonia',   DATE '1997-02-18', 'F'),
    ('P007', 'Chaabane',  'Habib',   DATE '1945-11-02', 'M'),
    ('P008', 'Bouazizi',  'Nour',    DATE '1992-06-08', 'F'),
    ('P009', 'Khelifi',   'Youssef', DATE '1965-12-19', 'M'),
    ('P010', 'Ayari',     'Lina',    DATE '2018-05-25', 'F');

-- Affiliations : P010 est l'ayant droit (rang /02) de l'assurée P006 (rang /00)
INSERT INTO affiliation (patient_id, numero_affilie, filiere, code_prise_en_charge, statut_droits, date_fin_droits) VALUES
    ('P001', '10234567/00', 'PUBLIQUE',      'PEC-PUB',  'OUVERTS',   DATE '2027-12-31'),
    ('P002', '10345678/00', 'PRIVEE',        'PEC-PRIV', 'OUVERTS',   DATE '2027-12-31'),
    ('P003', '10456789/00', 'PUBLIQUE',      'PEC-PUB',  'FERMES',    DATE '2026-03-31'),
    ('P004', '10567890/00', 'PRIVEE',        'PEC-PRIV', 'OUVERTS',   DATE '2027-12-31'),
    ('P005', '10678901/00', 'REMBOURSEMENT', 'PEC-REMB', 'OUVERTS',   DATE '2027-12-31'),
    ('P006', '10789012/00', 'PUBLIQUE',      'PEC-PUB',  'OUVERTS',   DATE '2027-12-31'),
    ('P007', '10890123/00', 'PUBLIQUE',      'PEC-PUB',  'OUVERTS',   DATE '2027-12-31'),
    ('P008', '10901234/00', 'PRIVEE',        'PEC-PRIV', 'SUSPENDUS', DATE '2027-12-31'),
    ('P009', '11012345/00', 'REMBOURSEMENT', 'PEC-REMB', 'OUVERTS',   DATE '2027-12-31'),
    ('P010', '10789012/02', 'PUBLIQUE',      'PEC-PUB',  'OUVERTS',   DATE '2027-12-31');

-- Affections longue durée (codes simulés)
INSERT INTO affection_longue_duree (patient_id, code, libelle, date_debut, date_fin) VALUES
    ('P001', 'ALD-05', 'Cardiopathie ischémique (post-infarctus)',     DATE '2023-06-01', NULL),
    ('P002', 'ALD-14', 'Insuffisance respiratoire chronique (BPCO)',   DATE '2021-02-15', NULL),
    ('P007', 'ALD-12', 'Hypertension artérielle sévère',               DATE '2019-09-10', NULL),
    ('P009', 'ALD-05', 'Cardiopathie (ALD expirée)',                   DATE '2020-01-01', DATE '2024-12-31');
