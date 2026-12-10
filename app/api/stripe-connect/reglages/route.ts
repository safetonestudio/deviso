import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerTitulaire } from "@/lib/droits";
import { compteDeLEspace, fermerSessionsOuvertes } from "@/lib/paiement-carte";
import { cleReelle } from "@/lib/paiement-carte-regles";

/**
 * État du paiement par carte de l'espace (GET) et réglages du titulaire
 * (PATCH : activé ou non, plafond). La table n'a aucune politique d'écriture :
 * seul le serveur l'écrit, après contrôle du titulaire.
 */
async function contexte() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  return { user, workspaceId: await getWorkspaceUserId(user.id) };
}

export async function GET() {
  const c = await contexte();
  if (!c) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const compte = await compteDeLEspace(c.workspaceId);
  const memeMonde = compte ? compte.livemode === cleReelle() : false;
  return NextResponse.json({
    compte: compte && memeMonde
      ? {
          actif: compte.charges_enabled,
          versements: compte.payouts_enabled,
          inscription_finie: compte.details_submitted,
          carte_active: compte.carte_active,
          carte_plafond: compte.carte_plafond === null ? null : Number(compte.carte_plafond),
        }
      : null,
    test: !cleReelle(),
  });
}

export async function PATCH(req: NextRequest) {
  const c = await contexte();
  if (!c) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const refus = exigerTitulaire(c.user.id, c.workspaceId);
  if (refus) return refus;
  const body = await req.json().catch(() => ({}));
  const maj: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if ("carte_active" in body) {
    if (typeof body.carte_active !== "boolean") return NextResponse.json({ error: "REGLAGE_INVALIDE" }, { status: 400 });
    maj.carte_active = body.carte_active;
  }
  if ("carte_plafond" in body) {
    const v = body.carte_plafond;
    if (v === null || v === "") maj.carte_plafond = null;
    else {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) {
        return NextResponse.json({ error: "PLAFOND_INVALIDE", message: "Le plafond est un montant positif, ou vide pour ne pas en mettre." }, { status: 400 });
      }
      maj.carte_plafond = Math.round(n * 100) / 100;
    }
  }
  const { data, error } = await createAdminClient()
    .from("stripe_comptes_connectes")
    .update(maj)
    .eq("user_id", c.workspaceId)
    .eq("livemode", cleReelle())
    .select("carte_active, carte_plafond")
    .maybeSingle();
  if (error) return NextResponse.json({ error: "ECRITURE", message: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "PAS_DE_COMPTE", message: "Activez d'abord le paiement par carte." }, { status: 404 });
  // Carte désactivée ou plafond posé : les pages de paiement ouvertes ferment
  // (le client en rouvre une si la facture reste payable par carte).
  if (data.carte_active === false || "carte_plafond" in body) await fermerSessionsOuvertes(c.workspaceId);
  return NextResponse.json({ carte_active: data.carte_active, carte_plafond: data.carte_plafond === null ? null : Number(data.carte_plafond) });
}
