import { NextRequest, NextResponse } from "next/server";
import { exigerObjet } from "@/lib/corps-requete";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { estAdmin } from "@/lib/admin";
import { remettreAtelierLumiere, remettreCabinetDemo } from "@/lib/demo-comptes";

export const maxDuration = 60;

/**
 * POST /api/admin/demo-comptes : bouton « Remettre à neuf » de /admin (choix
 * de Selim du 07/12/2026, à cliquer avant un rendez-vous). Réservé aux adresses
 * ADMIN_EMAILS ; tout autre appel reçoit une 404, comme la page.
 *
 *   { cible: "atelier" }   Atelier Lumière (base seulement, raccordement intact)
 *   { cible: "cabinet" }   cabinet de démonstration et ses trois dossiers
 *
 * Écritures en base uniquement : aucun appel à Super PDP, Chorus Pro, Stripe
 * ni courriel (lib/demo-comptes.ts).
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !estAdmin(user.email)) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  let corps: Record<string, unknown>;
  try {
    corps = exigerObjet(await req.json());
  } catch {
    return NextResponse.json({ error: "Requête illisible." }, { status: 400 });
  }

  const admin = createAdminClient();
  try {
    if (corps.cible === "atelier") {
      const r = await remettreAtelierLumiere(admin);
      return NextResponse.json({
        ok: true,
        message: `Atelier Lumière remis à neuf : ${r.factures} factures (${r.premiere} à ${r.derniere}), ${r.enRetard} en retard, ${r.devis} devis.`,
      });
    }
    if (corps.cible === "cabinet") {
      const r = await remettreCabinetDemo(admin);
      const detail = Object.entries(r).map(([nom, n]) => `${nom} ${n}`).join(", ");
      return NextResponse.json({ ok: true, message: `Cabinet de démonstration remis à neuf : ${detail} factures.` });
    }
    return NextResponse.json({ error: "Cible inconnue." }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Erreur inconnue." }, { status: 409 });
  }
}
