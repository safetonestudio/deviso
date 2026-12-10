import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerActe } from "@/lib/droits";
import { avoirEmisSur, compteDeLEspace, dejaPayeeParCarte, fermerSessionsOuvertes, lienCarte } from "@/lib/paiement-carte";
import { carteProposee } from "@/lib/paiement-carte-regles";

type Params = { params: Promise<{ id: string }> };

/**
 * Paiement par carte d'une facture : état (GET) et retrait / remise de la
 * carte sur cette facture (PATCH `{ carte_retiree }`).
 *
 * Le PATCH exige le droit « envoyer une facture » : choisir les moyens de
 * paiement proposés au client fait partie de l'envoi, comme copier le lien.
 */
export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const workspaceId = await getWorkspaceUserId(user.id);

  const { data: facture } = await supabase
    .from("invoices")
    .select("id, status, invoice_type, total_ttc, carte_retiree")
    .eq("id", id)
    .eq("user_id", workspaceId)
    .maybeSingle();
  if (!facture) return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });

  const [compte, { data: paiements }] = await Promise.all([
    compteDeLEspace(workspaceId),
    supabase
      .from("paiements_carte")
      .select("id, montant, frais, net, paye_le, disponible_le, verse_le, rembourse_montant, rembourse_le, litige_le, livemode")
      .eq("invoice_id", id)
      .order("paye_le", { ascending: true }),
  ]);
  const proposee = carteProposee({
    ...facture,
    avoir_emis: compte ? await avoirEmisSur(id) : false,
    deja_payee_carte: compte ? await dejaPayeeParCarte(id, facture.total_ttc) : false,
  }, compte);
  return NextResponse.json({
    compte_actif: Boolean(compte?.charges_enabled),
    carte_retiree: Boolean(facture.carte_retiree),
    proposee: proposee.ok,
    raison: proposee.ok ? null : proposee.raison,
    lien: proposee.ok ? lienCarte(id) : null,
    paiements: (paiements ?? []).map((p) => ({
      ...p,
      montant: Number(p.montant),
      frais: p.frais === null ? null : Number(p.frais),
      net: p.net === null ? null : Number(p.net),
      rembourse_montant: Number(p.rembourse_montant ?? 0),
    })),
  });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const workspaceId = await getWorkspaceUserId(user.id);
  const refus = await exigerActe(user.id, workspaceId, "envoyer_facture");
  if (refus) return refus;

  const body = await req.json().catch(() => ({}));
  if (typeof body.carte_retiree !== "boolean") return NextResponse.json({ error: "REGLAGE_INVALIDE" }, { status: 400 });
  const { data, error } = await supabase
    .from("invoices")
    .update({ carte_retiree: body.carte_retiree })
    .eq("id", id)
    .eq("user_id", workspaceId)
    .select("id, carte_retiree")
    .maybeSingle();
  if (error) return NextResponse.json({ error: "ECRITURE", message: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
  // Carte retirée : les pages de paiement déjà ouvertes ferment aussi.
  if (data.carte_retiree) await fermerSessionsOuvertes(workspaceId, id);
  return NextResponse.json({ carte_retiree: data.carte_retiree });
}
