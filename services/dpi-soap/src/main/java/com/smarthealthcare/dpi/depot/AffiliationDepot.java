package com.smarthealthcare.dpi.depot;

import com.smarthealthcare.dpi.domaine.Affiliation;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Optional;

public interface AffiliationDepot extends JpaRepository<Affiliation, Long> {

    @Query("select a from Affiliation a join fetch a.patient join fetch a.priseEnCharge where a.patient.identifiant = :patientId")
    Optional<Affiliation> findByPatientId(@Param("patientId") String patientId);

    /**
     * Verrou pessimiste sur l'affiliation pendant l'émission d'une feuille : deux
     * émissions simultanées pour le même assuré ne peuvent pas consommer deux fois le
     * même reste de plafond.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select a from Affiliation a where a.patient.identifiant = :patientId")
    Optional<Affiliation> verrouillerParPatientId(@Param("patientId") String patientId);
}
