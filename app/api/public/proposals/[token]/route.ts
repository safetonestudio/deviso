import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { createAdminClient } from "@/lib/supabase/admin";
import { createHash } from "crypto";
import { publicBaseUrl } from "@/lib/public-url";
import { notifierProprietaire } from "@/lib/notifications";
import { echapperHtml } from "@/lib/emails/html";
import { EXPEDITEUR_DEVISO } from "@/lib/expediteur";

/**
 * Piste d'audit e-signature : hash SHA-256 du contenu du devis figé au
 * moment de la signature. Champs stables uniquement (pas de status/updated_at).
 */
function computeSignatureHash(proposal: Record<string, unknown>, signerName: string | undefined, signedAt: string): string {
  const frozen = {
    id: proposal.id,
    proposal_number: proposal.proposal_number,
    title: proposal.title,
    client_name: proposal.client_name,
    client_email: proposal.client_email,
    client_company: proposal.client_company,
    client_address: proposal.client_address,
    client_siren: proposal.client_siren,
    description: proposal.description,
    items: proposal.items,
    total_ht: proposal.total_ht,
    tva_rate: proposal.tva_rate,
    total_ttc: proposal.total_ttc,
    valid_until: proposal.valid_until,
    payment_terms: proposal.payment_terms,
    notes: proposal.notes,
    created_at: proposal.created_at,
    signer_name: signerName ?? null,
    signed_at: signedAt,
  };
  return createHash("sha256").update(JSON.stringify(frozen)).digest("hex");
}

/** IP réelle du client derrière Vercel (x-forwarded-for = "client, proxy1, ..."). */
function clientIp(req: NextRequest): string | null {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip");
}

type Params = { params: Promise<{ token: string }> };

const admin = createAdminClient();

export async function GET(_req: NextRequest, { params }: Params) {
  const { token } = await params;
  if (!token) return NextResponse.json({ error: "Token manquant" }, { status: 400 });

  // On énumère les colonnes plutôt que `select("*")`.
  //
  // Cette réponse part chez le client final, non authentifié : tout ce qu'elle
  // contient est lisible par quiconque détient le lien. `*` y faisait passer
  // des champs qui n'ont rien à y faire, le brouillon d'IA (`ai_brief`), le
  // compteur de relances et la date de la dernière, et surtout l'empreinte de
  // signature, l'IP et le user-agent du signataire. Ces trois derniers sont la
  // piste d'audit : elle est faite pour être opposable, pas pour circuler.
  //
  // La liste correspond à ce que `lib/devis-contenu.ts` affiche
  // réellement. La route POST, elle, garde `select("*")` : elle calcule
  // l'empreinte du document figé et a besoin de tout.
  const { data: proposal, error } = await admin
    .from("proposals")
    // Une seule chaîne littérale, sans concaténation : supabase-js déduit le
    // type de la réponse de la forme littérale du `select`, et une expression
    // `"a" + "b"` lui fait perdre ce typage.
    .select("id, user_id, share_token, status, title, proposal_number, description, items, total_ht, total_ttc, tva_rate, payment_terms, notes, valid_until, created_at, signed_at, signer_name, viewed_at, client_name, client_company, client_email, client_siren, client_address, client_street, client_postcode, client_city, client_country")
    .eq("share_token", token)
    .single();

  if (error || !proposal) return NextResponse.json({ error: "Devis introuvable" }, { status: 404 });

  const { data: profile } = await admin
    .from("profiles")
    .select("full_name, company_name, email, phone, address, siret, tva_number, tva_regime, logo_url, proposal_color, proposal_template, plan, cgv_text, subdomain")
    .eq("id", proposal.user_id)
    .single();

  // Première ouverture par le client : on la DATE. `viewed_at` existait en
  // base et était lu partout, mais rien ne l'écrivait (04/12/2026) : le fil
  // « Boutique Élégance a ouvert son devis » de l'Accueil n'avait aucune date.
  // Le filtre sur le statut rend l'écriture unique, même en cas de double appel.
  if (proposal.status === "sent") {
    const viewedAt = new Date().toISOString();
    await admin.from("proposals").update({ status: "viewed", viewed_at: viewedAt }).eq("id", proposal.id).eq("status", "sent");
    proposal.status = "viewed";
    proposal.viewed_at = viewedAt;
  }

  // Hôte sous lequel ce devis doit être servi. Sans ce contrôle, n'importe quel
  // client Pro pouvait afficher le devis d'un autre sous sa propre marque en
  // collant le jeton derrière son sous-domaine.
  const canonicalHost = new URL(publicBaseUrl(profile)).host;

  return NextResponse.json({
    proposal,
    profile: profile ?? null,
    plan: profile?.plan ?? "free",
    canonicalHost,
  });
}

export async function POST(req: NextRequest, { params }: Params) {
  const { token } = await params;
  if (!token) return NextResponse.json({ error: "Token manquant" }, { status: 400 });
  const body = await lireCorps(req);
  if (!body) return corpsInvalide();
  const action: "sign" | "decline" | "view" = body.action;
  const signerName: string | undefined = body.signer_name;

  if (!action) return NextResponse.json({ error: "Action requise" }, { status: 400 });

  const { data: proposal, error } = await admin
    .from("proposals")
    .select("*")
    .eq("share_token", token)
    .single();

  if (error || !proposal) return NextResponse.json({ error: "Devis introuvable" }, { status: 404 });

  if (action !== "view" && (proposal.status === "signed" || proposal.status === "declined")) {
    return NextResponse.json({ error: "Ce devis a déjà été traité." }, { status: 409 });
  }

  if (action === "view") {
    if (proposal.status === "sent") {
      await admin.from("proposals").update({ status: "viewed", viewed_at: new Date().toISOString() }).eq("id", proposal.id).eq("status", "sent");
    }
    return NextResponse.json({ success: true });
  }

  if (action === "sign") {
    // Horodatage serveur + piste d'audit (IP, user-agent, hash du document figé)
    const signedAt = new Date().toISOString();
    const updateData: Record<string, unknown> = {
      status: "signed",
      approval_status: "approved",
      signed_at: signedAt,
      signer_ip: clientIp(req),
      signer_user_agent: req.headers.get("user-agent")?.slice(0, 500) ?? null,
      signature_hash: computeSignatureHash(proposal, signerName, signedAt),
    };
    if (signerName) updateData.signer_name = signerName;

    // Update CONDITIONNEL sur le statut : deux signatures concurrentes passent
    // toutes deux le contrôle plus haut (lu puis écrit). Sans cette condition,
    // la seconde écraserait la piste d'audit (IP, empreinte, nom) de la
    // première, sur une signature opposable. La base n'en laisse passer qu'une.
    const { data: updated, error: updateError } = await admin
      .from("proposals")
      .update(updateData)
      .eq("id", proposal.id)
      .not("status", "in", "(signed,declined)")
      .select()
      .maybeSingle();

    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 });
    if (!updated) return NextResponse.json({ error: "Ce devis a déjà été traité." }, { status: 409 });

    // La notification en base d'abord, le courriel ensuite.
    //
    // La signature d'un devis est l'événement commercial le plus important du
    // produit, et il n'en restait AUCUNE trace durable : le seul signal était
    // un courriel dont l'échec était avalé par un `catch` vide. Resend refuse
    // une fois, et le freelance n'apprend jamais qu'il a décroché la mission -
    // sauf s'il pense à rouvrir son tableau de bord.
    //
    // `NotificationBell` savait pourtant déjà afficher `proposal_signed` et
    // `proposal_declined` : les icônes existent depuis toujours, personne
    // n'avait jamais inséré les lignes.
    //
    // Destinataire : `proposal.user_id`, le propriétaire de l'espace. C'est le
    // client qui signe, il n'y a pas d'utilisateur connecté à qui rattacher
    // l'événement.
    await notifierProprietaire(admin, proposal.user_id, {
      type: "proposal_signed",
      title: "Devis signé",
      body: `${signerName || proposal.client_name || "Votre client"} a signé « ${proposal.title || "votre devis"} ».`,
      link: `/proposals/${proposal.id}`,
    });

    try {
      const { data: profile } = await admin
        .from("profiles")
        .select("email, full_name, company_name, is_demo")
        .eq("id", proposal.user_id)
        .single();
      // Aucun courriel réel depuis un compte de démonstration : son adresse est
      // fictive (rebond dur qui abîme la réputation d'envoi du domaine), et un
      // visiteur peut signer un devis de la démo par son lien public.
      if (profile?.email && !profile.is_demo) {
        const { resend } = await import("@/lib/resend");
        // Le nom du signataire vient du formulaire public : il est saisi par le
        // client, donc par n'importe qui détenant le lien. Interpolé tel quel,
        // il entrait comme du HTML dans un message signé par notre domaine.
        const qui = echapperHtml(signerName || proposal.client_name || "Votre client");
        const titre = echapperHtml(proposal.title || "");
        await resend.emails.send({
          from: EXPEDITEUR_DEVISO,
          to: profile.email,
          subject: `Devis signé : ${proposal.title || "votre devis"}`,
          html: `<p>Bonjour,</p><p><strong>${qui}</strong> vient de signer votre devis <em>${titre}</em>.</p><p>Connectez-vous à <a href="https://getdeviso.fr/dashboard">votre espace Deviso</a> pour créer la facture.</p><p>L'équipe Deviso</p>`,
        });
      }
    } catch (err) {
      // L'échec n'est plus muet. La notification en base, elle, est déjà posée :
      // l'information n'est pas perdue, seul le courriel l'est.
      console.error(`[proposals/sign] courriel de signature non envoyé (devis ${proposal.id}) :`, err);
    }

    return NextResponse.json({ proposal: updated });
  }

  if (action === "decline") {
    const { data: updated, error: updateError } = await admin
      .from("proposals")
      .update({ status: "declined", approval_status: "rejected" })
      .eq("id", proposal.id)
      .not("status", "in", "(signed,declined)")
      .select()
      .maybeSingle();

    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 });
    if (!updated) return NextResponse.json({ error: "Ce devis a déjà été traité." }, { status: 409 });

    // Même raison que pour la signature : un refus se sait, et il se retrouve.
    await notifierProprietaire(admin, proposal.user_id, {
      type: "proposal_declined",
      title: "Devis refusé",
      body: `${proposal.client_company || proposal.client_name || "Votre client"} a refusé « ${proposal.title || "votre devis"} ».`,
      link: `/proposals/${proposal.id}`,
    });

    try {
      const { data: profile } = await admin
        .from("profiles")
        .select("email, full_name, company_name, is_demo")
        .eq("id", proposal.user_id)
        .single();
      if (profile?.email && !profile.is_demo) {
        const { resend } = await import("@/lib/resend");
        const titre = echapperHtml(proposal.title || "");
        await resend.emails.send({
          from: EXPEDITEUR_DEVISO,
          to: profile.email,
          subject: `Devis refusé : ${proposal.title || "votre devis"}`,
          html: `<p>Bonjour,</p><p>Votre devis <em>${titre}</em> a été refusé par le client.</p><p>Connectez-vous à <a href="https://getdeviso.fr/dashboard">votre espace Deviso</a> pour en savoir plus.</p><p>L'équipe Deviso</p>`,
        });
      }
    } catch (err) {
      console.error(`[proposals/decline] courriel de refus non envoyé (devis ${proposal.id}) :`, err);
    }

    return NextResponse.json({ proposal: updated });
  }

  return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
}
