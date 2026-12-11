import type { ReactNode } from "react";
import { euros } from "@/lib/format";

/**
 * Briques d'affichage de l'espace cabinet (11/12/2026).
 *
 * Une seule forme de pastille d'état pour tout l'espace (accueil, portefeuille,
 * fiche, conformité, journal, factures) : avant, chaque écran avait la sienne
 * (texte coloré seul, point, pastille). Et le montant sans son symbole, pour
 * les bandes de chiffres qui affichent « € » en plus petit à côté.
 */
export type Ton = "rouge" | "orange" | "vert" | "gris";

const PASTILLE: Record<Ton, { puce: string; point: string }> = {
  rouge: { puce: "bg-red-500/12 text-red-400 border-red-500/25", point: "bg-red-500" },
  orange: { puce: "bg-amber-500/12 text-amber-400 border-amber-500/25", point: "bg-amber-500" },
  vert: { puce: "bg-emerald-500/12 text-emerald-400 border-emerald-500/25", point: "bg-emerald-500" },
  gris: { puce: "bg-ink/5 text-gray-400 border-ds-border", point: "bg-gray-400" },
};

export function Pastille({ ton, point = true, children }: { ton: Ton; point?: boolean; children: ReactNode }) {
  const p = PASTILLE[ton];
  return (
    <span className={`inline-flex w-fit items-center gap-1.5 px-2 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap ${p.puce}`}>
      {point && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${p.point}`} aria-hidden="true" />}
      {children}
    </span>
  );
}

/** État d'un dossier, en toutes lettres. */
export const ETAT_DOSSIER = {
  rouge: { libelle: "Action requise", ton: "rouge" },
  orange: { libelle: "À surveiller", ton: "orange" },
  vert: { libelle: "À jour", ton: "vert" },
} as const satisfies Record<string, { libelle: string; ton: Ton }>;

/** « 15 480,00 » : le montant sans « € », affiché à part en plus petit. */
export const montantSeul = (n: number) => euros(n).replace(/\s*€$/, "");

/** Un zéro s'efface pour que les vrais montants ressortent. */
export const tonMontant = (n: number, ton = "text-gray-300") => (Math.abs(n) < 0.005 ? "text-gray-500" : ton);
