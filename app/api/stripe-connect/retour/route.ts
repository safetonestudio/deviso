import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId } from "@/lib/workspace";
import { compteDeLEspace, synchroniserCompte } from "@/lib/paiement-carte";

/** Retour de l'inscription chez Stripe : relire l'état du compte, revenir à Paiements. */
export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(new URL("/login", req.url));
  const workspaceId = await getWorkspaceUserId(user.id);
  try {
    const compte = await compteDeLEspace(workspaceId);
    if (compte) await synchroniserCompte(compte.stripe_account_id);
  } catch (e) {
    console.error("[stripe-connect/retour]", e);
  }
  return NextResponse.redirect(new URL("/paiements?carte=retour", req.url));
}
