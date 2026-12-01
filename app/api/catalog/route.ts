import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getWorkspaceUserId, getWorkspaceProfile } from "@/lib/workspace";
import { estNatureLigne } from "@/lib/nature-operation";

export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const workspaceId = await getWorkspaceUserId(user.id);

  // Admin client pour bypasser la RLS : un membre (auth.uid ≠ user_id owner) ne pourrait
  // pas lire les services de l'owner via le client SSR normal.
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("service_catalog")
    .select("*")
    .eq("user_id", workspaceId)
    .order("name", { ascending: true });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ items: data });
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const workspaceId = await getWorkspaceUserId(user.id);

  const profile = await getWorkspaceProfile<{ plan: string | null }>(
    workspaceId,
    "plan"
  );

  if (!["solo", "pro"].includes(profile?.plan ?? "")) {
    return NextResponse.json({ error: "PLAN_REQUIRED", message: "Le catalogue nécessite un plan payant (Solo ou Pro)." }, { status: 403 });
  }
  const corpsRequete = await lireCorps(req);
  if (!corpsRequete) return corpsInvalide();
  const { name, description, unit, unit_price, type, nature } = corpsRequete;
  if (!name) return NextResponse.json({ error: "Nom requis" }, { status: 400 });
  // La nature (bien ou prestation) est exigee a la creation : c'est elle qui
  // suit chaque ligne de devis et de facture tiree de cette offre, et decide
  // de la declaration (lib/nature-operation.ts). Pas de valeur par defaut.
  if (!estNatureLigne(nature)) {
    return NextResponse.json(
      { error: "NATURE_REQUISE", message: "Précisez s'il s'agit d'une vente de biens ou d'une prestation de services." },
      { status: 400 }
    );
  }

  const itemType = type === "hourly" ? "hourly" : "fixed";
  // Pour les items horaires, l'unité est forcée à "heure"
  const itemUnit = itemType === "hourly" ? "heure" : (unit || "forfait");

  const { data, error } = await supabase
    .from("service_catalog")
    .insert({ user_id: workspaceId, name, description, unit: itemUnit, unit_price: unit_price || 0, type: itemType, nature })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}
