import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId, getWorkspaceProfile } from "@/lib/workspace";
import { exigerTitulaire } from "@/lib/droits";
import { lignesRecettes } from "@/lib/recettes";
import { lireDonneesTb } from "@/lib/tableau-de-bord-lecture";
import { caPeriode, delaisPaiement, encours, jourParis, parcoursDevis, partClients, periode, type CodePeriode } from "@/lib/tableau-de-bord";

// GET /api/stats?periode=3m|12m|annee : les chiffres de la page Activité.
// Titulaire seulement, formules Solo et Pro.
//
// Mêmes calculs que la page (lib/tableau-de-bord.ts). Cette route datait le
// chiffre d'affaires à l'ÉMISSION de la facture et comptait les devis en
// TTC : une facture émise en mars et payée en avril tombait en mars ici et en
// avril sur l'Accueil. Désormais : règle du livre des recettes (date du
// paiement, hors taxes ; un avoir se retranche, lignesRecettes appliquant
// `invoice_type === "avoir" ? -1 : 1`).
export async function GET(req: Request) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  // Le profil de l'ESPACE, pas celui de la personne connectée : un
  // collaborateur lirait sinon sa propre formule.
  const workspaceId = await getWorkspaceUserId(user.id);
  const refusT = exigerTitulaire(user.id, workspaceId);
  if (refusT) return refusT;

  const profile = await getWorkspaceProfile<{ plan: string | null }>(workspaceId, "plan");
  if (!["solo", "pro"].includes(profile?.plan ?? "")) {
    return NextResponse.json({ error: "PLAN_REQUIRED" }, { status: 403 });
  }

  const brut = new URL(req.url).searchParams.get("periode");
  const code: CodePeriode = brut === "3m" || brut === "annee" ? brut : "12m";
  const aujourdhui = jourParis(new Date());
  const p = periode(code, aujourdhui);
  const { factures, devis } = await lireDonneesTb(supabase, workspaceId, null);
  const lignes = lignesRecettes(factures);

  return NextResponse.json({
    periode: p,
    ca_ht: caPeriode(lignes, p),
    ca_ht_precedent: caPeriode(lignes, p.precedente),
    delais: delaisPaiement(factures, p),
    devis: parcoursDevis(devis, p),
    encours: encours(factures, aujourdhui),
    clients: partClients(lignes, p),
  });
}
