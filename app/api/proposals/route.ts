import { ventilationTva } from "@/lib/tva";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { controlerLignes, totalLigne } from "@/lib/lignes-document";
import { compteSansInvitation } from "@/lib/beta-acces";
import { estCabinet } from "@/lib/cabinet-acces";
import { createAdminClient } from "@/lib/supabase/admin";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { v4 as uuidv4 } from "uuid";
import type { ProposalItem } from "@/types";
import { getWorkspaceUserId } from "@/lib/workspace";
import { resolveAddress } from "@/lib/address";

// GET /api/proposals, liste tous les devis de l'utilisateur
export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const workspaceId = await getWorkspaceUserId(user.id);

  const { data, error } = await supabase
    .from("proposals")
    .select("*")
    .eq("user_id", workspaceId)
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ proposals: data });
}

// POST /api/proposals, crée un nouveau devis
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const workspaceId = await getWorkspaceUserId(user.id);

  // Devis illimités sur tous les plans (Free inclus)
  // La différenciation Free vs Solo se fait sur les features (IA, relances, e-signature…), pas sur le volume.

  // Bêta (lib/beta-acces.ts) : un compte ouvert sans invitation, en
  // contournant la page d'inscription, ne crée rien. Bêta fermée : sans effet.
  if (workspaceId === user.id) {
    const admin = createAdminClient();
    const { data: p } = await admin
      .from("profiles")
      .select("plan, stripe_customer_id, beta_debut, is_demo, created_at")
      .eq("id", user.id)
      .maybeSingle();
    if (!p?.is_demo && (await compteSansInvitation(admin, user.id, p)) && !(await estCabinet(admin, user.id))) {
      return NextResponse.json(
        { error: "BETA_INVITATION", message: "Deviso est en bêta : les comptes s'ouvrent sur invitation." },
        { status: 403 }
      );
    }
  }
  const body = await lireCorps(req);
  if (!body) return corpsInvalide();
  const {
    title, client_name, client_email, client_company,
    client_address, client_street, client_postcode, client_city, client_country, client_siren,
    description, items, total_ht, tva_rate, total_ttc,
    valid_until, payment_terms, notes, ai_brief
  } = body;
  // Titre obligatoire, vérifié AVANT la numérotation (F7 : sans lui, la base
  // refusait l'insertion et l'appelant recevait son message brut en erreur 500).
  if (typeof title !== "string" || !title.trim()) {
    return NextResponse.json({ error: "TITRE_REQUIS", message: "Le devis doit avoir un titre." }, { status: 400 });
  }

  // Génère le numéro de devis auto.
  //
  // Même correctif que sur les factures : plus de repli « D-YYYY-001 ». Un
  // repli silencieux donnait le même numéro à tous les devis d'un compte dès
  // que la séquence échouait, et rien ne le signalait. Un devis est moins
  // encadré qu'une facture, mais deux devis homonymes chez un même client
  // rendent la référence contractuelle inutilisable, et c'est elle qu'on cite
  // sur la facture qui suit.
  const { data: numData, error: numErr } = await supabase
    .rpc("next_proposal_number", { p_user_id: workspaceId });

  if (numErr || !numData) {
    console.error("[proposals] numérotation :", numErr?.message ?? "aucun numéro renvoyé");
    return NextResponse.json(
      {
        error: "NUMEROTATION_INDISPONIBLE",
        message:
          "Le numéro de devis n'a pas pu être attribué. Le devis n'a pas été créé : " +
          "mieux vaut réessayer que produire un numéro en doublon.",
      },
      { status: 500 }
    );
  }
  const proposalNumber = numData;

  // Lignes + totaux recalculés serveur. `items` absent ne doit pas faire un 500
  // (`.map` sur undefined) ; et les totaux d'un document signable ne dépendent
  // pas de valeurs envoyées par le client, l'empreinte de signature est
  // calculée sur ces montants stockés.
  const controle = controlerLignes(items, tva_rate ?? 0);
  if (!controle.ok) return NextResponse.json({ error: controle.erreur, message: controle.message }, { status: 400 });
  const itemsWithIds = ((items || []) as ProposalItem[]).map((item) => {
    // Nature de la ligne gardee seulement si valide (lib/nature-operation.ts).
    const { nature, ...reste } = item;
    return {
      ...reste,
      ...(nature === "goods" || nature === "services" ? { nature } : {}),
      id: item.id || uuidv4(),
      total: totalLigne(item),
    };
  });
  const tauxDevis = Number(tva_rate) || 0;
  const vDevis = ventilationTva(itemsWithIds, tauxDevis);
  const totalHtDevis = vDevis.total_ht;
  const totalTtcDevis = vDevis.total_ttc;

  const { data, error } = await supabase
    .from("proposals")
    .insert({
      user_id: workspaceId,
      created_by: user.id,
      proposal_number: proposalNumber,
      title,
      client_name,
      client_email,
      client_company,
      // L'adresse affichable est dérivée des champs saisis, jamais l'inverse.
      // Aucun de ces champs n'est requis : un devis doit pouvoir partir avec une
      // adresse incomplète, le manque est signalé au moment de la facture.
      ...(() => {
        // `country` inclus : sans lui, resolveAddress force « FR » et le pays
        // saisi est perdu. Voir app/api/invoices/route.ts pour la conséquence.
        const a = resolveAddress(
          { street: client_street, postcode: client_postcode, city: client_city, country: client_country },
          client_address
        );
        return {
          client_street: a.street,
          client_postcode: a.postcode,
          client_city: a.city,
          client_country: a.country,
          client_address: a.formatted,
        };
      })(),
      client_siren: client_siren || null,
      description,
      items: itemsWithIds,
      total_ht: totalHtDevis,
      tva_rate: tauxDevis,
      total_ttc: totalTtcDevis,
      valid_until,
      payment_terms,
      notes,
      ai_brief,
      status: "draft",
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ proposal: data }, { status: 201 });
}
