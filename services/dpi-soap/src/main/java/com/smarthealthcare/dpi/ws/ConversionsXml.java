package com.smarthealthcare.dpi.ws;

import javax.xml.datatype.DatatypeConfigurationException;
import javax.xml.datatype.DatatypeConstants;
import javax.xml.datatype.DatatypeFactory;
import javax.xml.datatype.XMLGregorianCalendar;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;

/** Conversions entre java.time (domaine) et XMLGregorianCalendar (classes JAXB générées). */
public final class ConversionsXml {

    private static final DatatypeFactory FABRIQUE;

    static {
        try {
            FABRIQUE = DatatypeFactory.newInstance();
        } catch (DatatypeConfigurationException e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    private ConversionsXml() {
    }

    /** xs:date sans fuseau, par exemple 2026-11-24. */
    public static XMLGregorianCalendar date(LocalDate date) {
        return date == null ? null : FABRIQUE.newXMLGregorianCalendar(date.toString());
    }

    /** xs:dateTime avec décalage horaire, à la milliseconde. */
    public static XMLGregorianCalendar dateHeure(OffsetDateTime instant) {
        return instant == null ? null : FABRIQUE.newXMLGregorianCalendar(
                instant.truncatedTo(ChronoUnit.MILLIS).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME));
    }

    public static LocalDate versDate(XMLGregorianCalendar x) {
        return LocalDate.of(x.getYear(), x.getMonth(), x.getDay());
    }

    /** Un xs:dateTime sans fuseau est interprété dans le fuseau du service (Africa/Tunis). */
    public static OffsetDateTime versDateHeure(XMLGregorianCalendar x, ZoneId fuseauParDefaut) {
        if (x == null) {
            return null;
        }
        if (x.getTimezone() == DatatypeConstants.FIELD_UNDEFINED) {
            int secondes = x.getSecond() == DatatypeConstants.FIELD_UNDEFINED ? 0 : x.getSecond();
            return LocalDateTime.of(x.getYear(), x.getMonth(), x.getDay(), x.getHour(), x.getMinute(), secondes)
                    .atZone(fuseauParDefaut).toOffsetDateTime();
        }
        return x.toGregorianCalendar().toZonedDateTime().toOffsetDateTime();
    }
}
