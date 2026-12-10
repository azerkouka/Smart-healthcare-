package com.smarthealthcare.dpi.depot;

import com.smarthealthcare.dpi.domaine.FeuilleDeSoins;
import com.smarthealthcare.dpi.domaine.LigneFeuille;
import com.smarthealthcare.dpi.domaine.MotifTaux;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;

public interface FeuilleDeSoinsDepot extends JpaRepository<FeuilleDeSoins, String> {

    Optional<FeuilleDeSoins> findByReferenceExterne(String referenceExterne);

    @Query(value = "SELECT nextval('seq_feuille_de_soins')", nativeQuery = true)
    long prochainNumero();

    /**
     * Plafond consommé : somme des parts CNAM des lignes au taux STANDARD (les lignes
     * ALD sont hors plafond) dont la date de soins tombe dans la période (année civile).
     */
    @Query("""
           select coalesce(sum(l.partCnam), 0) from LigneFeuille l
           where l.feuille.patient.identifiant = :patientId
             and l.motifTaux = :motif
             and l.feuille.dateSoins >= :debut and l.feuille.dateSoins < :fin
           """)
    BigDecimal sommePartCnam(@Param("patientId") String patientId, @Param("motif") MotifTaux motif,
                             @Param("debut") OffsetDateTime debut, @Param("fin") OffsetDateTime fin);

    @Query("""
           select l from LigneFeuille l join fetch l.feuille f
           where f.patient.identifiant = :patientId and f.dateSoins >= :debut and f.dateSoins < :fin
           order by f.dateSoins, f.numero, l.ordre
           """)
    List<LigneFeuille> lignesDeLaPeriode(@Param("patientId") String patientId,
                                         @Param("debut") OffsetDateTime debut, @Param("fin") OffsetDateTime fin);
}
