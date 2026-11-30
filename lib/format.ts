/**
 * Formatage d'affichage des montants et des dates (29/11/2026).
 *
 * Source unique des formats d'écran les plus courants, auparavant recopiés
 * dans une vingtaine de pages et composants. Chaque fonction reproduit À
 * L'IDENTIQUE une variante qui existait : n'en changer une que pour changer
 * l'affichage partout où elle sert.
 *
 * Pur (aucune dépendance serveur) : importable par les composants clients.
 *
 * Hors de ce fichier, volontairement :
 *  - `fmtMontant` / `fmtDateDoc` (lib/facture-contenu.ts) : format des PDF,
 *    séparateur de milliers normalisé pour Helvetica ;
 *  - les dates sans fuseau (cabinet/[id], exports comptables) : les passer à
 *    l'heure de Paris changerait la date affichée autour de minuit ;
 *  - les montants en devise étrangère (achats internationaux).
 */

const EUROS = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const EUROS_ENTIERS = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});

/** « 1 234,50 € » : deux décimales. */
export function euros(n: number): string {
  return EUROS.format(n);
}

/** « 1 235 € » : arrondi à l'euro, pour les tableaux de bord et les statistiques. */
export function eurosEntiers(n: number): string {
  return EUROS_ENTIERS.format(n);
}

const PARIS = "Europe/Paris";

/** « 29/11/2026 », heure de Paris. */
export function dateCourte(d: string): string {
  return new Date(d).toLocaleDateString("fr-FR", { timeZone: PARIS });
}

/**
 * « 01/12/2026 00:27 », heure de Paris. Le serveur en production tourne en
 * UTC : sans fuseau, un horodatage s'affichait avec une heure de retard (deux
 * en été), et la veille entre minuit et une heure.
 */
export function dateHeure(d: string): string {
  return new Date(d).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: PARIS });
}

/** « 29 nov. 2026 », heure de Paris. */
export function dateMoisCourt(d: string): string {
  return new Date(d).toLocaleDateString("fr-FR", {
    timeZone: PARIS,
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/** « 29 novembre 2026 », heure de Paris. */
export function dateLongue(d: string): string {
  return new Date(d).toLocaleDateString("fr-FR", {
    timeZone: PARIS,
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}
