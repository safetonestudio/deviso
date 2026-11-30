/**
 * Libellés et couleurs des statuts de devis et de factures (01/12/2026).
 *
 * Source unique : auparavant recopiés dans sept écrans, avec des écarts (un
 * devis ouvert par le client s'affichait « Vu » ou « Consulté », en orange ou
 * en violet selon l'écran). Changer un libellé ou un ton ici le change partout.
 *
 * Le ton porte le sens, les classes en découlent :
 *   neutre    brouillon, rien n'est parti ;
 *   info      envoyé, en attente du client ;
 *   attention consulté : le client a ouvert, c'est le moment de relancer ;
 *   succes    signé, payé ;
 *   danger    refusé, annulé.
 *
 * Pur (aucune dépendance serveur) : importable par les composants clients.
 * Les classes sont écrites en entier (jamais assemblées) pour que Tailwind les
 * trouve en lisant ce fichier.
 *
 * Hors de ce fichier, volontairement : « Émise » de l'espace cabinet (le mot du
 * comptable pour une facture numérotée), et les états de la plateforme agréée
 * ou de Chorus Pro (lib/superpdp-statuts.ts, lib/chorus-etats.ts).
 */

export type TonStatut = "neutre" | "info" | "attention" | "succes" | "danger";

export interface Statut {
  libelle: string;
  ton: TonStatut;
}

export const STATUTS_DEVIS: Record<string, Statut> = {
  draft: { libelle: "Brouillon", ton: "neutre" },
  sent: { libelle: "Envoyé", ton: "info" },
  viewed: { libelle: "Consulté", ton: "attention" },
  signed: { libelle: "Signé", ton: "succes" },
  declined: { libelle: "Refusé", ton: "danger" },
};

export const STATUTS_FACTURE: Record<string, Statut> = {
  draft: { libelle: "Brouillon", ton: "neutre" },
  sent: { libelle: "Envoyée", ton: "info" },
  paid: { libelle: "Payée", ton: "succes" },
  cancelled: { libelle: "Annulée", ton: "danger" },
};

/** Statut d'un devis ; un statut inconnu s'affiche tel quel, en neutre. */
export function statutDevis(status: string): Statut {
  return STATUTS_DEVIS[status] ?? { libelle: status, ton: "neutre" };
}

/** Statut d'une facture ; un statut inconnu s'affiche tel quel, en neutre. */
export function statutFacture(status: string): Statut {
  return STATUTS_FACTURE[status] ?? { libelle: status, ton: "neutre" };
}

/** Fond et texte d'une pastille sans bordure. */
export const CLASSES_TON: Record<TonStatut, string> = {
  neutre: "bg-ds-elevated text-gray-400",
  info: "bg-blue-500/10 text-blue-400",
  attention: "bg-amber-500/10 text-amber-400",
  succes: "bg-emerald-500/10 text-emerald-400",
  danger: "bg-red-500/10 text-red-400",
};

/** Fond, texte et bordure d'une pastille bordée (listes dépliables, équipe). */
export const CLASSES_TON_BORDURE: Record<TonStatut, string> = {
  neutre: "bg-ds-elevated text-gray-400 border-ds-border",
  info: "bg-blue-500/10 text-blue-400 border-blue-500/20",
  attention: "bg-amber-500/10 text-amber-400 border-amber-500/20",
  succes: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  danger: "bg-red-500/10 text-red-400 border-red-500/20",
};
