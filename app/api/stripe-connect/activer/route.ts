import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerTitulaire } from "@/lib/droits";
import { estEspaceDemo } from "@/lib/garde-demo";
import { lienInscription, ErreurCarte } from "@/lib/paiement-carte";
import { cleReelle } from "@/lib/paiement-carte-regles";

/**
 * Activer le paiement par carte : crée (une fois) le compte Stripe de l'espace
 * et envoie le titulaire s'inscrire chez Stripe.
 *
 * POST (bouton de l'onglet Paiements) : renvoie `{ url }`.
 * GET (`refresh_url` de Stripe, lien d'inscription expiré) : redirige.
 *
 * Titulaire seul : tout ce qui touche à l'encaissement l'est (lib/droits.ts).
 */
async function lien(): Promise<{ url: string } | NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const workspaceId = await getWorkspaceUserId(user.id);
  const refus = exigerTitulaire(user.id, workspaceId);
  if (refus) return refus;
  // Clé réelle seulement : avec la clé de test, la démo sert à la traversée.
  if (cleReelle() && (await estEspaceDemo(workspaceId))) {
    return NextResponse.json({ error: "DEMO", message: "Le paiement par carte ne s'active pas sur un compte de démonstration." }, { status: 403 });
  }
  try {
    return { url: await lienInscription(workspaceId, user.email ?? null) };
  } catch (e) {
    if (e instanceof ErreurCarte) return NextResponse.json({ error: e.code, message: e.message }, { status: 403 });
    console.error("[stripe-connect/activer]", e);
    const message = e instanceof Error && /signed up for Connect/i.test(e.message)
      ? "Le paiement par carte n'est pas encore ouvert sur Deviso."
      : "Stripe n'a pas répondu. Réessayez dans un moment.";
    return NextResponse.json({ error: "STRIPE", message }, { status: 502 });
  }
}

export async function POST() {
  const r = await lien();
  return r instanceof NextResponse ? r : NextResponse.json(r);
}

export async function GET(req: NextRequest) {
  const r = await lien();
  if (r instanceof NextResponse) return NextResponse.redirect(new URL("/paiements?carte=erreur", req.url));
  return NextResponse.redirect(r.url);
}
