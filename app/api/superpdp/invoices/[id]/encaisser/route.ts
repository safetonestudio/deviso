import { NextRequest, NextResponse } from "next/server";
import { lireCorps } from "@/lib/corps-requete";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerTitulaire } from "@/lib/droits";
import { estCompteDemo, MESSAGE_DEMO_TIERS } from "@/lib/garde-demo";
import { envoyerEncaissementPdp } from "@/lib/superpdp-encaissement";

/**
 * Déclenche l'envoi du statut « Encaissée » (fr:212) pour une facture émise.
 *
 * Appelée par le bouton « Marquer comme payée » quand la facture a déjà été
 * transmise à Super PDP. Toute la logique vit dans lib/superpdp-encaissement.ts,
 * partagée avec le webhook Stripe, voir ce fichier pour le pourquoi.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  // Date réelle de l'encaissement, si l'appelant la connaît. C'est elle qui
  // détermine l'exigibilité de la TVA sur les prestations de services, pas la
  // date à laquelle on pense à cocher la case.
  const corps = ((await lireCorps(req)) ?? {});
  const dateEncaissement = typeof corps?.date === "string" ? corps.date : null;

  const workspaceId = await getWorkspaceUserId(user.id);
  const refusT = exigerTitulaire(user.id, workspaceId);
  if (refusT) return refusT;
  if (await estCompteDemo(workspaceId)) {
    return NextResponse.json({ error: "Démonstration", message: MESSAGE_DEMO_TIERS }, { status: 403 });
  }
  const resultat = await envoyerEncaissementPdp(workspaceId, id, dateEncaissement);

  if (!resultat.ok) {
    if (resultat.raison === "non_transmise") {
      // Cas normal, pas une erreur : la facture n'a jamais été transmise à
      // Super PDP, donc aucun e-reporting de paiement ne peut s'y rattacher.
      return NextResponse.json({ encaissee: false, raison: "non_transmise" });
    }
    const messages: Record<string, string> = {
      non_raccorde: "Compte non raccordé à la Plateforme Agréée.",
      verification_en_cours: "Super PDP vérifie encore le rattachement de votre entreprise.",
      refuse: "La Plateforme Agréée a refusé l'événement d'encaissement. Réessayez dans un moment.",
      // Échec de la réservation en base : l'appel n'est jamais parti.
      non_enregistre:
        "Deviso n'a pas pu enregistrer l'encaissement. Rien n'a été déclaré : réessayez.",
      // La réservation est conservée exprès côté serveur. Le message doit donc
      // dire l'inverse de « réessayez » : on ignore si la déclaration est
      // passée, et la rejouer la ferait partir en double au PPF.
      incertain:
        "L'encaissement a peut-être été déclaré à la Plateforme Agréée : la réponse ne nous est " +
        "jamais parvenue. Ne recommencez pas, vérifiez le statut de la facture dans un moment.",
      // Remplacé plus bas par le message précis de la lib, qui nomme le statut.
      facture_close: "Cette facture est close : aucun encaissement ne peut s'y rattacher.",
    };
    // Le motif de la plateforme, quand elle en donne un. « La Plateforme Agréée
    // a refusé » sans dire pourquoi est le genre de message devant lequel il
    // n'y a rien à faire, ni pour l'utilisateur, ni pour nous en diagnostic.
    // Les routes `statut` et `emettre` remontent déjà le leur.
    let motifPlateforme = "";
    if (resultat.raison === "refuse" && resultat.detail) {
      try {
        const ko = JSON.parse(resultat.detail) as { message?: string; error?: string };
        motifPlateforme = ko.message ?? ko.error ?? "";
      } catch {
        // Réponse tronquée, donc JSON invalide : on récupère quand même le
        // message, qui est la seule partie utile.
        const m = resultat.detail.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)/);
        motifPlateforme = (m ? m[1].replace(/\\"/g, '"').replace(/\\n/g, " ") : resultat.detail).slice(0, 700);
      }
    }

    return NextResponse.json(
      {
        error: "Encaissement non transmis",
        message:
          // La lib sait parfois dire mieux que la table : elle a lu le statut.
          resultat.message ??
          (messages[resultat.raison] ?? "Erreur inconnue.") +
            (motifPlateforme ? ` ${motifPlateforme}` : ""),
      },
      // 409 et non 502 pour une facture close : ce n'est pas la plateforme qui
      // a échoué, c'est la demande qui n'a pas lieu d'être.
      { status: resultat.raison === "refuse" ? 502 : 409 }
    );
  }

  if (resultat.nonConcernee) {
    // Rien n'a été envoyé : aucun encaissement n'est à déclarer pour cette
    // facture (TVA sur les débits, voir lib/encaissement-men.ts).
    return NextResponse.json({
      encaissee: false,
      raison: "non_concernee",
      message: "Aucun encaissement à déclarer pour cette facture : la TVA est payée sur les débits, ou elle ne porte aucune prestation.",
    });
  }
  return NextResponse.json({ encaissee: true, dejaEncaissee: resultat.dejaEncaissee ?? false });
}
