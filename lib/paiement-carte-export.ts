import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaiementCarteExport, VersementCarteExport } from "@/lib/exports-comptables";

/**
 * Versements Stripe arrivés en banque pendant l'année (paid seulement : un
 * versement échoué n'est jamais arrivé), au montant exact du virement.
 */
export async function versementsCarteDeLAnnee(
  db: Pick<SupabaseClient, "from">,
  workspaceId: string,
  annee: string,
): Promise<VersementCarteExport[]> {
  const { data, error } = await db
    .from("versements_carte")
    .select("payout_id, montant, arrive_le")
    .eq("user_id", workspaceId)
    .eq("statut", "paid")
    .gte("arrive_le", `${annee}-01-01T00:00:00+01:00`)
    .lt("arrive_le", `${Number(annee) + 1}-01-01T00:00:00+01:00`)
    .order("arrive_le", { ascending: true });
  if (error) throw new Error(`Lecture des versements Stripe : ${error.message}`);
  return (data ?? []).map((v) => ({ payout_id: v.payout_id, montant: Number(v.montant), arrive_le: v.arrive_le }));
}

/**
 * Joint à chaque facture exportée (FEC, Quadra, archive) son paiement par
 * carte, s'il y en a un, pour que le règlement passe par le compte d'attente
 * des paiements par carte, avec les frais et le versement (lib/exports-comptables.ts).
 *
 * Un seul paiement par facture est attendu ; s'il y en a plusieurs (double
 * paiement remboursé), le premier, celui qui a marqué la facture payée, compte.
 */
export async function joindrePaiementsCarte<T extends { id: string; payment_mode?: string | null }>(
  db: Pick<SupabaseClient, "from">,
  factures: T[],
): Promise<(T & { carte: PaiementCarteExport | null })[]> {
  const ids = factures.filter((f) => f.payment_mode === "carte").map((f) => f.id);
  const parFacture = new Map<string, PaiementCarteExport>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db
      .from("paiements_carte")
      .select("invoice_id, frais, net, payout_id, verse_le, paye_le")
      .in("invoice_id", ids.slice(i, i + 200))
      .order("paye_le", { ascending: true });
    if (error) throw new Error(`Lecture des paiements par carte : ${error.message}`);
    for (const p of data ?? []) {
      if (parFacture.has(p.invoice_id)) continue;
      parFacture.set(p.invoice_id, {
        frais: p.frais === null ? null : Number(p.frais),
        net: p.net === null ? null : Number(p.net),
        payout_id: p.payout_id,
        verse_le: p.verse_le,
      });
    }
  }
  return factures.map((f) => ({ ...f, carte: parFacture.get(f.id) ?? null }));
}
