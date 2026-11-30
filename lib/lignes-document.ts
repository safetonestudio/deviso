import { produitArrondi, arrondi2 } from "./montants.ts";
import { TAUX_FRANCAIS } from "./achats-tva.ts";

/**
 * Lignes d'un document de vente (facture, devis, modèle récurrent) : leur
 * total et leur contrôle, en un seul endroit.
 *
 * Pourquoi ce fichier (revue du 01/12/2026). Quatre routes recalculaient le
 * total d'une ligne avec `Math.round(q × pu × 100) / 100`, la règle que
 * `scripts/test-montants.ts` démontre fausse sur les demi-centimes, alors que
 * l'écran, lui, utilise `produitArrondi`. Une demi-heure à 2,01 € s'affichait
 * 1,01 € et s'enregistrait 1,00 € : le PDF et le Factur-X ne disaient pas ce
 * que l'utilisateur avait vu. Le tirage de `scripts/e2e/montants-serveur.mjs`
 * trouve des dizaines de milliers de couples quantité × prix concernés.
 *
 * Et rien ne bornait les valeurs : une facture acceptait un taux de 250 % ou
 * de -20 %, et un prix de 1e308 donnait une ligne au total vide et une facture
 * à 0 €.
 */

/** Taux de TVA qu'une vente française peut porter : les taux légaux, et 0 (franchise, exonération). */
export const TAUX_VENTE: readonly number[] = [...TAUX_FRANCAIS, 0];

/** Au-delà, ce n'est pas une saisie, c'est une erreur ou une attaque. */
export const MONTANT_MAX = 1_000_000_000;

type LigneBrute = { quantity?: unknown; unit_price?: unknown; total?: unknown; tva_rate?: unknown };

/** Total HT d'une ligne, exact au centime : quantité × prix quand les deux sont donnés. */
export function totalLigne(item: LigneBrute): number {
  const q = Number(item.quantity);
  const pu = Number(item.unit_price);
  if (item.quantity !== undefined && item.unit_price !== undefined && Number.isFinite(q) && Number.isFinite(pu)) {
    return produitArrondi(q, pu);
  }
  return arrondi2(Number(item.total) || 0);
}

export type ControleLignes = { ok: true } | { ok: false; erreur: "TAUX_INVALIDE" | "MONTANT_INVALIDE"; message: string };

/**
 * Refuse un taux hors des taux légaux, et toute quantité, tout prix ou total
 * non fini ou démesuré. `taux` est le taux du document ; `undefined` s'il
 * n'est pas modifié par la requête.
 */
export function controlerLignes(items: unknown, taux?: unknown): ControleLignes {
  // `null` ou "" ne valent pas 0 : un taux envoyé vide est une erreur, pas une franchise.
  const tauxValide = (t: unknown) => t !== null && t !== "" && TAUX_VENTE.includes(Number(t));
  if (taux !== undefined && !tauxValide(taux)) {
    return { ok: false, erreur: "TAUX_INVALIDE", message: `Taux de TVA invalide : choisissez parmi ${TAUX_VENTE.join(", ")} %.` };
  }
  for (const l of (Array.isArray(items) ? items : []) as LigneBrute[]) {
    if (l?.tva_rate !== undefined && l?.tva_rate !== null && !tauxValide(l.tva_rate)) {
      return { ok: false, erreur: "TAUX_INVALIDE", message: `Taux de TVA de ligne invalide : choisissez parmi ${TAUX_VENTE.join(", ")} %.` };
    }
    for (const v of [l?.quantity, l?.unit_price, l?.total]) {
      if (v === undefined || v === null) continue;
      const n = Number(v);
      if (!Number.isFinite(n) || Math.abs(n) > MONTANT_MAX) {
        return { ok: false, erreur: "MONTANT_INVALIDE", message: "Une quantité ou un prix est invalide ou démesuré." };
      }
    }
    // Quantité et prix bornés un à un, leur PRODUIT aussi : 1e9 × 1e9 passait,
    // puis l'écriture échouait sur la colonne numeric(12,2), après numérotation.
    if (Math.abs(totalLigne(l ?? {})) > MONTANT_MAX) {
      return { ok: false, erreur: "MONTANT_INVALIDE", message: "Le montant d'une ligne est démesuré." };
    }
  }
  return { ok: true };
}
