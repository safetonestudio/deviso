import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Limite de débit de la page publique de paiement (/regler). Chaque clic
 * « Payer par carte » et chaque retour de Stripe interrogent Stripe sur le
 * compte de l'utilisateur : sans limite, un robot muni d'un lien pouvait
 * épuiser son quota d'appels Stripe.
 *
 * Par fenêtre de 10 minutes : 20 appels par adresse IP et par facture, 60
 * par adresse IP toutes factures (plusieurs clients derrière une même
 * connexion d'entreprise). Bien au-delà d'un usage humain.
 *
 * En cas de panne de la base, on laisse passer : la limite ne doit jamais
 * empêcher un vrai client de payer.
 */
export const LIMITE_PAR_FACTURE = 20;
export const LIMITE_PAR_IP = 60;

export function ipDe(h: Headers): string {
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "inconnue";
}

export async function visiteAutorisee(ip: string, invoiceId: string): Promise<boolean> {
  const fenetre = new Date(Math.floor(Date.now() / 600_000) * 600_000).toISOString();
  try {
    const db = createAdminClient();
    const [parFacture, parIp] = await Promise.all([
      db.rpc("compter_visite_regler", { p_cle: `ip-facture:${ip}:${invoiceId}`, p_fenetre: fenetre }),
      db.rpc("compter_visite_regler", { p_cle: `ip:${ip}`, p_fenetre: fenetre }),
    ]);
    if (parFacture.error || parIp.error) {
      console.error("[regler] limite de débit illisible", parFacture.error?.message ?? parIp.error?.message);
      return true;
    }
    return Number(parFacture.data) <= LIMITE_PAR_FACTURE && Number(parIp.data) <= LIMITE_PAR_IP;
  } catch (e) {
    console.error("[regler] limite de débit", e);
    return true;
  }
}
