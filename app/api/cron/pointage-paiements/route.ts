import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cronAutorise } from "@/lib/cron-auth";
import { envoyerCourriel } from "@/lib/resend";
import { adresseDeTest } from "@/lib/cabinet-resume";
import { construirePointage, pointagesDus, type FactureAPointer } from "@/lib/pointage-paiement";
import { EXPEDITEUR_DEVISO } from "@/lib/expediteur";
import { appUrl } from "@/lib/public-url";
import { signalerVeilleArretee } from "@/lib/veille/alerte";

// Cron quotidien (9 h) : demande au titulaire si ses factures échues ont été
// payées. Règles dans `lib/pointage-paiement.ts`. Un seul courriel par
// titulaire et par jour, quel que soit le nombre de factures.
//
// `?seulement=<id du titulaire>` limite le passage à un espace : c'est ce qui
// permet de l'éprouver en production sur le compte de test sans écrire à
// personne d'autre. Protégé par le même secret.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  if (!cronAutorise(req)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const seulement = req.nextUrl.searchParams.get("seulement");
  if (seulement && !UUID.test(seulement)) {
    return NextResponse.json({ error: "seulement invalide" }, { status: 400 });
  }

  const admin = createAdminClient();
  const maintenant = new Date();
  const base = appUrl().replace(/\/$/, "");

  // La veille de 5 h 15 est-elle bien passée ? (sans rapport avec le pointage :
  // il faut une autre tâche qu'elle pour s'en apercevoir)
  if (!seulement) await signalerVeilleArretee(admin, maintenant);

  const { erreur, parTitulaire } = await pointagesDus(admin, maintenant, { seulement });
  if (erreur) {
    console.error("[cron/pointage-paiements] lecture", erreur);
    return NextResponse.json({ error: "lecture" }, { status: 500 });
  }
  if (parTitulaire.size === 0) return NextResponse.json({ courriels: 0, factures: 0 });

  const { data: profils } = await admin
    .from("profiles")
    .select("id, email, full_name, is_demo")
    .in("id", [...parTitulaire.keys()]);
  const profilDe = new Map((profils ?? []).map((p) => [p.id, p]));

  let courriels = 0;
  let facturesDemandees = 0;
  const echecs: string[] = [];

  for (const [titulaire, liste] of parTitulaire) {
    const p = profilDe.get(titulaire);
    // Démonstration : aucune écriture ni courriel. Adresse de test : idem.
    if (!p || p.is_demo) continue;
    // L'adresse de CONNEXION du titulaire : `profiles.email` est l'adresse de
    // contact de l'entreprise, un champ libre (voir scripts/e2e/lib.mjs).
    const { data: auth } = await admin.auth.admin.getUserById(titulaire);
    const destinataire = auth?.user?.email ?? p.email;
    if (adresseDeTest(destinataire)) continue;

    // Écrire la question AVANT l'envoi, sous condition du compteur lu : deux
    // passages concurrents (Vercel garantit « au moins une fois ») ne peuvent
    // pas poser deux fois la même question.
    const posees: (FactureAPointer & { user_id: string })[] = [];
    const quand = maintenant.toISOString();
    for (const f of liste) {
      const { data: maj } = await admin
        .from("invoices")
        .update({ pointage_demande_at: quand, pointage_demande_nb: (f.pointage_demande_nb ?? 0) + 1 })
        .eq("id", f.id)
        .eq("status", "sent")
        .eq("pointage_demande_nb", f.pointage_demande_nb ?? 0)
        .select("id");
      if (maj && maj.length > 0) posees.push(f);
    }
    if (posees.length === 0) continue;

    const { sujet, html, texte } = construirePointage(posees, { prenom: p.full_name, base, maintenant });
    const { error: e } = await envoyerCourriel(titulaire, {
      from: EXPEDITEUR_DEVISO,
      replyTo: "support@getdeviso.fr",
      to: destinataire as string,
      subject: sujet,
      html,
      text: texte,
    });
    if (e) {
      // Rien n'est parti : on rend la question, elle repartira demain.
      for (const f of posees) {
        await admin
          .from("invoices")
          .update({ pointage_demande_at: f.pointage_demande_at, pointage_demande_nb: f.pointage_demande_nb ?? 0 })
          .eq("id", f.id)
          .eq("pointage_demande_at", quand);
      }
      console.error(`[cron/pointage-paiements] envoi à ${titulaire}`, e.message);
      echecs.push(titulaire);
      continue;
    }
    courriels++;
    facturesDemandees += posees.length;
  }

  return NextResponse.json({ courriels, factures: facturesDemandees, echecs: echecs.length });
}
