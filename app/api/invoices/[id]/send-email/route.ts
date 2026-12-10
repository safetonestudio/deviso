import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { officialiserFacture, DocumentLieNonEmis } from "@/lib/numerotation";
import { generateFacturXPdf, facturxFilename } from "@/lib/facturx";
import { documentLie } from "@/lib/document-lie";
import { envoyerCourriel } from "@/lib/resend";
import { expediteur } from "@/lib/expediteur";
import type { Invoice } from "@/types";
import { getWorkspaceUserId, getWorkspaceProfile } from "@/lib/workspace";
import { exigerActe } from "@/lib/droits";
import { piedDePageMarque } from "@/lib/emails/branding";
import { euros } from "@/lib/format";
import { codePaiementFacture } from "@/lib/reference-paiement";
import { lienCarteSiProposee, fermerSessionsOuvertes } from "@/lib/paiement-carte";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  // Les documents appartiennent à l'espace de travail, pas au collaborateur :
  // filtrer sur user.id renvoyait 404 à tout membre d'équipe, alors que la
  // liste les affichait. Le plan Pro est vendu sur le multi-utilisateurs.
  const workspaceId = await getWorkspaceUserId(user.id);
  const refusActe = await exigerActe(user.id, workspaceId, "envoyer_facture");
  if (refusActe) return refusActe;

  const { data, error } = await supabase
    .from("invoices")
    .select("*")
    .eq("id", id)
    .eq("user_id", workspaceId)
    .single();

  if (error || !data) return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });

  let invoice = data as Invoice;
  const destinataire = invoice.client_email;
  if (!destinataire) return NextResponse.json({ error: "Email client manquant" }, { status: 400 });

  // Une facture annulée ne s'émet pas et ne part pas : son numéro reste dans la série.
  if (invoice.status === "cancelled") {
    return NextResponse.json({ error: "Facture annulée : elle ne peut pas être envoyée." }, { status: 409 });
  }

  // Un brouillon reçoit son numéro ICI, avant que le PDF joint ne soit produit
  // (01/12/2026 : le numéro est attribué à l'émission, plus à la création).
  // Si l'envoi échoue plus bas, le brouillon garde son numéro : il se renvoie
  // ou s'annule, il ne se supprime plus (ce serait un trou dans la série).
  if (!invoice.invoice_number) {
    try {
      await officialiserFacture(createAdminClient(), id);
    } catch (e) {
      return NextResponse.json(
        { error: (e as Error).message },
        { status: e instanceof DocumentLieNonEmis ? 409 : 500 }
      );
    }
    const { data: relue } = await supabase.from("invoices").select("*").eq("id", id).eq("user_id", workspaceId).maybeSingle();
    if (!relue?.invoice_number) {
      return NextResponse.json({ error: "Le numéro n'a pas pu être attribué, rien n'a été envoyé." }, { status: 500 });
    }
    invoice = relue as Invoice;
  }

  // Le profil de l'ESPACE, pas celui de la personne connectée.
  //
  // Ce `.eq("id", user.id)` était un défaut discret et coûteux : sur un plan
  // Pro multi-utilisateurs, un collaborateur agissant sur un document de
  // l'espace lisait SON profil. Selon la route, cela donnait un PDF portant
  // son IBAN (ou aucun) au lieu de celui de l'entreprise, le client paie
  // alors sur le mauvais compte, ou un refus « plan insuffisant » sur une
  // fonction que l'espace paie pourtant.
  const profileData = await getWorkspaceProfile<{ proposal_color: string | null; proposal_template: string | null; payment_method: string | null; payment_link_provider: string | null; payment_link_profile: string | null; bank_iban: string | null; bank_bic: string | null; bank_account_name: string | null; plan: string | null; company_name: string | null; full_name: string | null; email: string | null }>(
    workspaceId,
    "proposal_color, proposal_template, payment_method, payment_link_provider, payment_link_profile, bank_iban, bank_bic, bank_account_name, plan, company_name, full_name, email"
  );

  const accentColor = profileData?.proposal_color ?? undefined;
  const paymentMethod = (profileData?.payment_method || "none") as "none" | "link" | "bank" | "both";
  const profilePaymentLink = profileData?.payment_link_profile ?? null;
  const paymentInfo = profileData ? {
    method: paymentMethod,
    linkProvider: profileData.payment_link_provider,
    linkUrl: profilePaymentLink,
    bankIban: profileData.bank_iban,
    bankBic: profileData.bank_bic,
    bankAccountName: profileData.bank_account_name,
  } : undefined;

  // Le PDF envoyé au client doit être le MÊME que celui qu'il télécharge :
  // cette route ne passait ni le numéro ni la date du document lié, donc un
  // avoir partait avec un XML non conforme (BR-FR-CO-05) et une facture de
  // solde sans son bandeau « vient en déduction de… ».
  /**
   * Un avoir n'est pas une facture à payer, et le courriel le disait quand
   * même.
   *
   * Le gabarit était unique, sans aucun test sur le type du document : l'objet
   * annonçait « Votre facture », le corps « veuillez trouver ci-joint la
   * facture », l'encadré « à régler avant le … », et venaient ensuite le bouton
   * « Payer en ligne » et l'IBAN. Le PDF joint, lui, fait exactement l'inverse
   * et le dit en commentaire : sur un avoir, rien n'est à payer, c'est le
   * vendeur qui doit. Le client recevait donc un document intitulé AVOIR dans
   * un message qui lui réclamait 1 200 €.
   */
  const estAvoir = invoice.invoice_type === "avoir" || invoice.type_code === "381";

  const lie = await documentLie(supabase, invoice, workspaceId);
  const pdfBuffer = await generateFacturXPdf(invoice, { accent: accentColor, modele: profileData?.proposal_template }, paymentInfo, lie.numero, lie.date);
  const filename = facturxFilename(invoice);
  const amount = euros(invoice.total_ttc);
  const clientName = invoice.client_company || invoice.client_name || "Client";
  const senderName = invoice.seller_company || invoice.seller_name || "Votre prestataire";
  const invoiceDisplayName = profileData?.company_name || invoice.seller_company || profileData?.full_name || "Votre prestataire";
  const dueDate = invoice.due_date
    ? new Date(invoice.due_date).toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" })
    : null;

  // Lien de paiement : priorité au lien du profil, fallback sur l'ancien lien Stripe de la facture
  const paymentLinkForEmail = (paymentMethod === "link" || paymentMethod === "both") ? profilePaymentLink : null;
  // Paiement par carte (Stripe Connect, compte de l'utilisateur) : s'il est
  // proposé pour cette facture, son bouton passe en premier ; le lien externe
  // choisi par l'utilisateur (PayPal, SumUp…) reste proposé en dessous, en
  // second, il ne disparaît jamais du courriel. La facture est encore brouillon au
  // moment de l'envoi : on la juge telle qu'elle sera, envoyée.
  const lienCarte = estAvoir ? null : await lienCarteSiProposee(workspaceId, {
    ...invoice,
    status: invoice.status === "draft" ? "sent" : invoice.status,
  });
  const showBankInEmail = (paymentMethod === "bank" || paymentMethod === "both") && profileData?.bank_iban;

  // Code de paiement à recopier dans le motif du virement (aucun pour un avoir).
  const codePaiement = estAvoir ? null : codePaiementFacture(invoice);

  const brand = accentColor || "#4f46e5";
  const html = `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;">
        <tr><td style="background:${brand};padding:28px 36px;">
          <span style="color:#ffffff;font-size:18px;font-weight:700;">${invoiceDisplayName}</span>
        </td></tr>
        <tr><td style="padding:36px;">
          <p style="margin:0 0 6px;font-size:20px;font-weight:700;color:#0f172a;">Bonjour ${clientName},</p>
          <p style="margin:0 0 24px;font-size:15px;color:#64748b;line-height:1.6;">
            ${estAvoir
              ? `Veuillez trouver ci-joint l'avoir émis par <strong style="color:#0f172a;">${invoiceDisplayName}</strong>. Aucun paiement ne vous est demandé : ce document annule tout ou partie d'une facture précédente.`
              : `Veuillez trouver ci-joint la facture de <strong style="color:#0f172a;">${invoiceDisplayName}</strong>.`}
          </p>
          <div style="background:#f8fafc;border-radius:12px;padding:20px;margin-bottom:28px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size:13px;color:#64748b;">${estAvoir ? "Numéro d'avoir" : "Numéro de facture"}</td>
                <td align="right" style="font-size:13px;font-weight:700;color:#0f172a;">${invoice.invoice_number}</td>
              </tr>
              <tr>
                <td style="font-size:13px;color:#64748b;padding-top:8px;">Montant</td>
                <td align="right" style="font-size:18px;font-weight:800;color:#0f172a;padding-top:8px;">${amount}</td>
              </tr>
              ${dueDate && !estAvoir ? `<tr>
                <td style="font-size:13px;color:#64748b;padding-top:8px;">À régler avant le</td>
                <td align="right" style="font-size:13px;font-weight:700;color:${brand};padding-top:8px;">${dueDate}</td>
              </tr>` : ""}
            </table>
          </div>
          ${lienCarte ? `
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">
            <tr><td align="center">
              <a href="${lienCarte}" style="display:inline-block;background:${brand};color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:14px 36px;border-radius:12px;">
                Payer par carte &rarr;
              </a>
            </td></tr>
          </table>${paymentLinkForEmail ? `
          <p style="margin:-12px 0 24px;font-size:13px;color:#64748b;text-align:center;">
            Autre moyen de paiement : <a href="${paymentLinkForEmail}" style="color:${brand};font-weight:600;">payer en ligne</a>
          </p>` : ""}` : ""}
          ${paymentLinkForEmail && !estAvoir && !lienCarte ? `
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">
            <tr><td align="center">
              <a href="${paymentLinkForEmail}" style="display:inline-block;background:${brand};color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:14px 36px;border-radius:12px;">
                Payer en ligne &rarr;
              </a>
            </td></tr>
          </table>` : ""}
          ${showBankInEmail && !estAvoir ? `
          <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:20px;margin-bottom:24px;">
            <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#166534;text-transform:uppercase;letter-spacing:0.5px;">Virement bancaire</p>
            ${profileData?.bank_account_name ? `<p style="margin:0 0 4px;font-size:13px;color:#166534;">Titulaire : <strong>${profileData.bank_account_name}</strong></p>` : ""}
            <p style="margin:0 0 4px;font-size:13px;color:#166534;font-family:monospace;">IBAN : ${(profileData?.bank_iban || "").replace(/(.{4})/g, "$1 ").trim()}</p>
            ${profileData?.bank_bic ? `<p style="margin:0;font-size:13px;color:#166534;font-family:monospace;">BIC : ${profileData.bank_bic}</p>` : ""}
            ${codePaiement ? `<p style="margin:8px 0 0;font-size:13px;color:#166534;">Référence à indiquer dans le motif : <strong style="font-family:monospace;white-space:nowrap;">${codePaiement.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</strong></p>` : ""}
          </div>` : ""}
          <p style="margin:0;font-size:13px;color:#94a3b8;text-align:center;">
            ${estAvoir ? "L\'avoir Factur-X est joint en PDF à cet email." : "La facture Factur-X est jointe en PDF à cet email."}
          </p>
        </td></tr>
        ${piedDePageMarque(profileData?.plan, "Facture émise via", brand)
          ? `<tr><td style="background:#f8fafc;padding:16px 36px;border-top:1px solid #e2e8f0;">${piedDePageMarque(profileData?.plan, "Facture émise via", brand)}</td></tr>`
          : ""}
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const invoiceFrom = expediteur(invoiceDisplayName);

  const { error: emailError } = await envoyerCourriel(user.id, {
    from: invoiceFrom,
    // Idem : une question sur la facture doit atterrir chez l'émetteur.
    ...(profileData?.email ? { replyTo: profileData.email } : {}),
    to: destinataire,
    subject: estAvoir
      ? `Avoir de ${invoiceDisplayName}, ${invoice.invoice_number} (${amount})`
      : `Votre facture de ${invoiceDisplayName}, ${invoice.invoice_number} (${amount})`,
    html,
    attachments: [
      {
        filename,
        content: Buffer.from(pdfBuffer).toString("base64"),
      },
    ],
  });

  if (emailError) {
    // Le message de Resend est en anglais et parle de son API, pas du problème
    // de l'utilisateur. On le journalise et on traduit ce qui est actionnable.
    console.error("[invoices/send-email]", emailError.message);
    const brut = emailError.message ?? "";
    const message = /`to` field|email address/i.test(brut)
      ? "L'adresse email du client est invalide. Corrigez-la sur la facture avant de renvoyer."
      : /rate|limit/i.test(brut)
        ? "Trop d'envois en peu de temps. Réessayez dans quelques minutes."
        : "L'email n'a pas pu être envoyé. Réessayez dans quelques instants.";
    // `invoice` : le brouillon porte désormais son numéro, l'écran l'affiche.
    return NextResponse.json({ error: message, invoice }, { status: 500 });
  }

  const { data: envoyee } = await supabase.from("invoices").update({ status: "sent" }).eq("id", id).eq("status", "draft").select().maybeSingle();
  // Un avoir émis annule la facture qu'il corrige : ses pages de paiement par
  // carte encore ouvertes ferment.
  if (envoyee && estAvoir && envoyee.linked_invoice_id) await fermerSessionsOuvertes(workspaceId, envoyee.linked_invoice_id);

  return NextResponse.json({ success: true, invoice: envoyee ?? invoice });
}
