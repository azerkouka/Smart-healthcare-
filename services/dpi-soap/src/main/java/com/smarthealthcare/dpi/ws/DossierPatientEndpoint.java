package com.smarthealthcare.dpi.ws;

import com.smarthealthcare.dpi.metier.Certification;
import com.smarthealthcare.dpi.metier.ServiceAssurance;
import com.smarthealthcare.dpi.metier.ServiceFacturation;
import com.smarthealthcare.dpi.metier.ServiceGaranties;
import com.smarthealthcare.dpi.metier.ServiceHistorique;
import com.smarthealthcare.dpi.ws.generated.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ws.server.endpoint.annotation.Endpoint;
import org.springframework.ws.server.endpoint.annotation.PayloadRoot;
import org.springframework.ws.server.endpoint.annotation.RequestPayload;
import org.springframework.ws.server.endpoint.annotation.ResponsePayload;

import java.math.BigInteger;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * Endpoint SOAP du DPI : une méthode par opération du WSDL, routée sur l'élément racine
 * du message (document/literal). La couche ne contient aucune règle métier : elle
 * traduit les messages JAXB (générés depuis le XSD) vers les services, et inversement.
 * Les refus métier remontent en ErreurMetierException et deviennent des SOAP Faults
 * (voir ResolveurErreursMetier).
 */
@Endpoint
public class DossierPatientEndpoint {

    public static final String NS = "http://smart-healthcare.local/dpi/v1";
    private static final Logger journal = LoggerFactory.getLogger(DossierPatientEndpoint.class);

    private final ServiceAssurance assurance;
    private final ServiceFacturation facturation;
    private final ServiceHistorique historique;
    private final ServiceGaranties garanties;
    private final Clock horloge;

    public DossierPatientEndpoint(ServiceAssurance assurance, ServiceFacturation facturation,
                                  ServiceHistorique historique, ServiceGaranties garanties, Clock horloge) {
        this.assurance = assurance;
        this.facturation = facturation;
        this.historique = historique;
        this.garanties = garanties;
        this.horloge = horloge;
    }

    // ------------------------------------------------------------------------------------
    // verifierDroitsCNAM
    // ------------------------------------------------------------------------------------
    @PayloadRoot(namespace = NS, localPart = "VerifierDroitsCNAMRequest")
    @ResponsePayload
    public VerifierDroitsCNAMResponse verifierDroitsCNAM(@RequestPayload VerifierDroitsCNAMRequest requete) {
        journal.info("verifierDroitsCNAM patient={} acte={}", requete.getIdentifiantPatient(), requete.getCodeActe());
        ServiceAssurance.ResultatVerification r = assurance.verifierDroits(requete.getIdentifiantPatient(), requete.getCodeActe());
        VerifierDroitsCNAMResponse reponse = new VerifierDroitsCNAMResponse();
        reponse.setIdentifiantPatient(r.patientId());
        reponse.setNumeroAffilie(r.numeroAffilie());
        reponse.setFiliere(Filiere.fromValue(r.filiere().name()));
        reponse.setPriseEnCharge(r.codePriseEnCharge());
        reponse.setDateFinDroits(ConversionsXml.date(r.dateFinDroits()));
        reponse.setCodeActe(r.codeActe());
        reponse.setLibelleActe(r.libelleActe());
        reponse.setTarifConventionnel(r.tarifConventionnel());
        reponse.setTauxRemboursement(r.taux());
        reponse.setMotifTaux(MotifTaux.fromValue(r.motifTaux().name()));
        reponse.setPlafondAnnuel(r.plafondAnnuel());
        reponse.setPlafondConsomme(r.plafondConsomme());
        reponse.setPlafondRestant(r.plafondRestant());
        return reponse;
    }

    // ------------------------------------------------------------------------------------
    // emettreFeuilleDeSoins
    // ------------------------------------------------------------------------------------
    @PayloadRoot(namespace = NS, localPart = "EmettreFeuilleDeSoinsRequest")
    @ResponsePayload
    public EmettreFeuilleDeSoinsResponse emettreFeuilleDeSoins(@RequestPayload EmettreFeuilleDeSoinsRequest requete) {
        journal.info("emettreFeuilleDeSoins patient={} medecin={} actes={} ref={}", requete.getIdentifiantPatient(),
                requete.getMedecinId(), requete.getActes().getActe().size(), requete.getReferenceExterne());
        List<ServiceFacturation.ActeDemande> actes = requete.getActes().getActe().stream()
                .map(a -> new ServiceFacturation.ActeDemande(a.getCodeActe(),
                        a.getQuantite() == null ? 1 : a.getQuantite().intValueExact()))
                .toList();
        ServiceFacturation.FeuilleEmise f = facturation.emettre(new ServiceFacturation.DemandeFeuille(
                requete.getIdentifiantPatient(), requete.getMedecinId(),
                ConversionsXml.versDateHeure(requete.getDateSoins(), horloge.getZone()),
                actes, requete.getReferenceExterne()));

        FeuilleDeSoins feuille = new FeuilleDeSoins();
        feuille.setNumero(f.numero());
        feuille.setDateEmission(ConversionsXml.dateHeure(f.dateEmission().atZoneSameInstant(horloge.getZone()).toOffsetDateTime()));
        feuille.setIdentifiantPatient(f.patientId());
        feuille.setNumeroAffilie(f.numeroAffilie());
        feuille.setFiliere(Filiere.fromValue(f.filiere().name()));
        feuille.setMedecinId(f.medecinId());
        FeuilleDeSoins.Lignes lignes = new FeuilleDeSoins.Lignes();
        for (ServiceFacturation.LigneEmise l : f.lignes()) {
            LigneFeuilleDeSoins ligne = new LigneFeuilleDeSoins();
            ligne.setCodeActe(l.codeActe());
            ligne.setLibelle(l.libelle());
            ligne.setLettreCle(LettreCle.fromValue(l.lettreCle().name()));
            ligne.setCoefficient(l.coefficient());
            ligne.setValeurLettre(l.valeurLettre());
            ligne.setQuantite(BigInteger.valueOf(l.quantite()));
            ligne.setMontant(l.montant());
            ligne.setTauxRemboursement(l.taux());
            ligne.setMotifTaux(MotifTaux.fromValue(l.motifTaux().name()));
            ligne.setPartCNAM(l.partCnam());
            ligne.setPartPatient(l.partPatient());
            lignes.getLigne().add(ligne);
        }
        feuille.setLignes(lignes);
        feuille.setMontantTotal(f.montantTotal());
        feuille.setPartCNAM(f.partCnam());
        feuille.setPartPatient(f.partPatient());
        feuille.setPlafondRestantApres(f.plafondRestantApres());
        feuille.setReferenceExterne(f.referenceExterne());
        feuille.setCertificat(certificat(f.dateEmission(), f.empreinte()));

        EmettreFeuilleDeSoinsResponse reponse = new EmettreFeuilleDeSoinsResponse();
        reponse.setFeuilleDeSoins(feuille);
        return reponse;
    }

    // ------------------------------------------------------------------------------------
    // consulterHistorique
    // ------------------------------------------------------------------------------------
    @PayloadRoot(namespace = NS, localPart = "ConsulterHistoriqueRequest")
    @ResponsePayload
    public ConsulterHistoriqueResponse consulterHistorique(@RequestPayload ConsulterHistoriqueRequest requete) {
        journal.info("consulterHistorique patient={} du {} au {}", requete.getIdentifiantPatient(),
                requete.getDateDebut(), requete.getDateFin());
        ServiceHistorique.Historique h = historique.consulter(requete.getIdentifiantPatient(),
                ConversionsXml.versDate(requete.getDateDebut()), ConversionsXml.versDate(requete.getDateFin()));

        ConsulterHistoriqueResponse reponse = new ConsulterHistoriqueResponse();
        reponse.setIdentifiantPatient(h.patientId());
        reponse.setNom(h.nom());
        reponse.setPrenom(h.prenom());
        reponse.setDateNaissance(ConversionsXml.date(h.dateNaissance()));
        reponse.setDateDebut(ConversionsXml.date(h.debut()));
        reponse.setDateFin(ConversionsXml.date(h.fin()));

        ConsulterHistoriqueResponse.AffectionsLongueDuree ald = new ConsulterHistoriqueResponse.AffectionsLongueDuree();
        for (ServiceHistorique.Ald a : h.affections()) {
            AffectionLongueDuree x = new AffectionLongueDuree();
            x.setCode(a.code());
            x.setLibelle(a.libelle());
            x.setDateDebut(ConversionsXml.date(a.dateDebut()));
            x.setDateFin(ConversionsXml.date(a.dateFin()));
            ald.getAld().add(x);
        }
        reponse.setAffectionsLongueDuree(ald);

        ConsulterHistoriqueResponse.Actes actes = new ConsulterHistoriqueResponse.Actes();
        for (ServiceHistorique.ActeHistorise a : h.actes()) {
            ActeHistorique x = new ActeHistorique();
            x.setDateSoins(ConversionsXml.dateHeure(a.dateSoins()));
            x.setNumeroFeuille(a.numeroFeuille());
            x.setCodeActe(a.codeActe());
            x.setLibelle(a.libelle());
            x.setLettreCle(LettreCle.fromValue(a.lettreCle().name()));
            x.setCoefficient(a.coefficient());
            x.setQuantite(BigInteger.valueOf(a.quantite()));
            x.setMontant(a.montant());
            x.setPartCNAM(a.partCnam());
            x.setPartPatient(a.partPatient());
            x.setMedecinId(a.medecinId());
            actes.getActe().add(x);
        }
        reponse.setActes(actes);
        reponse.setTotalMontant(h.totalMontant());
        reponse.setTotalPartCNAM(h.totalPartCnam());
        reponse.setCertificat(certificat(h.dateCertification(), h.empreinte()));
        return reponse;
    }

    // ------------------------------------------------------------------------------------
    // comparerGaranties
    // ------------------------------------------------------------------------------------
    @PayloadRoot(namespace = NS, localPart = "ComparerGarantiesRequest")
    @ResponsePayload
    public ComparerGarantiesResponse comparerGaranties(@RequestPayload ComparerGarantiesRequest requete) {
        journal.info("comparerGaranties {} / {}", requete.getPriseEnChargeA(), requete.getPriseEnChargeB());
        ServiceGaranties.Comparaison c = garanties.comparer(requete.getPriseEnChargeA(), requete.getPriseEnChargeB());
        ComparerGarantiesResponse reponse = new ComparerGarantiesResponse();
        reponse.setGarantieA(garantie(c.garantieA()));
        reponse.setGarantieB(garantie(c.garantieB()));
        ComparerGarantiesResponse.Differences differences = new ComparerGarantiesResponse.Differences();
        for (ServiceGaranties.Difference d : c.differences()) {
            DifferenceGarantie x = new DifferenceGarantie();
            x.setCritere(d.critere());
            x.setLettreCle(d.lettreCle() == null ? null : LettreCle.fromValue(d.lettreCle().name()));
            x.setValeurA(d.valeurA());
            x.setValeurB(d.valeurB());
            x.setAvantage(AvantageGarantie.fromValue(d.avantage().name()));
            differences.getDifference().add(x);
        }
        reponse.setDifferences(differences);
        return reponse;
    }

    // ------------------------------------------------------------------------------------
    private static Garantie garantie(ServiceGaranties.Garantie g) {
        Garantie x = new Garantie();
        x.setCode(g.code());
        x.setLibelle(g.libelle());
        x.setFiliere(Filiere.fromValue(g.filiere().name()));
        x.setTiersPayant(g.tiersPayant());
        x.setPlafondAnnuel(g.plafondAnnuel());
        for (ServiceGaranties.TauxLettre t : g.taux()) {
            TauxParLettreCle tl = new TauxParLettreCle();
            tl.setLettreCle(LettreCle.fromValue(t.lettreCle().name()));
            tl.setCouvert(t.couvert());
            tl.setTaux(t.taux());
            x.getTaux().add(tl);
        }
        return x;
    }

    private Certificat certificat(OffsetDateTime date, String empreinte) {
        Certificat c = new Certificat();
        c.setEmetteur(Certification.EMETTEUR);
        c.setDateCertification(ConversionsXml.dateHeure(date.atZoneSameInstant(horloge.getZone()).toOffsetDateTime()));
        c.setAlgorithme(Certification.ALGORITHME);
        c.setEmpreinte(empreinte);
        return c;
    }
}
