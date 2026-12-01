import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { controlerLignes } from "@/lib/lignes-document";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { can } from "@/lib/plans";
import { getPlan, type Plan } from "@/lib/stripe";
import { ligneNegative, nettoyerNature, resoudreCategorie } from "@/lib/nature-operation";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerActe } from "@/lib/droits";

/**
 * Résout l'espace effectif et sa formule.
 *
 * Revue du 29/11/2026 : cette fonction avait sa propre règle d'appartenance,
 * différente de `getWorkspaceUserId`. Elle ne distinguait pas le rôle
 * `comptable`, si bien qu'un expert-comptable (lecture seule) rattaché à un
 * client créait, modifiait ou supprimait les factures récurrentes de ce client,
 * que le cron émettait et envoyait ensuite en son nom. On reprend la règle
 * commune : un comptable ne résout jamais vers le dossier d'un client.
 */
async function resolveOwner(userId: string): Promise<{ ownerId: string; plan: Plan }> {
  const ownerId = await getWorkspaceUserId(userId);
  const admin = createAdminClient();
  const { data: profil } = await admin.from("profiles").select("plan").eq("id", ownerId).maybeSingle();
  return { ownerId, plan: getPlan(profil?.plan) };
}

// GET /api/recurring, liste les factures récurrentes de l'utilisateur
export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { ownerId, plan } = await resolveOwner(user.id);
  if (!can(plan, "recurring")) {
    return NextResponse.json({ error: "PRO_REQUIRED" }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("recurring_invoices")
    .select("*")
    .eq("user_id", ownerId)
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ recurring: data });
}

// POST /api/recurring, créer une facture récurrente
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { ownerId, plan } = await resolveOwner(user.id);
  if (!can(plan, "recurring")) {
    return NextResponse.json({ error: "PRO_REQUIRED" }, { status: 403 });
  }
  // Un modèle récurrent émet et ENVOIE une facture au client à chaque échéance :
  // c'est l'acte « envoyer une facture », soumis à la même autorisation.
  const refusActe = await exigerActe(user.id, ownerId, "envoyer_facture");
  if (refusActe) return refusActe;
  const body = await lireCorps(req);
  if (!body) return corpsInvalide();
  const { client_name, client_email, client_company, client_address, items, tva_rate, payment_terms, notes, interval, day_of_month } = body;

  if (!items || items.length === 0) {
    return NextResponse.json({ error: "Au moins un article est requis" }, { status: 400 });
  }
  // Chaque article porte sa nature (bien / prestation) : la facture émise par
  // le cron en déduit la nature de l'opération (lib/nature-operation.ts). Un
  // nouveau modèle sans nature serait émis sans qu'on puisse la demander.
  const lignes = (Array.isArray(items) ? items : []) as { nature?: unknown; quantity?: unknown; unit_price?: unknown; total?: unknown }[];
  if (lignes.some(ligneNegative)) {
    return NextResponse.json({ error: "LIGNE_NEGATIVE", message: "Un article ne peut pas porter de montant négatif." }, { status: 400 });
  }
  const resolution = resoudreCategorie(lignes);
  if (!resolution.ok) {
    return NextResponse.json(
      { error: resolution.erreur, message: `${resolution.sansNature} article(s) sans nature : précisez s'il s'agit d'une vente de biens ou d'une prestation de services.` },
      { status: 400 }
    );
  }
  // Taux et montants bornés comme sur une facture : le cron émettra et
  // enverra cette facture sans relecture humaine (lib/lignes-document.ts).
  const controle = controlerLignes(lignes, tva_rate ?? 0);
  if (!controle.ok) return NextResponse.json({ error: controle.erreur, message: controle.message }, { status: 400 });
  if (!["monthly", "quarterly", "yearly"].includes(interval)) {
    return NextResponse.json({ error: "Intervalle invalide (monthly | quarterly | yearly)" }, { status: 400 });
  }

  // Calcule la prochaine date de facturation
  const next_billing_date = computeNextBillingDate(interval, day_of_month || 1);

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("recurring_invoices")
    .insert({
      user_id: ownerId,
      client_name,
      client_email,
      client_company,
      client_address,
      items: lignes.map((l) => nettoyerNature(l)),
      tva_rate: tva_rate ?? 0,
      payment_terms,
      notes,
      interval,
      day_of_month: day_of_month || 1,
      next_billing_date,
      active: true,
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ recurring: data }, { status: 201 });
}

// DELETE /api/recurring?id=xxx, supprimer une facture récurrente
export async function DELETE(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "ID manquant" }, { status: 400 });

  const { ownerId, plan } = await resolveOwner(user.id);
  if (!can(plan, "recurring")) return NextResponse.json({ error: "PRO_REQUIRED" }, { status: 403 });

  const admin = createAdminClient();
  const { error } = await admin
    .from("recurring_invoices")
    .delete()
    .eq("id", id)
    .eq("user_id", ownerId);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}

// PATCH /api/recurring?id=xxx, activer/désactiver
export async function PATCH(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "ID manquant" }, { status: 400 });

  const { ownerId, plan } = await resolveOwner(user.id);
  if (!can(plan, "recurring")) return NextResponse.json({ error: "PRO_REQUIRED" }, { status: 403 });
  const refusActe = await exigerActe(user.id, ownerId, "envoyer_facture");
  if (refusActe) return refusActe;
  const body = await lireCorps(req);
  if (!body) return corpsInvalide();
  const admin = createAdminClient();
  const { error } = await admin
    .from("recurring_invoices")
    .update({ active: body.active })
    .eq("id", id)
    .eq("user_id", ownerId);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}

function computeNextBillingDate(interval: string, day: number): string {
  const now = new Date();
  let next = new Date(now.getFullYear(), now.getMonth(), day);
  if (next <= now) {
    if (interval === "monthly") next.setMonth(next.getMonth() + 1);
    else if (interval === "quarterly") next.setMonth(next.getMonth() + 3);
    else if (interval === "yearly") next.setFullYear(next.getFullYear() + 1);
  }
  return next.toISOString().split("T")[0];
}
