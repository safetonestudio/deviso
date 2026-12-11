import type { SupabaseClient } from "@supabase/supabase-js";
import { toutLire } from "./achats-export";
import { STATUTS_FEC } from "./exports-comptables";

/**
 * Factures d'un dossier utiles aux ecritures d'un exercice (11/12/2026, audit
 * comptable).
 *
 * `emises` : les factures emises dans l'annee (pieces, CSV, PDF de l'archive).
 * `pourEcritures` : les memes, plus les factures des annees precedentes
 * ENCAISSEES dans l'annee. Leur reglement (et le virement de leur TVA du
 * compte d'attente 44574 au 44571) appartient a cet exercice ; sans elles, il
 * n'apparaissait dans aucun FEC. Le tri par date d'ecriture se fait ensuite
 * dans ecrituresComptables (periodeAnnee).
 *
 * Page par page : au-dela de 1 000 lignes, PostgREST tronque sans prevenir.
 */
export async function lireFacturesExercice<T extends { id: string }>(
  client: SupabaseClient,
  ownerId: string,
  annee: string,
  options: { ecritures: boolean },
): Promise<{ emises: T[]; pourEcritures: T[] }> {
  const emises = await toutLire<T>((de, a) => {
    let q = client
      .from("invoices")
      .select("*")
      .eq("user_id", ownerId)
      .gte("issue_date", `${annee}-01-01`)
      .lte("issue_date", `${annee}-12-31`);
    if (options.ecritures) q = q.in("status", [...STATUTS_FEC]);
    return q.order("issue_date", { ascending: true }).order("id", { ascending: true }).range(de, a);
  });
  if (!options.ecritures) return { emises, pourEcritures: emises };

  // paid_at est un horodatage : borne haute au lendemain, exclue.
  const anterieuresPayees = await toutLire<T>((de, a) =>
    client
      .from("invoices")
      .select("*")
      .eq("user_id", ownerId)
      .eq("status", "paid")
      .lt("issue_date", `${annee}-01-01`)
      // Payée sans date de paiement : le FEC date alors le règlement de la
      // dernière modification (updated_at) ; on la lit sur cette même date.
      .or(
        `and(paid_at.gte.${annee}-01-01,paid_at.lt.${Number(annee) + 1}-01-01),` +
          `and(paid_at.is.null,updated_at.gte.${annee}-01-01,updated_at.lt.${Number(annee) + 1}-01-01)`,
      )
      .order("issue_date", { ascending: true })
      .order("id", { ascending: true })
      .range(de, a),
  );
  return { emises, pourEcritures: [...anterieuresPayees, ...emises] };
}
