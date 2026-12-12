import type { Anomalie, CodeAnomalie } from "@/lib/cabinet-dossiers";
import type { Action } from "@/lib/tableau-de-bord";

/**
 * Les points de conformité que le TITULAIRE peut corriger, dans son « À faire »
 * (12/12/2026). Mêmes règles que l'espace cabinet (lib/cabinet-dossiers.ts) :
 * un indépendant sans expert-comptable n'en voyait aucun.
 *
 * Laissés de côté, volontairement : ce que l'Accueil dit déjà (factures en
 * retard, seuil de franchise) et ce qui ne se corrige pas (ancien trou de
 * numérotation, inactivité, facture ancienne payée sans date).
 */
const TEXTES: Record<CodeAnomalie, (nb: number) => Omit<Action, "ton">> = {
  non_raccorde: () => ({ titre: "Raccorder votre entreprise", detail: "Recevoir les factures électroniques est obligatoire depuis le 1er septembre 2026", bouton: "Raccorder", lien: "/profil#raccordement" }),
  non_joignable: () => ({ titre: "Ouvrir votre ligne d'annuaire", detail: "Vous êtes raccordé, mais vos fournisseurs ne peuvent pas encore vous trouver", bouton: "Ouvrir", lien: "/profil#raccordement" }),
  echec_plateforme: (n) => ({ titre: n > 1 ? `Corriger ${n} factures refusées ou rejetées` : "Corriger une facture refusée ou rejetée", detail: "Le motif est indiqué dans la facture", bouton: "Voir", lien: "/invoices" }),
  tva_en_franchise: (n) => ({ titre: n > 1 ? `${n} factures portent de la TVA` : "Une facture porte de la TVA", detail: "Votre profil indique la franchise en base : vérifiez votre régime de TVA", bouton: "Vérifier", lien: "/profil#statut-tva" }),
  sans_periodicite: () => ({ titre: "Indiquer votre rythme de déclaration de TVA", detail: "Sans lui, vos échéances de TVA ne peuvent pas s'afficher", bouton: "Compléter", lien: "/profil#statut-tva" }),
  regime_simplifie: () => ({ titre: "Changer votre rythme de déclaration de TVA", detail: "Le régime simplifié disparaît au 1er janvier 2027 : passez au trimestriel", bouton: "Modifier", lien: "/profil#statut-tva" }),
  siret_manquant: () => ({ titre: "Renseigner votre SIRET", detail: "Il est nécessaire aux factures électroniques", bouton: "Compléter", lien: "/profil#legal" }),
  siret_invalide: () => ({ titre: "Corriger votre SIRET", detail: "Le numéro saisi est faux, vos factures risquent d'être rejetées", bouton: "Corriger", lien: "/profil#legal" }),
  tva_numero: () => ({ titre: "Corriger votre numéro de TVA", detail: "Il ne correspond pas à votre SIREN", bouton: "Corriger", lien: "/profil#legal" }),
};

/** Points rouges d'abord (à placer en tête), puis les autres (en fin de liste). */
export function pointsTitulaire(anomalies: Anomalie[]): { urgents: Action[]; autres: Action[] } {
  const urgents: Action[] = [];
  const autres: Action[] = [];
  for (const a of anomalies) {
    if (!a.code || a.nb === 0) continue;
    const action: Action = { ton: a.niveau === "rouge" ? "retard" : "neutre", ...TEXTES[a.code](a.nb ?? 1) };
    (a.niveau === "rouge" ? urgents : autres).push(action);
  }
  return { urgents, autres };
}
