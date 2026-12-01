import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerTitulaire, exigerActe } from "@/lib/droits";
import { ventilationTva } from "@/lib/tva";
import { controlerLignes, totalLigne } from "@/lib/lignes-document";

type Params = { params: Promise<{ id: string }> };

// GET /api/proposals/[id]
export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  // Sans garde, un appel anonyme repartait avec 404 « devis introuvable » -
  // la RLS bloquait la lecture, au lieu d'un franc 401.
  if (!user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const workspaceId = await getWorkspaceUserId(user.id);

  const { data, error } = await supabase
    .from("proposals")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !data) return NextResponse.json({ error: "Devis introuvable" }, { status: 404 });

  // Comparaison à l'espace de travail, pas à la personne. Cette route comparait
  // à `user.id` : un collaborateur recevait 403 sur les devis de son propre
  // espace. Elle avait échappé à la correction d'hier parce qu'elle exprimait
  // le contrôle autrement que les autres, d'où l'intérêt de la traversée.
  if (data.user_id !== workspaceId) {
    return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
  }

  return NextResponse.json({ proposal: data });
}

// PATCH /api/proposals/[id]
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

  // Liste blanche, comme partout ailleurs dans le projet.
  //
  // Cette route écrivait `body` tel quel. Deux conséquences, et la seconde est
  // la plus lourde :
  //
  //   - `approval_status` étant écrivable, un collaborateur d'un espace où la
  //     validation par le propriétaire est exigée passait outre en une
  //     requête, alors que `/approve` et `/submit-for-approval` gardent
  //     soigneusement le rôle. Le garde-fou vendu avec le plan Pro ne tenait
  //     qu'à ce que personne n'appelle l'API directement ;
  //   - `signed_at`, `signer_name`, `signer_ip`, `signature_hash` l'étaient
  //     aussi. Toute la piste d'audit que la route publique de signature
  //     construit côté serveur, empreinte SHA-256 du document figé, IP,
  //     user-agent, horodatage serveur, était réinscriptible par le vendeur
  //     lui-même. Un devis « signé » ne prouvait donc rien, ce qui est
  //     exactement ce qu'une signature électronique doit prouver.
  //
  // Ce qui suit est ce qu'un utilisateur modifie légitimement sur son devis.
  // Le statut de signature, celui d'approbation et l'horodatage n'en font pas
  // partie : ils se posent par les routes dédiées, qui contrôlent le rôle.
  const MODIFIABLES = new Set([
    "title",
    "client_name",
    "client_company",
    "client_email",
    "client_siren",
    "client_address",
    "client_street",
    "client_postcode",
    "client_city",
    "client_country",
    "items",
    // `total_ht` et `total_ttc` n'y sont plus (01/12/2026) : ils étaient
    // repris tels quels du navigateur, sans lien avec les lignes. Ils sont
    // recalculés plus bas dès que les lignes ou le taux changent.
    "tva_rate",
    "description",
    "notes",
    "payment_terms",
    "valid_until",
    "status",
    "proposal_number",
  ]);

  const modifs = Object.fromEntries(
    Object.entries(body as Record<string, unknown>).filter(([k]) => MODIFIABLES.has(k))
  );

  // `status` sert au cycle commercial (brouillon → envoyé → refusé), pas à se
  // déclarer signé : cet état-là n'est posé que par la signature du client.
  if (modifs.status === "signed") {
    return NextResponse.json(
      {
        error: "STATUT_RESERVE",
        message: "Un devis ne passe à « signé » que par la signature du client.",
      },
      { status: 400 }
    );
  }

  // Passer un devis à « envoyé », c'est l'envoyer au client : soumis à
  // l'autorisation `envoyer_devis`. Un membre qui ne l'a pas prépare le devis,
  // le titulaire l'envoie. Le titulaire a toujours le droit.
  if (modifs.status === "sent") {
    const refusActe = await exigerActe(user.id, workspaceId, "envoyer_devis");
    if (refusActe) return refusActe;
  }

  if (Object.keys(modifs).length === 0) {
    return NextResponse.json({ error: "Aucun champ modifiable fourni" }, { status: 400 });
  }

  // Un devis signé est un contrat : son empreinte de signature porte sur ce
  // contenu (01/12/2026). Ni son contenu ni son statut ne changent plus. Même
  // règle en base (déclencheur proposals_integrite).
  {
    const { data: etat } = await supabase
      .from("proposals").select("status").eq("id", id).eq("user_id", workspaceId).maybeSingle();
    if (!etat) return NextResponse.json({ error: "Devis introuvable" }, { status: 404 });
    if (etat.status === "signed") {
      return NextResponse.json(
        { error: "DEVIS_SIGNE", message: "Ce devis a été signé par le client : il ne se modifie plus. Établissez un nouveau devis." },
        { status: 409 }
      );
    }
  }

  // Totaux recalculés serveur, comme pour la facture : un devis est signable,
  // son empreinte de signature porte sur ces montants. Taux et montants
  // contrôlés (lib/lignes-document.ts).
  if ("items" in modifs || "tva_rate" in modifs) {
    const controle = controlerLignes(modifs.items, modifs.tva_rate);
    if (!controle.ok) return NextResponse.json({ error: controle.erreur, message: controle.message }, { status: 400 });
    let lignesSrc = modifs.items as unknown;
    let taux = modifs.tva_rate as unknown;
    if (lignesSrc === undefined || taux === undefined) {
      const { data: actuel } = await supabase
        .from("proposals").select("items, tva_rate").eq("id", id).eq("user_id", workspaceId).maybeSingle();
      if (lignesSrc === undefined) lignesSrc = actuel?.items;
      if (taux === undefined) taux = actuel?.tva_rate;
    }
    const lignes = (Array.isArray(lignesSrc) ? lignesSrc : []).map((it: Record<string, unknown>) => ({ ...it, total: totalLigne(it) }));
    const v = ventilationTva(lignes, Number(taux) || 0);
    if ("items" in modifs) modifs.items = lignes;
    modifs.total_ht = v.total_ht;
    modifs.total_ttc = v.total_ttc;
  }

  const { data, error } = await supabase
    .from("proposals")
    .update(modifs)
    .eq("id", id)
    .eq("user_id", workspaceId)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ proposal: data });
}

// DELETE /api/proposals/[id]
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const workspaceId = await getWorkspaceUserId(user.id);

  // Supprimer un devis est réservé au titulaire.
  const refusT = exigerTitulaire(user.id, workspaceId);
  if (refusT) return refusT;

  // Un devis signé est la preuve d'un accord : il ne se supprime pas, sa piste
  // de signature partirait avec lui (01/12/2026, même règle en base).
  const { data: etat } = await supabase
    .from("proposals").select("status").eq("id", id).eq("user_id", workspaceId).maybeSingle();
  if (etat?.status === "signed") {
    return NextResponse.json(
      { error: "DEVIS_SIGNE", message: "Ce devis a été signé par le client : il ne se supprime pas." },
      { status: 409 }
    );
  }

  const { data: supprime, error } = await supabase
    .from("proposals")
    .delete()
    .eq("id", id)
    .eq("user_id", workspaceId)
    .select("id")
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!supprime) return NextResponse.json({ error: "Devis introuvable" }, { status: 404 });
  return NextResponse.json({ success: true });
}
