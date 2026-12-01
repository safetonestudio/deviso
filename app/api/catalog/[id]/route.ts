import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId } from "@/lib/workspace";
import { estNatureLigne } from "@/lib/nature-operation";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  // Les documents appartiennent à l'espace de travail, pas au collaborateur :
  // filtrer sur user.id renvoyait 404 à tout membre d'équipe, alors que la
  // liste les affichait. Le plan Pro est vendu sur le multi-utilisateurs.
  const workspaceId = await getWorkspaceUserId(user.id);
  const body = await lireCorps(req);
  if (!body) return corpsInvalide();
  const allowed = ["name", "description", "unit", "unit_price", "type", "nature"];
  const updates = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
  // Une nature se corrige, elle ne s'efface pas (lib/nature-operation.ts).
  if ("nature" in updates && !estNatureLigne(updates.nature)) {
    return NextResponse.json(
      { error: "NATURE_INVALIDE", message: "Nature attendue : vente de biens ou prestation de services." },
      { status: 400 }
    );
  }

  const { data, error } = await supabase
    .from("service_catalog")
    .update(updates)
    .eq("id", id)
    .eq("user_id", workspaceId)
    .select()
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // Rien de modifié : l'article n'existe pas dans cet espace (F8, 01/12/2026 :
  // `.single()` répondait 500 à toute tentative sur l'article d'autrui).
  if (!data) return NextResponse.json({ error: "Article introuvable" }, { status: 404 });
  return NextResponse.json({ item: data });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const workspaceId = await getWorkspaceUserId(user.id);

  const { data: supprime, error } = await supabase
    .from("service_catalog")
    .delete()
    .eq("id", id)
    .eq("user_id", workspaceId)
    .select("id")
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // « Succès » seulement si un article a réellement été supprimé (F8).
  if (!supprime) return NextResponse.json({ error: "Article introuvable" }, { status: 404 });
  return NextResponse.json({ success: true });
}
