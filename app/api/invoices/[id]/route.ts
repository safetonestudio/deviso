import { fermerSessionsOuvertes } from "@/lib/paiement-carte";
import { ventilationTva } from "@/lib/tva";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { controlerLignes, totalLigne } from "@/lib/lignes-document";
import { ligneNegative, nettoyerNature, resoudreCategorie, type LigneNature } from "@/lib/nature-operation";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerTitulaire, exigerActe } from "@/lib/droits";
import { envoyerEncaissementPdp } from "@/lib/superpdp-encaissement";
import { estModeReglement } from "@/lib/recettes";
import {
  estDocumentLieNonEmis, MESSAGE_DOCUMENT_LIE_NON_EMIS,
  estPaiementAvantEmission, MESSAGE_PAIEMENT_AVANT_EMISSION,
} from "@/lib/numerotation";

type Params = { params: Promise<{ id: string }> };

const supabaseAdmin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  // Cette route n'avait aucune garde : un appel anonyme filtrait sur
  // `user?.id` valant undefined et repartait avec un 404 « facture
  // introuvable » au lieu d'un 401. Pas de fuite, mais mon audit affirmait
  // « 46 routes toutes protégées », c'était faux.
  if (!user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const workspaceId = await getWorkspaceUserId(user.id);

  const { data, error } = await supabase
    .from("invoices")
    .select("*")
    .eq("id", id)
    .eq("user_id", workspaceId)
    .single();

  if (error || !data) return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });

  // Enrichir linked_invoice_number pour les factures de solde
  let enriched = { ...data };
  if (data.linked_invoice_id) {
    const { data: linked } = await supabase
      .from("invoices")
      .select("invoice_number")
      .eq("id", data.linked_invoice_id)
      .single();
    if (linked) enriched.linked_invoice_number = linked.invoice_number;
  }

  return NextResponse.json({ invoice: enriched });
}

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

  // Marquer « payée » et dater le paiement déclenchent la déclaration
  // d'encaissement (fr:212) : réservé au titulaire du compte (décision du
  // 21/09, voir CLAUDE.md). Un membre édite la facture, il ne pointe pas les
  // paiements ni ne déclare la TVA.
  if (body.status === "paid" || body.paid_at !== undefined || body.payment_mode !== undefined) {
    const refusT = exigerTitulaire(user.id, workspaceId);
    if (refusT) return refusT;
  }

  // Annuler une facture (statut « cancelled ») retire un document de la
  // comptabilité : même niveau qu'encaisser ou supprimer, réservé au
  // titulaire. Sans cette garde, n'importe quel membre annulait une facture
  // de l'espace, y compris émise.
  if (body.status === "cancelled") {
    const refusT = exigerTitulaire(user.id, workspaceId);
    if (refusT) return refusT;
  }

  // Passer une facture à « envoyée », c'est l'envoyer au client : soumis à
  // l'autorisation `envoyer_facture` (même règle que le devis). Le paiement,
  // lui, reste titulaire seul (ci-dessus).
  if (body.status === "sent") {
    const refusActe = await exigerActe(user.id, workspaceId, "envoyer_facture");
    if (refusActe) return refusActe;
  }

  // Whitelist des champs modifiables, jamais user_id, invoice_number, etc.
  const ALLOWED = [
    "status", "client_name", "client_email", "client_company",
    // total_ht / total_ttc ne sont PAS repris du client : ils sont recalculés
    // serveur ci-dessous dès que `items` ou `tva_rate` change (un PATCH pouvait
    // sinon poser « total HT : 5 € » sur trois lignes à 100 €, comme le POST
    // l'interdisait déjà).
    "client_address", "client_vat_number", "items", "tva_rate",
    "issue_date", "due_date", "payment_terms", "notes", "invoice_type",
    "deposit_percentage", "linked_invoice_id", "operation_category",
    // `chorus_pro_ref` / `chorus_pro_submitted_at` n'y sont PLUS (revue du
    // 29/11/2026) : seule la route de dépôt les écrit. Les laisser ici
    // permettait `{ chorus_pro_ref: null }`, qui dégelait une facture déposée,
    // puis une réécriture de son contenu et un second dépôt chez la collectivité.
    "payment_on_debit", "type_code",
    // Date réelle de l'encaissement. Voir le commentaire de la colonne : c'est
    // elle qui détermine la période d'exigibilité déclarée, et elle n'est plus
    // corrigeable une fois le `fr:212` parti.
    "paid_at",
    // Mode de reglement, mention obligatoire du livre des recettes.
    "payment_mode",
  ] as const;
  const safeUpdate = Object.fromEntries(
    Object.entries(body).filter(([k]) => ALLOWED.includes(k as typeof ALLOWED[number]))
  );

  // Nature de l'operation : TOUJOURS deduite des lignes (lib/nature-operation.ts,
  // meme regle que la creation). Une valeur envoyee est ignoree ; des lignes
  // envoyees doivent toutes porter leur nature, sans montant negatif.
  delete safeUpdate.operation_category;
  if ("items" in safeUpdate || "tva_rate" in safeUpdate) {
    const controle = controlerLignes(safeUpdate.items, safeUpdate.tva_rate);
    if (!controle.ok) return NextResponse.json({ error: controle.erreur, message: controle.message }, { status: 400 });
  }
  if ("items" in safeUpdate) {
    const lignesRecues = (Array.isArray(safeUpdate.items) ? safeUpdate.items : []) as (LigneNature & { quantity?: unknown; unit_price?: unknown; total?: unknown })[];
    if (lignesRecues.some(ligneNegative)) {
      return NextResponse.json(
        { error: "LIGNE_NEGATIVE", message: "Une ligne ne peut pas porter de montant négatif : pour annuler ou réduire une facture, créez un avoir." },
        { status: 400 }
      );
    }
    const resolution = resoudreCategorie(lignesRecues);
    if (!resolution.ok) {
      return NextResponse.json(
        { error: resolution.erreur, message: `${resolution.sansNature} ligne(s) sans nature : précisez s'il s'agit d'une vente de biens ou d'une prestation de services.` },
        { status: 400 }
      );
    }
    safeUpdate.items = lignesRecues.map((l) => nettoyerNature(l));
    safeUpdate.operation_category = resolution.categorie;
  }

  if ("payment_mode" in safeUpdate && safeUpdate.payment_mode !== null && !estModeReglement(safeUpdate.payment_mode)) {
    return NextResponse.json({ error: "MODE_REGLEMENT_INVALIDE" }, { status: 400 });
  }

  // Charger la facture actuelle : statut (changement d'état) et items+taux
  // (recalcul des totaux).
  const { data: current } = await supabase
    .from("invoices")
    .select("status, invoice_number, issue_date, invoice_type, items, tva_rate, superpdp_invoice_id, chorus_pro_ref")
    .eq("id", id)
    .eq("user_id", workspaceId)
    .single();

  // Une facture transmise à la Plateforme Agréée, déposée sur Chorus Pro ou
  // encaissée est un document opposable, parti chez le client et
  // l'administration : son CONTENU ne se corrige plus, la voie légale est
  // l'avoir. On laisse passer les seuls champs de cycle de vie (statut, date
  // d'encaissement, références de dépôt) ; toute modification de lignes,
  // montants, parties ou dates sur une telle facture est refusée. Sans cela, un
  // PATCH { items } réécrivait total_ht/total_ttc en base et faisait diverger
  // l'enregistrement Deviso du document légal déjà émis.
  const CHAMPS_CONTENU = new Set([
    "client_name", "client_email", "client_company", "client_address",
    "client_vat_number", "items", "tva_rate", "issue_date", "due_date",
    "payment_terms", "notes", "invoice_type", "deposit_percentage",
    "linked_invoice_id", "operation_category", "payment_on_debit", "type_code",
  ]);
  const modifieContenu = Object.keys(safeUpdate).some((k) => CHAMPS_CONTENU.has(k));
  // Figée dès l'émission (décision du 01/12/2026, D2) : une facture émise ne
  // se modifie plus, elle se corrige par un avoir. Même règle en base
  // (déclencheur invoices_integrite), qui la fait tenir hors de cette route.
  const factureFigee =
    Boolean(current?.superpdp_invoice_id) ||
    Boolean(current?.chorus_pro_ref) ||
    (Boolean(current) && current?.status !== "draft");
  // Ressortir une facture de l'état « payée » annule un encaissement : c'est
  // le même acte que le pointer, réservé au titulaire. Sans cette garde, un
  // membre muni du seul droit `envoyer_facture` repassait une facture payée en
  // « envoyée », ce qui la dégelait.
  if (current?.status === "paid" && typeof body.status === "string" && body.status !== "paid") {
    const refusT = exigerTitulaire(user.id, workspaceId);
    if (refusT) return refusT;
  }
  // Une facture émise (transmise, déposée, encaissée) ne redevient jamais un
  // brouillon : « brouillon » est précisément ce qui rendait son contenu de
  // nouveau modifiable, et n'importe quel membre pouvait le poser.
  if (factureFigee && body.status === "cancelled" && current?.status !== "cancelled") {
    return NextResponse.json(
      {
        error: "FACTURE_FIGEE",
        message:
          "Une facture émise ne s'annule pas par son statut : elle sortirait de la comptabilité " +
          "sans contrepartie. Établissez un avoir.",
      },
      { status: 409 }
    );
  }
  // Une facture annulée garde son numéro dans la série : elle ne revient pas en
  // circulation (même règle en base).
  if (current?.status === "cancelled" && typeof body.status === "string" && body.status !== "cancelled") {
    return NextResponse.json(
      {
        error: "FACTURE_ANNULEE",
        message: "Une facture annulée ne revient pas en circulation. Créez une nouvelle facture.",
      },
      { status: 409 }
    );
  }
  if (factureFigee && body.status === "draft") {
    return NextResponse.json(
      {
        error: "FACTURE_FIGEE",
        message:
          "Cette facture a été émise : elle ne peut pas " +
          "redevenir un brouillon. Pour la corriger, créez un avoir.",
      },
      { status: 409 }
    );
  }
  // Brouillon déjà numéroté : sa date d'émission et son type (donc sa série)
  // sont fixés avec le numéro, sinon la chronologie de la série se brise.
  if (current?.invoice_number && (
    ("issue_date" in safeUpdate && safeUpdate.issue_date !== current.issue_date) ||
    ("invoice_type" in safeUpdate && safeUpdate.invoice_type !== current.invoice_type)
  )) {
    return NextResponse.json(
      {
        error: "NUMERO_ATTRIBUE",
        message: `Ce brouillon porte déjà le numéro ${current.invoice_number} : sa date et son type sont fixés avec lui.`,
      },
      { status: 409 }
    );
  }
  if (modifieContenu && factureFigee) {
    return NextResponse.json(
      {
        error: "FACTURE_FIGEE",
        message:
          "Cette facture a été émise : son contenu " +
          "ne peut plus être modifié. Pour la corriger, créez un avoir.",
      },
      { status: 409 }
    );
  }

  // Recalcul serveur des totaux dès que les lignes ou le taux changent. Les
  // montants d'un document fiscal ne dépendent jamais de valeurs envoyées par
  // le client : on repart des lignes effectives (celles du PATCH, sinon celles
  // en base) et du taux effectif.
  if ("items" in safeUpdate || "tva_rate" in safeUpdate) {
    type Ligne = { quantity?: unknown; unit_price?: unknown; total?: unknown };
    const lignesSrc = (("items" in safeUpdate ? safeUpdate.items : current?.items) || []) as Ligne[];
    const taux = Number("tva_rate" in safeUpdate ? safeUpdate.tva_rate : current?.tva_rate) || 0;
    const lignes = lignesSrc.map((it) => ({ ...it, total: totalLigne(it) }));
    const v = ventilationTva(lignes, taux);
    safeUpdate.items = lignes;
    safeUpdate.total_ht = v.total_ht;
    safeUpdate.total_ttc = v.total_ttc;
  }

  // Rien à écrire (par exemple une catégorie envoyée seule, ignorée car
  // toujours déduite des lignes) : on renvoie la facture telle qu'elle est.
  if (Object.keys(safeUpdate).length === 0) {
    const { data: inchangee } = await supabase.from("invoices").select("*").eq("id", id).eq("user_id", workspaceId).maybeSingle();
    if (!inchangee) return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
    return NextResponse.json({ invoice: inchangee });
  }

  const { data, error } = await supabase
    .from("invoices")
    .update(safeUpdate)
    .eq("id", id)
    .eq("user_id", workspaceId)
    .select()
    .maybeSingle();

  // Émission refusée par la base : facture de solde ou avoir dont le document
  // référencé n'est pas encore émis (lib/numerotation.ts).
  if (error && estDocumentLieNonEmis(error.message)) {
    return NextResponse.json({ error: MESSAGE_DOCUMENT_LIE_NON_EMIS, message: MESSAGE_DOCUMENT_LIE_NON_EMIS }, { status: 409 });
  }
  // Encaissement daté d'avant l'émission (la date d'émission peut avoir été
  // ramenée à aujourd'hui par la base).
  if (error && estPaiementAvantEmission(error.message)) {
    return NextResponse.json({ error: MESSAGE_PAIEMENT_AVANT_EMISSION, message: MESSAGE_PAIEMENT_AVANT_EMISSION }, { status: 409 });
  }
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Aucune ligne touchée : la facture n'existe pas, ou elle n'appartient pas à
  // cet espace. C'est un 404, pas un 500.
  //
  // Avec `.single()`, l'absence de ligne était une ERREUR Postgres, et la route
  // répondait « 500 », un incident serveur, là où il ne s'était rien passé
  // d'anormal. Le message renvoyé exposait au passage le détail de la requête,
  // et l'appelant ne pouvait pas distinguer « je n'ai pas le droit » de « votre
  // serveur est cassé ».
  if (!data) {
    return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
  }

  // Le passage à « payée » déclare l'encaissement, ici et pas ailleurs.
  //
  // `fr:212 Encaissée` est l'un des quatre statuts obligatoires de la réforme,
  // et le seul qui incombe à l'émetteur. La documentation Super PDP est nette :
  // les données d'e-reporting de paiement sont construites **à partir de ce
  // message**. Sans lui, l'administration ne reçoit jamais le paiement.
  //
  // Il était jusqu'ici envoyé par ses appelants : le composant React de la page
  // de détail, et le webhook Stripe. Les deux chemins réels étaient donc
  // couverts, mais parce que quelqu'un avait pensé à câbler chacun d'eux. La
  // route qui voit *vraiment* passer le changement d'état, elle, n'en tirait
  // qu'une notification. Le jour où un rapprochement bancaire, un import de
  // relevé ou une action en masse marque une facture payée, la déclaration ne
  // suivrait pas, et rien ne le signalerait.
  //
  // On accroche donc l'obligation au **fait** plutôt qu'à ses appelants. C'est
  // idempotent (`superpdp_encaisse_at` garde la trace) et best-effort : Deviso
  // reste la source de vérité sur le paiement même si la Plateforme Agréée est
  // momentanément muette. L'utilisateur ne doit pas voir sa facture « non
  // payée » pour une raison qui ne le concerne pas.
  // Paiement par carte : une facture qui cesse d'être « envoyée » (payée par
  // un autre moyen, annulée) n'est plus payable ; un avoir émis annule la
  // facture qu'il corrige. Les pages de paiement Stripe encore ouvertes sont
  // fermées, sinon le client pouvait encore payer pendant 31 minutes.
  if (current?.status === "sent" && data.status !== "sent") {
    await fermerSessionsOuvertes(workspaceId, id);
  }
  if (data.invoice_type === "avoir" && data.linked_invoice_id && current?.status === "draft" && data.status !== "draft") {
    await fermerSessionsOuvertes(workspaceId, data.linked_invoice_id);
  }

  let facture = data;
  if (body.status === "paid" && current?.status !== "paid") {
    if (facture?.superpdp_invoice_id && !facture.superpdp_encaisse_at) {
      // La date de paiement, si on la connaît. Sans elle, la plateforme date
      // l'encaissement du jour de l'appel, ce qui est faux dès qu'on pointe un
      // virement avec quelques jours de retard, et faux précisément sur la
      // donnée qui fixe la période d'exigibilité de la TVA. On lit la colonne
      // relue plutôt que le corps de la requête : une facture déjà datée par un
      // autre chemin (import, rapprochement) doit valoir autant qu'une saisie.
      const resultat = await envoyerEncaissementPdp(workspaceId, id, facture?.paid_at ?? null);
      if (resultat.ok) {
        // La ligne renvoyée a été lue AVANT la déclaration : sans cette
        // relecture, l'écran afficherait une facture payée mais pas encore
        // encaissée jusqu'au prochain chargement.
        const { data: relue } = await supabase
          .from("invoices").select().eq("id", id).eq("user_id", workspaceId).single();
        if (relue) facture = relue;
      } else if (resultat.raison !== "non_transmise") {
        console.error(
          `[invoices PATCH] encaissement PDP ${id} : ${resultat.raison}`,
          resultat.detail ?? ""
        );
      }
    }
  }

  // Notification quand une facture passe à "paid"
  if (body.status === "paid" && current?.status !== "paid") {
    const invoiceNum = current?.invoice_number || data.invoice_number || "Facture";
    await supabaseAdmin.from("notifications").insert({
      user_id: user.id,
      type: "invoice_paid",
      title: "Facture marquée payée",
      body: `La facture ${invoiceNum} a été marquée comme payée.`,
      link: `/invoices/${id}`,
    });
  }

  return NextResponse.json({ invoice: facture });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const workspaceId = await getWorkspaceUserId(user.id);

  // Supprimer un document est réservé au titulaire.
  const refusT = exigerTitulaire(user.id, workspaceId);
  if (refusT) return refusT;

  // Une facture déjà transmise à la Plateforme Agréée n'est JAMAIS supprimable,
  // titulaire compris : elle existe chez le client et chez l'administration, et
  // la faire disparaître de Deviso trouerait la numérotation continue et le FEC
  // (art. 242 nonies A). La voie légale est l'avoir.
  const { data: facture } = await supabase
    .from("invoices")
    .select("status, invoice_number, superpdp_invoice_id, chorus_pro_ref, chorus_pro_depot_debute_at, superpdp_emission_debutee_at")
    .eq("id", id)
    .eq("user_id", workspaceId)
    .maybeSingle();
  if (facture?.superpdp_invoice_id) {
    return NextResponse.json(
      { error: "FACTURE_TRANSMISE", message: "Cette facture a été transmise à la Plateforme Agréée : elle ne peut pas être supprimée. Établissez un avoir." },
      { status: 409 }
    );
  }
  // Seul un brouillon se supprime (01/12/2026) : une facture émise porte un
  // numéro de la séquence continue, la supprimer y ferait un trou. Même règle
  // en base (déclencheur invoices_integrite).
  // Transmission en cours (marque posée il y a moins de dix minutes, durée de
  // réservation des routes de dépôt) : on ne supprime pas sous leurs pieds.
  const enCours = (d: string | null | undefined) => Boolean(d) && Date.now() - new Date(d as string).getTime() < 10 * 60 * 1000;
  if (facture && (enCours(facture.chorus_pro_depot_debute_at) || enCours(facture.superpdp_emission_debutee_at))) {
    return NextResponse.json(
      { error: "TRANSMISSION_EN_COURS", message: "Cette facture est en cours de transmission : réessayez dans quelques minutes." },
      { status: 409 }
    );
  }
  if (facture && (facture.status !== "draft" || facture.chorus_pro_ref)) {
    return NextResponse.json(
      { error: "FACTURE_FIGEE", message: "Une facture émise ne se supprime pas. Établissez un avoir." },
      { status: 409 }
    );
  }

  // Un brouillon qui a déjà reçu son numéro (envoi par e-mail interrompu) ne
  // se supprime plus : le numéro est sorti, sa disparition serait un trou.
  // Il s'annule (PATCH status « cancelled »). Même règle en base.
  if (facture?.invoice_number) {
    return NextResponse.json(
      {
        error: "NUMERO_ATTRIBUE",
        message: `Ce brouillon a déjà reçu le numéro ${facture.invoice_number} : le supprimer laisserait un trou dans la numérotation. Annulez-le, ou envoyez-le.`,
      },
      { status: 409 }
    );
  }

  // `.select()` pour SAVOIR si une ligne a été supprimée. Sans lui, une
  // suppression qui ne touche aucune ligne (id inconnu, mauvais espace)
  // répondait « success », l'écran redirigeait, l'utilisateur croyait la
  // facture partie.
  const { data: supprimee, error } = await supabase
    .from("invoices")
    .delete()
    .eq("id", id)
    .eq("user_id", workspaceId)
    .select("id")
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!supprimee) return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
  return NextResponse.json({ success: true });
}
