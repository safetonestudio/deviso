import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getWorkspaceUserId, getWorkspaceProfile } from "@/lib/workspace";
import { exigerActe } from "@/lib/droits";
import { envoyerCourriel } from "@/lib/resend";
import { expediteur } from "@/lib/expediteur";
import { piedDePageMarque } from "@/lib/emails/branding";
import { echapperHtml, echapperUrl } from "@/lib/emails/html";
import { publicBaseUrl, proposalShareUrl } from "@/lib/public-url";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const corpsRequete = await lireCorps(req);
  if (!corpsRequete) return corpsInvalide();
  const { to } = corpsRequete;

  // Le destinataire reste au choix de l'utilisateur, envoyer le devis au
  // comptable plutôt qu'au contact commercial est un usage légitime, mais on
  // exige une adresse qui ressemble à une adresse.
  if (typeof to !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim())) {
    return NextResponse.json({ error: "Adresse email invalide" }, { status: 400 });
  }

  const workspaceId = await getWorkspaceUserId(user.id);
  const refusActe = await exigerActe(user.id, workspaceId, "envoyer_devis");
  if (refusActe) return refusActe;

  const profileData = await getWorkspaceProfile<{
    company_name: string | null;
    email: string | null;
    plan: string | null;
    subdomain: string | null;
  }>(workspaceId, "company_name, email, plan, subdomain");

  const { data: proposal } = await supabase
    .from("proposals")
    .select("id, status, title, share_token, client_name, client_email, client_company")
    .eq("id", id)
    .eq("user_id", workspaceId)
    .single();

  if (!proposal) return NextResponse.json({ error: "Devis introuvable" }, { status: 404 });

  // Le lien et le titre viennent du devis, plus du corps de la requête.
  //
  // Ils en venaient, et c'était un relais de courriel ouvert : `shareUrl`
  // était inséré tel quel dans le bouton « Consulter et signer le devis ».
  // N'importe quel compte, y compris un compte de démonstration obtenu en dix
  // secondes, pouvait donc faire partir, depuis `noreply@getdeviso.fr` et
  // avec la signature SPF/DKIM du domaine, un message vers l'adresse de son
  // choix dont le bouton pointait vers son propre site. Le devis n'était qu'un
  // prétexte : rien de son contenu n'était utilisé.
  //
  // Reconstruire le lien côté serveur ferme le vecteur sans rien retirer à
  // l'usage réel, et garantit au passage la même adresse qu'à la relance
  // (`proposals/[id]/remind`), deux liens différents pour un même devis
  // sèment le doute juste avant la signature.
  const shareUrl = proposalShareUrl(publicBaseUrl(profileData), proposal.share_token);
  const proposalTitle = proposal.title;

  // Le nom commercial de l'émetteur s'affiche dans le champ « De », l'adresse
  // technique reste la nôtre. C'est ce que voit le client, et ça suffit.
  const displayName = profileData?.company_name || "Votre prestataire";
  const fromAddress = expediteur(displayName.replace(/[<>\r\n"]/g, " ").trim() || "Deviso");
  const senderName = displayName;

  const html = `
<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;">
        <tr><td style="background:#4f46e5;padding:28px 36px;">
          <span style="color:#ffffff;font-size:18px;font-weight:700;">${echapperHtml(displayName)}</span>
        </td></tr>
        <tr><td style="padding:36px;">
          <p style="margin:0 0 8px;font-size:22px;font-weight:700;color:#0f172a;">Vous avez reçu un devis</p>
          <p style="margin:0 0 24px;font-size:15px;color:#64748b;line-height:1.6;">
            <strong style="color:#0f172a;">${echapperHtml(senderName || "Votre prestataire")}</strong> vous a envoyé un devis pour :<br>
            <em style="color:#4f46e5;">${echapperHtml(proposalTitle || "une prestation")}</em>
          </p>
          <div style="background:#f8fafc;border-radius:12px;padding:20px;margin-bottom:28px;">
            <p style="margin:0 0 12px;font-size:12px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:0.8px;">Comment ça marche ?</p>
            <p style="margin:0 0 8px;font-size:14px;color:#475569;"><span style="display:inline-block;width:22px;height:22px;background:#4f46e5;border-radius:50%;text-align:center;line-height:22px;color:#fff;font-size:11px;font-weight:700;margin-right:8px;">1</span>Cliquez sur le bouton ci-dessous pour consulter le devis</p>
            <p style="margin:0 0 8px;font-size:14px;color:#475569;"><span style="display:inline-block;width:22px;height:22px;background:#4f46e5;border-radius:50%;text-align:center;line-height:22px;color:#fff;font-size:11px;font-weight:700;margin-right:8px;">2</span>Lisez le détail des prestations et les conditions</p>
            <p style="margin:0;font-size:14px;color:#475569;"><span style="display:inline-block;width:22px;height:22px;background:#4f46e5;border-radius:50%;text-align:center;line-height:22px;color:#fff;font-size:11px;font-weight:700;margin-right:8px;">3</span>Cliquez sur <strong>Accepter et signer</strong> ou <strong>Refuser</strong></p>
          </div>
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr><td align="center">
              <a href="${echapperUrl(shareUrl)}" style="display:inline-block;background:#4f46e5;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:14px 36px;border-radius:12px;">
                Consulter et signer le devis &rarr;
              </a>
            </td></tr>
          </table>
          ${piedDePageMarque(profileData?.plan, "Ce devis a été créé via")}
        </td></tr>
        <tr><td style="background:#f8fafc;padding:16px 36px;border-top:1px solid #e2e8f0;">
          <p style="margin:0;font-size:11px;color:#94a3b8;text-align:center;">Si vous n'attendiez pas ce devis, ignorez cet email.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const { error } = await envoyerCourriel(user.id, {
    from: fromAddress,
    // Sans Reply-To, une réponse du client part vers noreply@getdeviso.fr et se
    // perd. C'est la boîte du freelance qui doit recevoir « ok pour le devis ».
    ...(profileData?.email ? { replyTo: profileData.email } : {}),
    to,
    subject: `Devis de ${displayName}, ${proposalTitle || "nouvelle proposition"}`,
    html,
  });

  if (error) {
    console.error("[proposals/send-email]", error.message);
    const brut = error.message ?? "";
    const message = /`to` field|email address/i.test(brut)
      ? "L'adresse email du destinataire est invalide."
      : /rate|limit/i.test(brut)
        ? "Trop d'envois en peu de temps. Réessayez dans quelques minutes."
        : "L'email n'a pas pu être envoyé. Réessayez dans quelques instants.";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  if (proposal.status === "draft") {
    await supabase.from("proposals").update({ status: "sent" }).eq("id", id);
  }

  // Upsert contact, ne pas écraser le téléphone s'il existe déjà
  if (proposal.client_email) {
    const admin = createAdminClient();
    await admin.from("contacts").upsert({
      user_id: workspaceId,
      email: proposal.client_email.toLowerCase().trim(),
      name: proposal.client_name || null,
      company: proposal.client_company || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id,email" });
  }

  return NextResponse.json({ success: true });
}
