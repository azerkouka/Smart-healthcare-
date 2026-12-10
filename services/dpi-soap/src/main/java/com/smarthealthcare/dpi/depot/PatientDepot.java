package com.smarthealthcare.dpi.depot;

import com.smarthealthcare.dpi.domaine.Patient;
import org.springframework.data.jpa.repository.JpaRepository;

public interface PatientDepot extends JpaRepository<Patient, String> {
}
