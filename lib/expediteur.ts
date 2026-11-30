/**
 * Adresse d'expédition des courriels (01/12/2026).
 *
 * Tous les courriels partent de la même adresse technique ; seul le NOM
 * affiché change. La règle (scripts/check-emails.mjs) : un message adressé au
 * client d'un prestataire porte le nom du prestataire, jamais « Deviso » (une
 * relance signée d'une société inconnue ressemble à de l'hameçonnage).
 *
 * `EXPEDITEUR_DEVISO` est donc réservé aux messages que Deviso adresse
 * lui-même à ses utilisateurs ; check-emails le repère au même titre que
 * l'ancienne adresse écrite en clair.
 */

const ADRESSE = "noreply@getdeviso.fr";

/** « Deviso <noreply@…> » : messages de Deviso à ses propres utilisateurs. */
export const EXPEDITEUR_DEVISO = `Deviso <${ADRESSE}>`;

/** « Nom de l'entreprise <noreply@…> » : messages au nom d'un prestataire. */
export function expediteur(nom: string): string {
  return `${nom} <${ADRESSE}>`;
}
