import type { createAdminClient } from "@/lib/supabase/admin";
import { lienCarteSiProposee } from "@/lib/paiement-carte";
import { publicBaseUrl, proposalShareUrl } from "@/lib/public-url";
import { piedDePageMarque } from "@/lib/emails/branding";
import { euros } from "@/lib/format";
import { expediteur } from "./expediteur";

/**
 * Relances automatiques aux clients (devis et factures) : CE QUI PARTIRAIT.
 *
 * Extrait du cron `send-reminders` le 20/11/2026, sans changer la règle : la
 * veille quotidienne (lib/veille/) rejoue cette même sélection sur un compte de
 * démonstration jetable, en mode « ce qui partirait », sans rien envoyer. Le
 * cron, lui, envoie chaque message rendu ici puis avance le compteur.
 *
 * Par défaut les comptes de démonstration sont EXCLUS (filtre `is_demo` dans la
 * requête). `inclureDemo` n'existe que pour la veille, qui ne fait que lire.
 */
type Admin = ReturnType<typeof createAdminClient>;

const SOLO_INTERVALS = [3, 7]; // jours fixes pour Solo
const DAY_MS = 24 * 60 * 60 * 1000;

type OwnerProfile = {
  id: string;
  plan: string;
  full_name: string | null;
  company_name: string | null;
  /** Adresse de réponse des relances automatiques. */
  email: string | null;
  subdomain: string | null;
  reminder_intervals: number[] | null;
  reminder_message: string | null;
};

function getIntervals(profile: OwnerProfile): number[] {
  if (profile.plan !== "free" && profile.reminder_intervals && profile.reminder_intervals.length > 0) {
    return [...profile.reminder_intervals].sort((a, b) => a - b);
  }
  return SOLO_INTERVALS;
}

/** Renvoie true si une relance est due aujourd'hui pour ce document */
function isDue(createdAt: string, reminderCount: number, intervals: number[], maintenant: number): boolean {
  if (reminderCount >= intervals.length) return false;
  const targetDay = intervals[reminderCount];
  const targetDate = new Date(createdAt).getTime() + targetDay * DAY_MS;
  return maintenant >= targetDate;
}

/** Une relance prête à partir : le message, et de quoi avancer le compteur. */
export type RelanceDue = {
  table: "invoices" | "proposals";
  id: string;
  /** Numéro de facture, ou identifiant du devis (pour les journaux). */
  repere: string;
  userId: string;
  reminderCount: number;
  reminderNum: number;
  message: { from: string; replyTo?: string; to: string; subject: string; html: string };
};

export async function relancesDues(
  supabase: Admin,
  options: { seulement?: string; inclureDemo?: boolean; maintenant?: Date } = {},
): Promise<RelanceDue[]> {
  const instant = options.maintenant ?? new Date();
  const now = instant.toISOString();
  const t = instant.getTime();

  // ── 1. Récupérer tous les profils Solo/Pro avec leurs config de relance ──
  let requeteProfils = supabase
    .from("profiles")
    .select("id, plan, full_name, company_name, email, subdomain, reminder_intervals, reminder_message")
    .in("plan", ["solo", "pro"]);
  if (!options.inclureDemo) requeteProfils = requeteProfils.neq("is_demo", true);
  if (options.seulement) requeteProfils = requeteProfils.eq("id", options.seulement);
  const { data: ownerProfiles } = await requeteProfils;

  if (!ownerProfiles || ownerProfiles.length === 0) return [];

  const profileMap = Object.fromEntries(ownerProfiles.map((p) => [p.id, p])) as Record<string, OwnerProfile>;
  const eligibleIds = ownerProfiles.map((p) => p.id);
  const dues: RelanceDue[] = [];

  // ── 2. Factures ──────────────────────────────────────────────────────────
  const { data: invoices } = await supabase
    .from("invoices")
    .select("id, invoice_number, client_name, client_email, client_company, total_ttc, due_date, payment_link_url, reminder_count, seller_name, seller_company, user_id, issue_date, status, invoice_type, carte_retiree")
    .eq("status", "sent")
    // Jamais un avoir. C'est un montant qu'on rend : relancer son client pour
    // qu'il paie l'argent qu'on lui doit est le message le plus gênant que ce
    // produit puisse envoyer, et il partirait tout seul, la nuit, sans que
    // personne l'ait demandé. Un avoir porte une échéance au jour de son
    // émission, il serait donc « en retard » dès le lendemain.
    .neq("invoice_type", "avoir")
    .lt("due_date", now)
    .lt("reminder_count", 10)
    .in("user_id", eligibleIds);

  for (const invoice of invoices ?? []) {
    if (!invoice.client_email) continue;
    const profile = profileMap[invoice.user_id];
    if (!profile) continue;

    const intervals = getIntervals(profile);
    // Pour les factures, on utilise issue_date comme point de départ
    if (!isDue(invoice.issue_date || invoice.due_date, invoice.reminder_count, intervals, t)) continue;

    const clientName = invoice.client_company || invoice.client_name || "Client";
    const senderName = profile.company_name || profile.full_name || "Votre prestataire";
    const amount = euros(invoice.total_ttc);
    const daysOverdue = Math.floor((t - new Date(invoice.due_date).getTime()) / DAY_MS);
    const reminderNum = (invoice.reminder_count || 0) + 1;
    const urgency = reminderNum >= 3 ? "Dernier rappel" : reminderNum === 2 ? "2e rappel" : "Rappel de paiement";

    const html = buildInvoiceReminderEmail({
      clientName, senderName, invoiceNumber: invoice.invoice_number,
      // Le lien carte (constaté par Deviso) passe en premier ; le lien externe
      // reste proposé en second, il ne disparaît pas.
      amount, daysOverdue, ...(await liensRelance(invoice.user_id, invoice)),
      reminderNum, urgency,
      customMessage: profile.plan !== "free" ? profile.reminder_message : null,
      plan: profile.plan,
    });

    dues.push({
      table: "invoices",
      id: invoice.id,
      repere: invoice.invoice_number,
      userId: invoice.user_id,
      reminderCount: invoice.reminder_count ?? 0,
      reminderNum,
      message: {
        // Le client a reçu le devis ou la facture au nom de son prestataire.
        // Recevoir la relance de « Deviso », une société qu'il ne connaît pas,
        // ressemble à une tentative d'hameçonnage et abîme la crédibilité de
        // l'émetteur. Le nom commercial doit être le même partout.
        from: expediteur(senderName),
        // Reply-To vers l'émetteur : sans lui, la réponse du client se perd.
        ...(profile?.email ? { replyTo: profile.email } : {}),
        to: invoice.client_email,
        subject: `${urgency} · Facture ${invoice.invoice_number} · ${amount}`,
        html,
      },
    });
  }

  // ── 3. Devis ─────────────────────────────────────────────────────────────
  const { data: proposals } = await supabase
    .from("proposals")
    .select("id, proposal_number, title, client_name, client_email, client_company, total_ttc, valid_until, share_token, reminder_count, user_id, created_at")
    .in("status", ["sent", "viewed"])
    .lt("reminder_count", 10)
    .in("user_id", eligibleIds);

  for (const proposal of proposals ?? []) {
    if (!proposal.client_email) continue;
    const profile = profileMap[proposal.user_id];
    if (!profile) continue;

    const intervals = getIntervals(profile);
    if (!isDue(proposal.created_at, proposal.reminder_count, intervals, t)) continue;

    const clientName = proposal.client_company || proposal.client_name || "Client";
    const senderName = profile.company_name || profile.full_name || "Votre prestataire";
    const amount = euros(proposal.total_ttc);
    const reminderNum = (proposal.reminder_count || 0) + 1;
    const signUrl = proposalShareUrl(publicBaseUrl(profile), proposal.share_token);
    const urgency = reminderNum >= 3 ? "Dernier rappel" : reminderNum === 2 ? "2e rappel" : "Votre devis vous attend";
    const borderColor = reminderNum >= 3 ? "#dc2626" : reminderNum === 2 ? "#d97706" : "#4f46e5";

    const html = buildProposalReminderEmail({
      clientName, senderName, proposalTitle: proposal.title,
      amount, validUntil: proposal.valid_until, signUrl,
      reminderNum, urgency, borderColor,
      customMessage: profile.plan !== "free" ? profile.reminder_message : null,
      plan: profile.plan,
    });

    dues.push({
      table: "proposals",
      id: proposal.id,
      repere: proposal.id,
      userId: proposal.user_id,
      reminderCount: proposal.reminder_count ?? 0,
      reminderNum,
      message: {
        // Même expéditeur et même Reply-To que pour les factures.
        from: expediteur(senderName),
        ...(profile?.email ? { replyTo: profile.email } : {}),
        to: proposal.client_email,
        subject: `${urgency} · ${proposal.title} · ${amount}`,
        html,
      },
    });
  }

  return dues;
}

// ── Email builders ────────────────────────────────────────────────────────────

function buildProposalReminderEmail({ clientName, senderName, proposalTitle, amount, validUntil, signUrl, reminderNum, urgency, borderColor, customMessage, plan }: {
  clientName: string; senderName: string; proposalTitle: string; amount: string;
  validUntil: string | null; signUrl: string; reminderNum: number; urgency: string;
  borderColor: string; customMessage: string | null; plan: string | null;
}) {
  const customBlock = customMessage
    ? `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:16px;margin-bottom:20px;">
        <p style="margin:0;font-size:14px;color:#166534;line-height:1.6;">${customMessage.replace(/\n/g, "<br>")}</p>
       </div>`
    : "";

  return `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border:2px solid ${borderColor};overflow:hidden;">
        <tr><td style="background:${borderColor};padding:24px 36px;">
          <span style="color:#ffffff;font-size:16px;font-weight:700;">${urgency}</span>
        </td></tr>
        <tr><td style="padding:36px;">
          <p style="margin:0 0 6px;font-size:20px;font-weight:700;color:#0f172a;">Bonjour ${clientName},</p>
          <p style="margin:0 0 24px;font-size:15px;color:#64748b;line-height:1.6;">
            <strong style="color:#0f172a;">${senderName}</strong> vous rappelle qu'un devis est en attente de votre validation.
          </p>
          ${customBlock}
          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:12px;padding:20px;margin-bottom:28px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td style="font-size:13px;color:#64748b;">Objet</td><td align="right" style="font-size:13px;font-weight:600;color:#0f172a;">${proposalTitle}</td></tr>
              <tr><td style="font-size:13px;color:#64748b;padding-top:8px;">Montant</td><td align="right" style="font-size:18px;font-weight:800;color:#1d4ed8;padding-top:8px;">${amount}</td></tr>
              ${validUntil ? `<tr><td style="font-size:13px;color:#64748b;padding-top:8px;">Valable jusqu'au</td><td align="right" style="font-size:13px;font-weight:600;color:#dc2626;padding-top:8px;">${new Date(validUntil).toLocaleDateString("fr-FR")}</td></tr>` : ""}
            </table>
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
            <tr><td align="center">
              <a href="${signUrl}" style="display:inline-block;background:#4f46e5;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:14px 36px;border-radius:12px;">
                Consulter et signer le devis &rarr;
              </a>
            </td></tr>
          </table>
        </td></tr>
        <tr><td style="background:#f8fafc;padding:16px 36px;border-top:1px solid #e2e8f0;">
          ${piedDePageMarque(plan, "Relance automatique via")}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

async function liensRelance(
  workspaceId: string,
  invoice: Parameters<typeof lienCarteSiProposee>[1] & { payment_link_url: string | null },
): Promise<{ paymentLinkUrl: string | null; lienSecond: string | null }> {
  const carte = await lienCarteSiProposee(workspaceId, invoice);
  return {
    paymentLinkUrl: carte ?? invoice.payment_link_url,
    lienSecond: carte && invoice.payment_link_url ? invoice.payment_link_url : null,
  };
}

function buildInvoiceReminderEmail({ clientName, senderName, invoiceNumber, amount, daysOverdue, paymentLinkUrl, lienSecond = null, reminderNum, urgency, customMessage, plan }: {
  clientName: string; senderName: string; invoiceNumber: string; amount: string;
  daysOverdue: number; paymentLinkUrl: string | null; lienSecond?: string | null; reminderNum: number; urgency: string;
  customMessage: string | null; plan: string | null;
}) {
  const borderColor = reminderNum >= 3 ? "#dc2626" : reminderNum === 2 ? "#d97706" : "#4f46e5";
  const btnColor = reminderNum >= 3 ? "#dc2626" : "#4f46e5";

  const customBlock = customMessage
    ? `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:16px;margin-bottom:20px;">
        <p style="margin:0;font-size:14px;color:#166534;line-height:1.6;">${customMessage.replace(/\n/g, "<br>")}</p>
       </div>`
    : "";

  return `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border:2px solid ${borderColor};overflow:hidden;">
        <tr><td style="background:${borderColor};padding:24px 36px;">
          <span style="color:#ffffff;font-size:16px;font-weight:700;">${urgency}</span>
        </td></tr>
        <tr><td style="padding:36px;">
          <p style="margin:0 0 6px;font-size:20px;font-weight:700;color:#0f172a;">Bonjour ${clientName},</p>
          <p style="margin:0 0 24px;font-size:15px;color:#64748b;line-height:1.6;">
            Nous vous contactons au nom de <strong style="color:#0f172a;">${senderName}</strong> concernant la facture suivante, dont le paiement n'a pas encore été reçu.
          </p>
          ${customBlock}
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:20px;margin-bottom:28px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td style="font-size:13px;color:#64748b;">Facture</td><td align="right" style="font-size:13px;font-weight:700;color:#0f172a;">${invoiceNumber}</td></tr>
              <tr><td style="font-size:13px;color:#64748b;padding-top:8px;">Montant dû</td><td align="right" style="font-size:18px;font-weight:800;color:#dc2626;padding-top:8px;">${amount}</td></tr>
              <tr><td style="font-size:13px;color:#64748b;padding-top:8px;">En retard de</td><td align="right" style="font-size:13px;font-weight:700;color:#dc2626;padding-top:8px;">${daysOverdue} jour${daysOverdue > 1 ? "s" : ""}</td></tr>
            </table>
          </div>
          ${paymentLinkUrl ? `
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
            <tr><td align="center">
              <a href="${paymentLinkUrl}" style="display:inline-block;background:${btnColor};color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:14px 36px;border-radius:12px;">
                Payer maintenant &rarr;
              </a>
            </td></tr>
          </table>` : ""}${lienSecond ? `
          <p style="margin:-8px 0 20px;font-size:13px;color:#64748b;text-align:center;">
            Autre moyen de paiement : <a href="${lienSecond}" style="color:${btnColor};font-weight:600;">payer en ligne</a>
          </p>` : ""}
          <p style="margin:0;font-size:13px;color:#94a3b8;text-align:center;">
            En cas de paiement déjà effectué, veuillez ignorer ce message. Merci.
          </p>
        </td></tr>
        <tr><td style="background:#f8fafc;padding:16px 36px;border-top:1px solid #e2e8f0;">
          <p style="margin:0;font-size:11px;color:#94a3b8;text-align:center;">
            ${piedDePageMarque(plan, "Relance automatique envoyée via")}
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
