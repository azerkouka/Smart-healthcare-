package com.smarthealthcare.dpi.depot;

import com.smarthealthcare.dpi.domaine.Medecin;
import org.springframework.data.jpa.repository.JpaRepository;

public interface MedecinDepot extends JpaRepository<Medecin, String> {
}
