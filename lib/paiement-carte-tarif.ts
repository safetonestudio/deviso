// Sans dépendance serveur : importé par l'écran d'activation (composant client).

/** Frais en euros lisibles, pour l'écran d'activation (tarif Stripe standard). */
export const TARIF_CARTE = {
  particulier: { pourcent: 1.5, fixe: 0.25 },
  professionnelle: { pourcent: 2.8, fixe: 0.25 },
} as const;

export function fraisEstimes(ttc: number, sorte: keyof typeof TARIF_CARTE): number {
  const t = TARIF_CARTE[sorte];
  return Math.round((ttc * t.pourcent + t.fixe * 100)) / 100;
}
