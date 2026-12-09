import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { estEspaceDemo } from "@/lib/garde-demo";
import { appUrl } from "@/lib/public-url";
import { envoyerEncaissementPdp } from "@/lib/superpdp-encaissement";
import {
  carteProposee, cleReelle, enCentimes, jetonCarte, jourParisDepuisStripe,
  type CompteCarte,
} from "@/lib/paiement-carte-regles";

/**
 * Paiement par carte des factures, par Stripe Connect.
 *
 * ⚠️ RÈGLE D'ARGENT, NON NÉGOCIABLE. Tout paiement est créé SUR LE COMPTE
 * STRIPE DE L'UTILISATEUR (option `stripeAccount` de chaque appel), jamais sur
 * celui de Deviso : pas de `transfer_data`, pas de `on_behalf_of`, pas de
 * `application_fee_amount` (Selim a décidé le 09/12/2026 : aucune commission).
 * Un paiement créé sur le compte de Deviso puis reversé ferait de Deviso un
 * encaisseur pour compte de tiers. `check:carte` refuse ces trois paramètres
 * dans tout le code.
 *
 * Le compte Stripe de Deviso (`acct_1Tme0g…`) n'est ici que la « plateforme » :
 * il crée les comptes connectés et les sessions de paiement en leur nom.
 */

const admin = () => createAdminClient();

export type LigneCompte = CompteCarte & {
  user_id: string;
  payouts_enabled: boolean;
  details_submitted: boolean;
};

export async function compteDeLEspace(workspaceId: string): Promise<LigneCompte | null> {
  const { data, error } = await admin()
    .from("stripe_comptes_connectes")
    .select("user_id, stripe_account_id, livemode, charges_enabled, payouts_enabled, details_submitted, carte_active, carte_plafond")
    .eq("user_id", workspaceId)
    .maybeSingle();
  if (error) throw new Error(`Lecture du compte Stripe connecté : ${error.message}`);
  return (data as LigneCompte | null) ?? null;
}

/** Lien public « Payer par carte » d'une facture (domaine racine). */
export function lienCarte(invoiceId: string): string {
  return `${appUrl()}/regler/${jetonCarte(invoiceId)}`;
}

/**
 * Le lien à mettre dans un courriel au client, ou null si la carte n'est pas
 * proposée pour cette facture. Ne lève jamais : un courriel part même si la
 * lecture échoue, simplement sans bouton carte.
 */
export async function lienCarteSiProposee(
  workspaceId: string,
  facture: { id: string; status: string; invoice_type: string | null; total_ttc: number | string | null; carte_retiree?: boolean | null },
): Promise<string | null> {
  try {
    const compte = await compteDeLEspace(workspaceId);
    return carteProposee(facture, compte).ok ? lienCarte(facture.id) : null;
  } catch (e) {
    console.error("[paiement-carte] lien du courriel :", e);
    return null;
  }
}

// ── Activation ──────────────────────────────────────────────────────────────

/**
 * Crée (une fois) le compte Stripe de l'espace et renvoie le lien d'inscription
 * chez Stripe. Le compte est du type où Stripe facture SES frais à
 * l'utilisateur et porte les pertes : Deviso ne paie rien et ne répond de rien
 * (`controller.fees.payer = account`, `losses.payments = stripe`), l'utilisateur
 * a le tableau de bord Stripe complet.
 */
export async function lienInscription(workspaceId: string, email: string | null): Promise<string> {
  if (await estEspaceDemo(workspaceId)) throw new ErreurCarte("DEMO", "Le paiement par carte ne s'active pas sur un compte de démonstration.");
  let compte = await compteDeLEspace(workspaceId);
  if (compte && compte.livemode !== cleReelle()) {
    // Compte de l'autre monde (test/réel) : on n'y touche pas, on en crée un.
    await admin().from("stripe_comptes_connectes").delete().eq("user_id", workspaceId);
    compte = null;
  }
  if (!compte) {
    const cree = await stripe.accounts.create(
      {
        country: "FR",
        ...(email ? { email } : {}),
        controller: {
          fees: { payer: "account" },
          losses: { payments: "stripe" },
          requirement_collection: "stripe",
          stripe_dashboard: { type: "full" },
        },
        metadata: { deviso_espace: workspaceId },
      },
      { idempotencyKey: `deviso-compte-${workspaceId}-${cleReelle() ? "live" : "test"}` },
    );
    const { error } = await admin().from("stripe_comptes_connectes").insert({
      user_id: workspaceId,
      stripe_account_id: cree.id,
      livemode: cleReelle(),
      charges_enabled: Boolean(cree.charges_enabled),
      payouts_enabled: Boolean(cree.payouts_enabled),
      details_submitted: Boolean(cree.details_submitted),
    });
    // Course de deux clics : la clé d'idempotence a rendu le même compte, la
    // ligne existe déjà. Toute autre erreur remonte.
    if (error && error.code !== "23505") throw new Error(`Enregistrement du compte Stripe : ${error.message}`);
    compte = await compteDeLEspace(workspaceId);
  }
  const base = appUrl();
  const lien = await stripe.accountLinks.create({
    account: compte!.stripe_account_id,
    type: "account_onboarding",
    refresh_url: `${base}/api/stripe-connect/activer?reprise=1`,
    return_url: `${base}/api/stripe-connect/retour`,
  });
  return lien.url;
}

/** Relit l'état du compte chez Stripe et le recopie en base. */
export async function synchroniserCompte(stripeAccountId: string, compteStripe?: Stripe.Account): Promise<void> {
  const a = compteStripe ?? (await stripe.accounts.retrieve(stripeAccountId));
  await admin()
    .from("stripe_comptes_connectes")
    .update({
      charges_enabled: Boolean(a.charges_enabled),
      payouts_enabled: Boolean(a.payouts_enabled),
      details_submitted: Boolean(a.details_submitted),
      updated_at: new Date().toISOString(),
    })
    .eq("stripe_account_id", a.id);
}

export class ErreurCarte extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

// ── Session de paiement ─────────────────────────────────────────────────────

type FacturePayable = {
  id: string; user_id: string; invoice_number: string | null; status: string; invoice_type: string | null;
  total_ttc: number | string | null; carte_retiree: boolean | null; client_email: string | null;
  seller_company: string | null; seller_name: string | null;
};

export async function facturePourPaiement(invoiceId: string): Promise<FacturePayable | null> {
  const { data } = await admin()
    .from("invoices")
    .select("id, user_id, invoice_number, status, invoice_type, total_ttc, carte_retiree, client_email, seller_company, seller_name")
    .eq("id", invoiceId)
    .maybeSingle();
  return (data as FacturePayable | null) ?? null;
}

/**
 * Crée la page de paiement Stripe d'une facture, au montant TTC exact, sur le
 * compte de l'utilisateur. Créée au clic du client (jamais à l'avance) : le
 * montant et l'état sont donc ceux du moment.
 */
export async function creerSessionCarte(invoiceId: string): Promise<string> {
  const facture = await facturePourPaiement(invoiceId);
  if (!facture) throw new ErreurCarte("INTROUVABLE", "Facture introuvable.");
  if (await estEspaceDemo(facture.user_id)) throw new ErreurCarte("DEMO", "Paiement indisponible sur une démonstration.");
  const compte = await compteDeLEspace(facture.user_id);
  const proposee = carteProposee(facture, compte);
  if (!proposee.ok) {
    throw new ErreurCarte(
      proposee.raison === "pas_envoyee" && facture.status === "paid" ? "DEJA_PAYEE" : "INDISPONIBLE",
      facture.status === "paid" ? "Cette facture est déjà réglée." : "Le paiement par carte n'est pas proposé pour cette facture.",
    );
  }
  const jeton = jetonCarte(facture.id);
  const base = appUrl();
  const numero = facture.invoice_number ?? "";
  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "eur",
          unit_amount: enCentimes(facture.total_ttc),
          product_data: { name: `Facture ${numero}`.trim() },
        },
      }],
      ...(facture.client_email ? { customer_email: facture.client_email } : {}),
      client_reference_id: facture.id,
      metadata: { deviso_facture: facture.id, deviso_espace: facture.user_id },
      payment_intent_data: {
        description: `Facture ${numero}`.trim(),
        metadata: { deviso_facture: facture.id, deviso_espace: facture.user_id },
      },
      success_url: `${base}/regler/${jeton}?session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/regler/${jeton}`,
      locale: "fr",
    },
    { stripeAccount: compte!.stripe_account_id },
  );
  if (!session.url) throw new Error("Stripe n'a pas renvoyé d'adresse de paiement.");
  return session.url;
}

// ── Constat du paiement ─────────────────────────────────────────────────────

export type ResultatConstat =
  | { ok: true; deja: boolean; factureMarquee: boolean; doublePaiement: boolean }
  | { ok: false; raison: string };

/**
 * Constate un paiement réussi : enregistre le paiement, passe la facture à
 * « payée » à la date du paiement, déclare l'encaissement à la Plateforme
 * Agréée, prévient le titulaire.
 *
 * Appelée par le webhook ET par le retour du client sur la page de paiement :
 * idempotente (session unique en base, facture marquée seulement si elle est
 * encore « envoyée »). Tout est relu chez Stripe : on ne croit jamais un
 * paramètre d'URL ni un corps de requête sur le fait qu'un paiement a eu lieu.
 */
export async function constaterSession(sessionId: string, stripeAccountId: string): Promise<ResultatConstat> {
  const session = await stripe.checkout.sessions.retrieve(
    sessionId,
    { expand: ["payment_intent.latest_charge.balance_transaction"] },
    { stripeAccount: stripeAccountId },
  );
  if (session.status !== "complete" || session.payment_status !== "paid") {
    return { ok: false, raison: "non_payee" };
  }
  const invoiceId = session.metadata?.deviso_facture;
  if (!invoiceId) return { ok: false, raison: "sans_facture" };

  const db = admin();
  const facture = await facturePourPaiement(invoiceId);
  if (!facture) return { ok: false, raison: "facture_introuvable" };
  // Le compte qui a encaissé doit être celui de l'espace de la facture : une
  // session d'un autre compte ne marque jamais la facture d'un tiers.
  const compte = await compteDeLEspace(facture.user_id);
  if (!compte || compte.stripe_account_id !== stripeAccountId) return { ok: false, raison: "compte_etranger" };

  const pi = session.payment_intent as Stripe.PaymentIntent | null;
  const charge = (pi?.latest_charge ?? null) as Stripe.Charge | null;
  const bt = (charge?.balance_transaction ?? null) as Stripe.BalanceTransaction | null;
  const montant = (session.amount_total ?? 0) / 100;
  const payeSecondes = charge?.created ?? pi?.created ?? session.created;

  const { error: errIns } = await db.from("paiements_carte").insert({
    invoice_id: facture.id,
    user_id: facture.user_id,
    stripe_account_id: stripeAccountId,
    livemode: Boolean(session.livemode),
    checkout_session_id: session.id,
    payment_intent_id: pi?.id ?? null,
    charge_id: charge?.id ?? null,
    montant,
    devise: session.currency ?? "eur",
    frais: bt ? bt.fee / 100 : null,
    net: bt ? bt.net / 100 : null,
    paye_le: new Date(payeSecondes * 1000).toISOString(),
    disponible_le: bt?.available_on ? new Date(bt.available_on * 1000).toISOString() : null,
  });
  const deja = Boolean(errIns && errIns.code === "23505");
  if (errIns && !deja) throw new Error(`Enregistrement du paiement par carte : ${errIns.message}`);

  // Montant payé ≠ montant de la facture : on n'écrit pas « payée » à la place
  // de l'utilisateur. Le paiement est enregistré, il est prévenu.
  const montantJuste = enCentimes(montant) === enCentimes(facture.total_ttc);
  let factureMarquee = false;
  let doublePaiement = false;
  if (!montantJuste) {
    if (!deja) await notifier(facture, "Paiement par carte à vérifier", `Un paiement par carte de ${montant.toFixed(2)} € a été reçu pour la facture ${facture.invoice_number}, dont le montant diffère. Vérifiez-la avant de la marquer payée.`);
    return { ok: true, deja, factureMarquee, doublePaiement };
  }

  if (facture.status === "sent") {
    const paidAt = jourParisDepuisStripe(payeSecondes);
    const { data: maj, error } = await db
      .from("invoices")
      .update({ status: "paid", paid_at: paidAt, payment_mode: "carte" })
      .eq("id", facture.id)
      .eq("status", "sent")
      .select("id");
    if (error) throw new Error(`Facture payée par carte : ${error.message}`);
    factureMarquee = (maj ?? []).length > 0;
    if (factureMarquee) {
      // Même obligation que le bouton « Marquer comme payée » : l'encaissement
      // part à la Plateforme Agréée, daté du jour du paiement. Best-effort, le
      // rattrapage de lib/superpdp-sync.ts reprend un échec.
      const r = await envoyerEncaissementPdp(facture.user_id, facture.id, paidAt);
      if (!r.ok && r.raison !== "non_transmise") console.error(`[paiement-carte] encaissement PDP ${facture.id} : ${r.raison}`);
      await notifier(facture, "Facture payée par carte", `La facture ${facture.invoice_number} a été payée par carte (${montant.toFixed(2)} €).`);
    }
  } else if (!deja && facture.status === "paid") {
    // Déjà réglée par un autre moyen : le client a payé deux fois.
    doublePaiement = true;
    await notifier(facture, "Double paiement à rembourser", `La facture ${facture.invoice_number} était déjà marquée payée, et le client vient de la payer par carte (${montant.toFixed(2)} €). Remboursez le doublon depuis votre tableau de bord Stripe.`);
  }
  return { ok: true, deja, factureMarquee, doublePaiement };
}

async function notifier(facture: { id: string; user_id: string }, title: string, body: string): Promise<void> {
  await admin().from("notifications").insert({
    user_id: facture.user_id, type: "invoice_paid", title, body, link: `/invoices/${facture.id}`,
  });
}

// ── Suites : remboursement, litige, versement ───────────────────────────────

/**
 * Remboursement fait par l'utilisateur dans Stripe. Deviso NE défait PAS la
 * facture : une facture payée ne s'annule que par un avoir, et l'encaissement
 * déclaré à la Plateforme Agréée ne se reprend pas. On constate et on prévient.
 */
export async function constaterRemboursement(charge: Stripe.Charge): Promise<void> {
  const db = admin();
  const { data: p } = await db.from("paiements_carte")
    .update({ rembourse_montant: charge.amount_refunded / 100, rembourse_le: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("charge_id", charge.id)
    .select("invoice_id, user_id")
    .maybeSingle();
  if (!p) return;
  const f = await facturePourPaiement(p.invoice_id);
  if (f) await notifier(f, "Paiement par carte remboursé", `Le paiement par carte de la facture ${f.invoice_number} a été remboursé (${(charge.amount_refunded / 100).toFixed(2)} €). Pour annuler la facture, établissez un avoir.`);
}

export async function constaterLitige(dispute: Stripe.Dispute): Promise<void> {
  const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return;
  const { data: p } = await admin().from("paiements_carte")
    .update({ litige_le: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("charge_id", chargeId)
    .select("invoice_id, user_id")
    .maybeSingle();
  if (!p) return;
  const f = await facturePourPaiement(p.invoice_id);
  if (f) await notifier(f, "Paiement par carte contesté", `Le client conteste le paiement par carte de la facture ${f.invoice_number}. Répondez à la contestation depuis votre tableau de bord Stripe.`);
}

/**
 * Versement de Stripe vers la banque de l'utilisateur : chaque paiement qu'il
 * contient reçoit sa date de versement (troisième écriture comptable, compte
 * d'attente → banque).
 */
export async function constaterVersement(payout: Stripe.Payout, stripeAccountId: string): Promise<number> {
  if (payout.status !== "paid") return 0;
  const charges: string[] = [];
  for await (const bt of stripe.balanceTransactions.list(
    { payout: payout.id, limit: 100, expand: ["data.source"] },
    { stripeAccount: stripeAccountId },
  )) {
    const src = bt.source as { id?: string; object?: string } | string | null;
    const id = typeof src === "string" ? src : src?.id;
    if (id && id.startsWith("ch_")) charges.push(id);
    else if (id && id.startsWith("py_")) charges.push(id);
  }
  if (charges.length === 0) return 0;
  const { data } = await admin().from("paiements_carte")
    .update({ payout_id: payout.id, verse_le: new Date((payout.arrival_date ?? payout.created) * 1000).toISOString(), updated_at: new Date().toISOString() })
    .eq("stripe_account_id", stripeAccountId)
    .in("charge_id", charges)
    .select("id");
  return (data ?? []).length;
}
