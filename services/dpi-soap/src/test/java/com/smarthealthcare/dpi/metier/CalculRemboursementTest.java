package com.smarthealthcare.dpi.metier;

import com.smarthealthcare.dpi.domaine.LettreCle;
import com.smarthealthcare.dpi.domaine.MotifTaux;
import com.smarthealthcare.dpi.metier.CalculRemboursement.LigneDemandee;
import com.smarthealthcare.dpi.metier.CalculRemboursement.Resultat;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Tests unitaires du calcul de remboursement CNAM (aucun Spring, aucune base). */
class CalculRemboursementTest {

    private static BigDecimal tnd(String v) {
        return new BigDecimal(v);
    }

    private static LigneDemandee ligne(String code, LettreCle lettre, String coefficient, String valeur, int quantite, String taux) {
        return new LigneDemandee(code, code, lettre, tnd(coefficient), tnd(valeur), quantite, tnd(taux));
    }

    private static final LigneDemandee CONSULTATION_80 = ligne("C", LettreCle.C, "1", "45.000", 1, "80");
    private static final LigneDemandee SPECIALISTE_80 = ligne("CS", LettreCle.CS, "1", "60.000", 1, "80");
    private static final LigneDemandee ECG_50 = ligne("K-ECG", LettreCle.K, "8", "2.500", 1, "50");
    private static final LigneDemandee RADIO_50 = ligne("Z-THORAX", LettreCle.Z, "20", "1.500", 1, "50");

    @Test
    @DisplayName("Taux 80 % sans plafond : 45 TND → 36 CNAM / 9 ticket modérateur")
    void tauxStandard80() {
        Resultat r = CalculRemboursement.calculer(List.of(CONSULTATION_80), false, null);
        assertThat(r.montantTotal()).isEqualByComparingTo("45.000");
        assertThat(r.partCnam()).isEqualByComparingTo("36.000");
        assertThat(r.partPatient()).isEqualByComparingTo("9.000");
        assertThat(r.lignes().get(0).motif()).isEqualTo(MotifTaux.STANDARD);
        assertThat(r.plafondRestantApres()).isNull();
    }

    @Test
    @DisplayName("Tarif = coefficient × valeur de la lettre-clé : K8 × 2,500 = 20 TND, à 50 %")
    void tarifParLettreCleEtTaux50() {
        Resultat r = CalculRemboursement.calculer(List.of(ECG_50), false, null);
        assertThat(r.montantTotal()).isEqualByComparingTo("20.000");
        assertThat(r.partCnam()).isEqualByComparingTo("10.000");
        assertThat(r.lignes().get(0).taux()).isEqualByComparingTo("50");
    }

    @Test
    @DisplayName("Quantité : 3 × B120 à 0,270 = 97,200 TND")
    void quantite() {
        Resultat r = CalculRemboursement.calculer(List.of(ligne("B-TROPO", LettreCle.B, "120", "0.270", 3, "80")), false, null);
        assertThat(r.montantTotal()).isEqualByComparingTo("97.200");
        assertThat(r.partCnam()).isEqualByComparingTo("77.760");
    }

    @Test
    @DisplayName("ALD : 100 %, motif ALD, et le plafond n'est pas consommé")
    void aldCentPourCentHorsPlafond() {
        Resultat r = CalculRemboursement.calculer(List.of(SPECIALISTE_80, ECG_50), true, tnd("10.000"));
        assertThat(r.partCnam()).isEqualByComparingTo("80.000");
        assertThat(r.partPatient()).isEqualByComparingTo("0.000");
        assertThat(r.lignes()).allSatisfy(l -> {
            assertThat(l.motif()).isEqualTo(MotifTaux.ALD);
            assertThat(l.taux()).isEqualByComparingTo("100");
        });
        assertThat(r.plafondRestantApres()).isEqualByComparingTo("10.000");
    }

    @Test
    @DisplayName("Plafond presque atteint : la part CNAM est limitée au reste (cas P004)")
    void plafondPartiel() {
        Resultat r = CalculRemboursement.calculer(List.of(SPECIALISTE_80), false, tnd("41.400"));
        assertThat(r.partCnam()).isEqualByComparingTo("41.400");      // au lieu de 48
        assertThat(r.partPatient()).isEqualByComparingTo("18.600");
        assertThat(r.plafondRestantApres()).isEqualByComparingTo("0.000");
    }

    @Test
    @DisplayName("Le plafond se consomme ligne après ligne, dans l'ordre de la feuille")
    void plafondConsommeLigneParLigne() {
        Resultat r = CalculRemboursement.calculer(List.of(SPECIALISTE_80, RADIO_50), false, tnd("50.000"));
        assertThat(r.lignes().get(0).partCnam()).isEqualByComparingTo("48.000");
        assertThat(r.lignes().get(1).partCnam()).isEqualByComparingTo("2.000");   // 15 dus, il ne reste que 2
        assertThat(r.lignes().get(1).partPatient()).isEqualByComparingTo("28.000");
        assertThat(r.plafondRestantApres()).isEqualByComparingTo("0.000");
    }

    @Test
    @DisplayName("Plafond épuisé (ou négatif) : la part CNAM est nulle")
    void plafondEpuise() {
        assertThat(CalculRemboursement.calculer(List.of(CONSULTATION_80), false, tnd("0")).partCnam()).isEqualByComparingTo("0");
        assertThat(CalculRemboursement.calculer(List.of(CONSULTATION_80), false, tnd("-5")).partCnam()).isEqualByComparingTo("0");
    }

    @Test
    @DisplayName("Arrondi au millime, demi supérieur : 0,135 × 50 % = 0,0675 → 0,068")
    void arrondiHalfUp() {
        Resultat r = CalculRemboursement.calculer(List.of(ligne("X", LettreCle.B, "1", "0.135", 1, "50")), false, null);
        assertThat(r.partCnam()).isEqualByComparingTo("0.068");
        assertThat(r.partPatient()).isEqualByComparingTo("0.067");
        assertThat(r.partCnam().add(r.partPatient())).isEqualByComparingTo(r.montantTotal());
    }

    @Test
    @DisplayName("Invariant : part CNAM + part patient = montant, pour chaque ligne et au total")
    void invariantSomme() {
        Resultat r = CalculRemboursement.calculer(List.of(CONSULTATION_80, SPECIALISTE_80, ECG_50, RADIO_50), false, tnd("70"));
        r.lignes().forEach(l -> assertThat(l.partCnam().add(l.partPatient())).isEqualByComparingTo(l.montant()));
        assertThat(r.partCnam().add(r.partPatient())).isEqualByComparingTo(r.montantTotal());
    }

    @Test
    void entreesInvalides() {
        assertThatThrownBy(() -> CalculRemboursement.calculer(List.of(), false, null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CalculRemboursement.calculer(List.of(ligne("C", LettreCle.C, "1", "45", 0, "80")), false, null))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("Certification : empreinte SHA-256 stable et sensible au moindre changement")
    void certification() {
        String e1 = Certification.empreinte("FS-2026-000001|36.000");
        assertThat(e1).hasSize(64).matches("[0-9a-f]+");
        assertThat(Certification.empreinte("FS-2026-000001|36.000")).isEqualTo(e1);
        assertThat(Certification.empreinte("FS-2026-000001|36.001")).isNotEqualTo(e1);
    }
}
