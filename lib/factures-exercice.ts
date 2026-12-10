import type { SupabaseClient } from "@supabase/supabase-js";
import { toutLire } from "@/lib/achats-export";
import { repartirExercice, STATUTS_FEC, type FactureExport } from "@/lib/exports-comptables";

/**
 * Factures d'un exercice comptable, pour le FEC et Quadra : celles émises
 * dans l'année, plus celles émises une autre année mais réglées dans
 * celle-ci (leur règlement seul). Voir repartirExercice.
 * Page par page : au-delà de 1 000 lignes, PostgREST tronque sans prévenir.
 */
export async function facturesDeLExercice<T extends FactureExport & { id: string }>(
  db: Pick<SupabaseClient, "from">,
  workspaceId: string,
  annee: string,
): Promise<T[]> {
  const de = `${annee}-01-01`, a = `${annee}-12-31`;
  const emises = await toutLire<T>((x, y) =>
    db.from("invoices").select("*")
      .eq("user_id", workspaceId)
      .in("status", [...STATUTS_FEC])
      .gte("issue_date", de).lte("issue_date", a)
      .order("issue_date", { ascending: true }).order("id", { ascending: true })
      .range(x, y) as unknown as PromiseLike<{ data: T[] | null; error: { message: string } | null }>);
  const regleesHors = await toutLire<T>((x, y) =>
    db.from("invoices").select("*")
      .eq("user_id", workspaceId)
      .eq("status", "paid")
      .gte("paid_at", de).lte("paid_at", a)
      .or(`issue_date.lt.${de},issue_date.gt.${a}`)
      .order("paid_at", { ascending: true }).order("id", { ascending: true })
      .range(x, y) as unknown as PromiseLike<{ data: T[] | null; error: { message: string } | null }>);
  return repartirExercice(emises, regleesHors, annee);
}
