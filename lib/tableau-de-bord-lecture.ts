/**
 * Lecture des factures et devis d'un espace pour l'Accueil et l'Activité.
 *
 * Lecture PAGINÉE : PostgREST plafonne une réponse à 1 000 lignes. L'Accueil
 * lisait toutes les factures d'un seul appel, sans limite écrite : au-delà de
 * mille, le chiffre d'affaires aurait été tronqué en silence.
 *
 * Le filtre d'espace (`user_id`) est écrit ici en plus de la RLS, et un membre
 * de l'équipe ne lit que ce qu'il a créé (`created_by`), comme ses listes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CHAMPS_DEVIS_TB, CHAMPS_FACTURES_TB, type DevisTb, type FactureTb } from "@/lib/tableau-de-bord";

async function toutLire<T>(
  client: SupabaseClient,
  table: "invoices" | "proposals",
  champs: string,
  workspaceId: string,
  membreId: string | null
): Promise<T[]> {
  const tout: T[] = [];
  for (let page = 0; page < 100; page++) {
    let q = client.from(table).select(champs).eq("user_id", workspaceId);
    if (membreId) q = q.eq("created_by", membreId);
    const { data, error } = await q.order("id", { ascending: true }).range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(`Lecture ${table} impossible : ${error.message}`);
    tout.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) break;
  }
  return tout;
}

export async function lireDonneesTb(
  client: SupabaseClient,
  workspaceId: string,
  membreId: string | null
): Promise<{ factures: FactureTb[]; devis: DevisTb[] }> {
  const [factures, devis] = await Promise.all([
    toutLire<FactureTb>(client, "invoices", CHAMPS_FACTURES_TB, workspaceId, membreId),
    toutLire<DevisTb>(client, "proposals", CHAMPS_DEVIS_TB, workspaceId, membreId),
  ]);
  return { factures, devis };
}
