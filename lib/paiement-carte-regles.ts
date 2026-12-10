import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Paiement par carte des factures : règles pures, sans base ni Stripe.
 *
 * Séparées de `lib/paiement-carte.ts` pour être rejouées par `test:carte` sans
 * réseau. Décisions de Selim (09/12/2026) : aucune commission de Deviso, toutes
 * les formules, montage Stripe Connect où le paiement naît sur le compte Stripe
 * de l'utilisateur (Deviso ne détient jamais les fonds).
 */

export type CompteCarte = {
  stripe_account_id: string;
  livemode: boolean;
  charges_enabled: boolean;
  carte_active: boolean;
  carte_plafond: number | string | null;
};

export type FactureCarte = {
  status: string;
  invoice_type: string | null;
  total_ttc: number | string | null;
  carte_retiree?: boolean | null;
  /** Un avoir (non brouillon) annule tout ou partie de cette facture. */
  avoir_emis?: boolean | null;
  /** Un paiement par carte au montant de la facture, non remboursé, est déjà reçu. */
  deja_payee_carte?: boolean | null;
};

/** Vrai si la clé Stripe en service est une clé réelle. */
export function cleReelle(cle: string | undefined = process.env.STRIPE_SECRET_KEY): boolean {
  return Boolean(cle && (cle.startsWith("sk_live_") || cle.startsWith("rk_live_")));
}

/** Montant TTC en centimes, arrondi au centime (Stripe compte en entiers). */
export function enCentimes(ttc: number | string | null | undefined): number {
  return Math.round(Number(ttc ?? 0) * 100);
}

export type RaisonSansCarte =
  | "pas_de_compte"
  | "autre_mode"
  | "compte_incomplet"
  | "carte_desactivee"
  | "retiree_de_la_facture"
  | "pas_envoyee"
  | "avoir"
  | "annulee_par_avoir"
  | "montant_nul"
  | "deja_payee_carte"
  | "au_dela_du_plafond";

/**
 * La carte est-elle proposée pour cette facture ? Une seule règle, lue par
 * l'écran, les courriels, la page publique et la création de la session :
 * jamais un bouton affiché puis refusé, ni l'inverse.
 */
export function carteProposee(
  facture: FactureCarte,
  compte: CompteCarte | null,
  reelle: boolean = cleReelle(),
): { ok: true } | { ok: false; raison: RaisonSansCarte } {
  if (!compte) return { ok: false, raison: "pas_de_compte" };
  // Un compte créé avec la clé de test n'existe pas pour la clé réelle, et
  // inversement : on ne mélange jamais les deux mondes.
  if (compte.livemode !== reelle) return { ok: false, raison: "autre_mode" };
  if (!compte.charges_enabled) return { ok: false, raison: "compte_incomplet" };
  if (!compte.carte_active) return { ok: false, raison: "carte_desactivee" };
  if (facture.carte_retiree) return { ok: false, raison: "retiree_de_la_facture" };
  if (facture.invoice_type === "avoir") return { ok: false, raison: "avoir" };
  // Une facture corrigée par un avoir reste « envoyée » : la payer par carte
  // déclarerait l'encaissement d'une facture annulée (revue du 09/12).
  if (facture.avoir_emis) return { ok: false, raison: "annulee_par_avoir" };
  if (facture.status !== "sent") return { ok: false, raison: "pas_envoyee" };
  // Un paiement par carte est déjà reçu (facture pas encore relue « payée »,
  // ou repassée « envoyée » à la main) : ni bouton, ni lien dans un courriel,
  // ni relance avec la carte. Le client ne paie pas deux fois.
  if (facture.deja_payee_carte) return { ok: false, raison: "deja_payee_carte" };
  const ttc = Number(facture.total_ttc ?? 0);
  // Stripe refuse moins de 0,50 € en euros, et plus de 999 999,99 €.
  if (!(enCentimes(ttc) >= 50)) return { ok: false, raison: "montant_nul" };
  if (enCentimes(ttc) > 99_999_999) return { ok: false, raison: "au_dela_du_plafond" };
  const plafond = compte.carte_plafond === null ? null : Number(compte.carte_plafond);
  if (plafond !== null && ttc > plafond) return { ok: false, raison: "au_dela_du_plafond" };
  return { ok: true };
}

// ── Jeton du lien public ────────────────────────────────────────────────────
//
// Le lien « Payer par carte » envoyé au client porte l'identifiant de la
// facture et une signature HMAC : rien n'est stocké, et personne ne peut
// fabriquer le lien d'une autre facture. Le secret est propre à cette fonction
// (`PAIEMENT_CARTE_SECRET`), jamais une autre clé réutilisée.

function secret(): string {
  const s = process.env.PAIEMENT_CARTE_SECRET;
  if (!s || s.length < 32) {
    throw new Error("PAIEMENT_CARTE_SECRET absent ou trop court (32 caractères au moins).");
  }
  return s;
}

function signature(invoiceId: string, cle: string): string {
  return createHmac("sha256", cle).update(`regler:${invoiceId}`).digest("base64url").slice(0, 32);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function jetonCarte(invoiceId: string, cle: string = secret()): string {
  return `${invoiceId}.${signature(invoiceId, cle)}`;
}

/** L'identifiant de facture si le jeton est authentique, sinon null. */
export function lireJetonCarte(jeton: string, cle: string = secret()): string | null {
  const [id, sig] = String(jeton).split(".");
  if (!id || !sig || !UUID.test(id)) return null;
  const attendu = Buffer.from(signature(id, cle));
  const recu = Buffer.from(sig);
  if (attendu.length !== recu.length || !timingSafeEqual(attendu, recu)) return null;
  return id;
}

/** Date du jour (`YYYY-MM-DD`) à Paris pour un horodatage Stripe (secondes). */
export function jourParisDepuisStripe(secondes: number): string {
  return new Intl.DateTimeFormat("fr-CA", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(secondes * 1000));
}
