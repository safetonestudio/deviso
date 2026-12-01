import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { ligneNegative, nettoyerNature, resoudreCategorie } from "@/lib/nature-operation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { v4 as uuidv4 } from "uuid";
import type { ProposalItem } from "@/types";
import { getWorkspaceUserId, getWorkspaceProfile } from "@/lib/workspace";
import { resolveAddress } from "@/lib/address";
import { numeroDocument } from "@/lib/numerotation";
import { ventilationTva } from "@/lib/tva";
import { controlerLignes, totalLigne } from "@/lib/lignes-document";

// GET /api/invoices
export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const workspaceId = await getWorkspaceUserId(user.id);

  const { data, error } = await supabase
    .from("invoices")
    .select("*")
    .eq("user_id", workspaceId)
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ invoices: data });
}

// POST /api/invoices
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const workspaceId = await getWorkspaceUserId(user.id);
  // Bloquer les utilisateurs Free (pas de factures)
  const profile = await getWorkspaceProfile<{ plan: string | null, payment_method: string | null }>(
    workspaceId,
    "plan, payment_method"
  );

  if (!profile || profile.plan === "free") {
    return NextResponse.json(
      { error: "PLAN_REQUIRED", message: "La création de factures nécessite le plan Solo ou Pro." },
      { status: 403 }
    );
  }

  // Bloquer si aucun moyen de paiement configuré
  if (!profile.payment_method || profile.payment_method === "none") {
    return NextResponse.json(
      {
        error: "PAYMENT_NOT_CONFIGURED",
        message: "Configurez votre moyen de paiement dans l'onglet Paiements avant de créer une facture.",
      },
      { status: 403 }
    );
  }
  const body = await lireCorps(req);
  if (!body) return corpsInvalide();
  const invoiceType = body.invoice_type || "standard";

  // Un avoir ne se crée QUE par la route dédiée (app/api/invoices/[id]/avoir),
  // qui porte les gardes propres à l'avoir (un seul par facture, statut, lien).
  // Sans ce refus, un appel direct fabriquerait un avoir en les contournant.
  if (invoiceType === "avoir") {
    return NextResponse.json(
      { error: "AVOIR_ROUTE_DEDIEE", message: "Un avoir se crée depuis la facture d'origine, pas ici." },
      { status: 400 }
    );
  }

  // Liste blanche des champs acceptés à la création. Le reste du corps est
  // ignoré : sans cela, `...body` laissait poser des colonnes de cycle de vie
  // (superpdp_*, paid_at, chorus_pro_*, status…) par un appel API direct, une
  // facture pouvait naître « déjà transmise » ou « encaissée ». La route sœur
  // PATCH a sa propre liste blanche ; la création l'avait perdue.
  const CHAMPS_FACTURE = new Set([
    // `title` en a été retiré le 01/12/2026 : la colonne n'existe pas, tout
    // corps qui le portait finissait en erreur 500.
    "notes", "proposal_id",
    "client_name", "client_email", "client_company", "client_siren", "client_vat_number", "client_address",
    "client_street", "client_postcode", "client_city", "client_country", "client_directory_address",
    "seller_name", "seller_company", "seller_siren", "seller_tva_number", "seller_address",
    "seller_street", "seller_postcode", "seller_city", "seller_country",
    "items", "tva_rate", "issue_date", "due_date", "payment_terms",
    "language",
    "invoice_type", "deposit_percentage", "linked_invoice_id", "operation_category",
    "payment_on_debit", "type_code",
  ]);
  const champsFacture = Object.fromEntries(
    Object.entries(body as Record<string, unknown>).filter(([k]) => CHAMPS_FACTURE.has(k))
  );

  // Nature de l'operation (BT-23, 706/707, exigibilite de la TVA, categorie
  // du CA micro) : TOUJOURS DEDUITE des lignes (decision du 23/11/2026).
  // `operation_category` envoye par l'appelant est ignore, pour que PDF, XML,
  // FEC, Quadra et livre des recettes disent la meme chose. Toute ligne doit
  // porter sa nature, et aucun montant ne peut etre negatif (une annulation
  // passe par un avoir). Verifie AVANT la numerotation : un refus apres coup
  // laisserait un trou dans la sequence.
  const lignesRecues = (Array.isArray(body.items) ? body.items : []) as ProposalItem[];
  // Taux hors des taux légaux, montants non finis ou démesurés : refusés avant
  // la numérotation, comme le reste (lib/lignes-document.ts).
  const controle = controlerLignes(lignesRecues, body.tva_rate ?? 0);
  if (!controle.ok) return NextResponse.json({ error: controle.erreur, message: controle.message }, { status: 400 });
  if (lignesRecues.some(ligneNegative)) {
    return NextResponse.json(
      { error: "LIGNE_NEGATIVE", message: "Une ligne ne peut pas porter de montant négatif : pour annuler ou réduire une facture, créez un avoir." },
      { status: 400 }
    );
  }
  const resolution = resoudreCategorie(lignesRecues);
  if (!resolution.ok) {
    return NextResponse.json(
      {
        error: resolution.erreur,
        message: `${resolution.sansNature} ligne(s) sans nature : précisez s'il s'agit d'une vente de biens ou d'une prestation de services.`,
      },
      { status: 400 }
    );
  }

  // Génère le numéro de facture auto si absent. La règle vit dans
  // lib/numerotation.ts, partagée avec la création d'avoir, voir ce fichier
  // pour le pourquoi du refus plutôt que du repli.
  //
  // Le numéro envoyé par l'appelant est IGNORÉ (01/12/2026) : il était repris
  // tel quel s'il était fourni, ce qui laissait un appel direct choisir son
  // numéro et casser la séquence continue exigée (CGI, art. 242 nonies A).
  // L'écran n'en envoie jamais.
  let invoiceNumber: string | null = null;
  {
    try {
      invoiceNumber = await numeroDocument(supabase, workspaceId, invoiceType);
    } catch (err) {
      return NextResponse.json(
        {
          error: "NUMEROTATION_INDISPONIBLE",
          message: err instanceof Error ? err.message : "Numérotation indisponible.",
        },
        { status: 500 }
      );
    }
  }

  // Adresses : on dérive la forme affichable des champs saisis, des deux côtés.
  // Rien n'est requis, une facture doit pouvoir être créée avec une adresse
  // incomplète, quitte à ce que la bannière de conformité le signale ensuite.
  //
  // ⚠️ `country` doit être transmis. Il ne l'était pas, et `resolveAddress`
  // retombe alors sur « FR » : le pays du client ne pouvait donc JAMAIS valoir
  // autre chose que la France, quoi que l'utilisateur saisisse. Conséquence,
  // une facture à un client belge était classée B2B et envoyée dans le circuit
  // national, qui n'a pas à l'acheminer, le B2BInt était impossible par
  // construction, pas par oubli d'implémentation.
  const clientAddr = resolveAddress(
    {
      street: body.client_street,
      postcode: body.client_postcode,
      city: body.client_city,
      country: body.client_country,
    },
    body.client_address
  );
  const sellerAddr = resolveAddress(
    {
      street: body.seller_street,
      postcode: body.seller_postcode,
      city: body.seller_city,
      country: body.seller_country,
    },
    body.seller_address
  );


  /**
   * Les totaux sont RECALCULÉS ici, ils ne sont pas repris du corps de requête.
   *
   * Ils l'étaient : `...body` insérait `total_ht` et `total_ttc` tels que le
   * navigateur les avait calculés, sans qu'aucune vérification ne les relie
   * aux lignes ni au taux de TVA. Toute la justesse des montants d'une facture
   *, un document fiscal, reposait donc sur du code client, qu'un appel API
   * direct contourne en une ligne. On pouvait enregistrer une facture de trois
   * lignes à 100 € portant « total HT : 5 € ».
   *
   * Le serveur est le seul endroit où cette cohérence peut être garantie, et
   * c'est le même calcul que celui de l'écran : arrondi au centime sur chaque
   * ligne, puis sur la somme.
   */
  const itemsWithIds = ((body.items || []) as ProposalItem[]).map((item) => {
    // Le total de ligne est RECALCULÉ depuis quantité × prix unitaire quand les
    // deux sont fournis, plutôt que de faire confiance à `item.total` du client
    // (une ligne « 10 × 100 € = 100 € » était acceptable sinon). Repli sur
    // item.total pour un format sans quantité/prix.
    // Arrondi EXACT (lib/lignes-document.ts) : `centimes(q * pu)` donnait
    // 1,00 € pour 0,5 × 2,01 € quand l'écran affichait 1,01 €.
    // Nature gardee seulement si valide (toutes le sont : verifie plus haut).
    return {
      ...nettoyerNature(item),
      id: item.id || uuidv4(),
      total: totalLigne(item),
    };
  });


  const tvaRate = Number(body.tva_rate) || 0;
  const ventilation = ventilationTva(itemsWithIds, tvaRate);
  const totalHtCalcule = ventilation.total_ht;
  const totalTtcCalcule = ventilation.total_ttc;

  // Insertion par le serveur (01/12/2026) : la base n'accepte plus de création
  // de facture par un utilisateur (politique workspace_insert retirée), faute de
  // quoi un appel direct choisissait son numéro hors séquence. L'espace visé
  // vient de getWorkspaceUserId (jamais un rattachement comptable), le plan et
  // le moyen de paiement sont vérifiés plus haut.
  const { data, error } = await createAdminClient()
    .from("invoices")
    .insert({
      ...champsFacture,
      client_street: clientAddr.street,
      client_postcode: clientAddr.postcode,
      client_city: clientAddr.city,
      client_country: clientAddr.country,
      client_address: clientAddr.formatted,
      seller_street: sellerAddr.street,
      seller_postcode: sellerAddr.postcode,
      seller_city: sellerAddr.city,
      seller_country: sellerAddr.country,
      seller_address: sellerAddr.formatted,
      user_id: workspaceId,
      created_by: user.id,
      invoice_number: invoiceNumber,
      items: itemsWithIds,
      operation_category: resolution.categorie,
      tva_rate: tvaRate,
      total_ht: totalHtCalcule,
      total_ttc: totalTtcCalcule,
      status: "draft",
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ invoice: data }, { status: 201 });
}
