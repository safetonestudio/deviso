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

const COLONNES_COMPTE = "user_id, stripe_account_id, livemode, charges_enabled, payouts_enabled, details_submitted, carte_active, carte_plafond";

/** Le compte connecté de l'espace dans le monde de la clé en service (test ou réel). */
export async function compteDeLEspace(workspaceId: string): Promise<LigneCompte | null> {
  const { data, error } = await admin()
    .from("stripe_comptes_connectes")
    .select(COLONNES_COMPTE)
    .eq("user_id", workspaceId)
    .eq("livemode", cleReelle())
    .maybeSingle();
  if (error) throw new Error(`Lecture du compte Stripe connecté : ${error.message}`);
  return (data as LigneCompte | null) ?? null;
}

/** Le compte connecté qui porte cet identifiant Stripe, quel que soit le monde. */
async function compteParIdentifiant(stripeAccountId: string): Promise<LigneCompte | null> {
  const { data, error } = await admin()
    .from("stripe_comptes_connectes")
    .select(COLONNES_COMPTE)
    .eq("stripe_account_id", stripeAccountId)
    .maybeSingle();
  if (error) throw new Error(`Lecture du compte Stripe connecté : ${error.message}`);
  return (data as LigneCompte | null) ?? null;
}

/** Vrai si un avoir émis (non brouillon) corrige cette facture. */
export async function avoirEmisSur(invoiceId: string): Promise<boolean> {
  const { data, error } = await admin()
    .from("invoices")
    .select("id")
    .eq("linked_invoice_id", invoiceId)
    .eq("invoice_type", "avoir")
    .neq("status", "draft")
    .limit(1);
  if (error) throw new Error(`Lecture des avoirs : ${error.message}`);
  return (data ?? []).length > 0;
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
    if (!compte) return null;
    const avoir_emis = await avoirEmisSur(facture.id);
    return carteProposee({ ...facture, avoir_emis }, compte).ok ? lienCarte(facture.id) : null;
  } catch (e) {
    console.error("[paiement-carte] lien du courriel :", e);
    return null;
  }
}

// ── Activation ──────────────────────────────────────────────────────────────

/**
 * Crée le compte connecté chez Stripe par l'API Accounts v2 : depuis fin 2026,
 * Stripe refuse la création v1 pour une nouvelle plateforme (constaté en test
 * le 09/12). Le SDK installé ne connaît pas encore la v2, d'où l'appel direct.
 * Seule la CRÉATION passe par la v2 : le lien d'inscription, la lecture de
 * l'état et les paiements restent en v1, qui accepte ces comptes (vérifié :
 * la lecture v1 rend controller.fees.payer = account, losses.payments = stripe).
 *
 * Rien sur l'identité (ni pays de facturation détaillé, ni adresse) : une
 * plateforme française ne peut la poser que par jeton de compte ; l'utilisateur
 * la remplit chez Stripe pendant l'inscription.
 */
async function creerCompteV2(workspaceId: string): Promise<string> {
  const r = await fetch("https://api.stripe.com/v2/core/accounts", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      "content-type": "application/json",
      "stripe-version": "2026-11-18.endive",
      "idempotency-key": `deviso-compte-${workspaceId}-${cleReelle() ? "live" : "test"}`,
    },
    body: JSON.stringify({
      dashboard: "full",
      identity: { country: "fr" },
      // Stripe facture SES frais à l'utilisateur et porte les pertes : Deviso
      // ne paie rien et ne répond de rien.
      defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      metadata: { deviso_espace: workspaceId },
    }),
  });
  const corps = (await r.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
  if (!r.ok || !corps?.id) {
    const message = corps?.error?.message ?? `HTTP ${r.status}`;
    throw Object.assign(new Error(`Création du compte Stripe : ${message}`), { type: "StripeInvalidRequestError" });
  }
  return corps.id;
}

/**
 * Crée (une fois) le compte Stripe de l'espace et renvoie le lien d'inscription
 * chez Stripe. Stripe facture SES frais à l'utilisateur et porte les pertes ;
 * l'utilisateur a le tableau de bord Stripe complet.
 */
export async function lienInscription(workspaceId: string, _email: string | null): Promise<string> {
  // Démonstration : refusée avec la clé RÉELLE (aucun objet chez Stripe en
  // production). Avec la clé de test, les objets créés sont des objets de test,
  // c'est ainsi que la traversée titulaire / membre se rejoue (carte-traversee).
  if (cleReelle() && (await estEspaceDemo(workspaceId))) throw new ErreurCarte("DEMO", "Le paiement par carte ne s'active pas sur un compte de démonstration.");
  // Un compte par monde (test / réel) : celui de l'autre monde n'est jamais
  // touché, ses paiements restent rattachés.
  let compte = await compteDeLEspace(workspaceId);
  if (!compte) {
    const cree = await stripe.accounts.retrieve(await creerCompteV2(workspaceId));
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
  seller_company: string | null; seller_name: string | null; avoir_emis: boolean;
};

export async function facturePourPaiement(invoiceId: string): Promise<FacturePayable | null> {
  const { data } = await admin()
    .from("invoices")
    .select("id, user_id, invoice_number, status, invoice_type, total_ttc, carte_retiree, client_email, seller_company, seller_name")
    .eq("id", invoiceId)
    .maybeSingle();
  if (!data) return null;
  return { ...(data as Omit<FacturePayable, "avoir_emis">), avoir_emis: await avoirEmisSur(invoiceId) };
}

/**
 * Crée la page de paiement Stripe d'une facture, au montant TTC exact, sur le
 * compte de l'utilisateur. Créée au clic du client (jamais à l'avance) : le
 * montant et l'état sont donc ceux du moment.
 */
export async function creerSessionCarte(invoiceId: string): Promise<string> {
  const facture = await facturePourPaiement(invoiceId);
  if (!facture) throw new ErreurCarte("INTROUVABLE", "Facture introuvable.");
  if (cleReelle() && (await estEspaceDemo(facture.user_id))) throw new ErreurCarte("DEMO", "Paiement indisponible sur une démonstration.");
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
      // 31 minutes (Stripe exige au moins 30) : une page de paiement laissée
      // ouverte ne reste pas payable une journée après un retrait de la carte.
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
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
 *
 * `factureAttendue` : la page publique ne constate que la session de SA
 * facture (un identifiant de session quelconque passé dans l'URL n'agit pas).
 */
export async function constaterSession(sessionId: string, stripeAccountId: string, factureAttendue?: string): Promise<ResultatConstat> {
  const session = await stripe.checkout.sessions.retrieve(
    sessionId,
    { expand: ["payment_intent.latest_charge.balance_transaction"] },
    { stripeAccount: stripeAccountId },
  );
  if (session.status !== "complete" || session.payment_status !== "paid") {
    return { ok: false, raison: "non_payee" };
  }
  const invoiceId = session.metadata?.deviso_facture;
  if (factureAttendue && invoiceId !== factureAttendue) return { ok: false, raison: "autre_facture" };
  // Un paiement reçu qu'on ne sait pas rattacher ne disparaît pas en silence :
  // il est journalisé (Sentry), l'argent est de toute façon chez l'utilisateur.
  const nonRattache = (raison: string): ResultatConstat => {
    console.error(`[paiement-carte] PAIEMENT NON RATTACHÉ (${raison}) : session ${session.id}, compte ${stripeAccountId}, facture ${invoiceId ?? "?"}`);
    return { ok: false, raison };
  };
  if (!invoiceId) return nonRattache("sans_facture");

  const db = admin();
  const facture = await facturePourPaiement(invoiceId);
  if (!facture) return nonRattache("facture_introuvable");
  // Le compte qui a encaissé doit appartenir à l'espace de la facture (quel
  // que soit le monde, test ou réel) : une session d'un autre compte ne marque
  // jamais la facture d'un tiers.
  const compte = await compteParIdentifiant(stripeAccountId);
  if (!compte || compte.user_id !== facture.user_id) return nonRattache("compte_etranger");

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
  const res = { ok: true as const, deja, factureMarquee: false, doublePaiement: false };
  if (deja) return res;

  // Montant payé ≠ montant de la facture : on n'écrit pas « payée » à la place
  // de l'utilisateur. Le paiement est enregistré, il est prévenu.
  if (enCentimes(montant) !== enCentimes(facture.total_ttc)) {
    await notifier(facture, "Paiement par carte à vérifier", `Un paiement par carte de ${montant.toFixed(2)} € a été reçu pour la facture ${facture.invoice_number}, dont le montant diffère. Vérifiez-la avant de la marquer payée.`);
    return res;
  }
  // Payée alors qu'un avoir l'annule (session ouverte avant l'avoir) : on ne
  // déclare pas l'encaissement d'une facture annulée.
  if (facture.avoir_emis) {
    await notifier(facture, "Paiement par carte à rembourser", `Le client a payé par carte (${montant.toFixed(2)} €) la facture ${facture.invoice_number}, déjà corrigée par un avoir. Remboursez-le depuis votre tableau de bord Stripe.`);
    return res;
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
    res.factureMarquee = (maj ?? []).length > 0;
    if (res.factureMarquee) {
      // Même obligation que le bouton « Marquer comme payée » : l'encaissement
      // part à la Plateforme Agréée, daté du jour du paiement. Best-effort, le
      // rattrapage de lib/superpdp-sync.ts reprend un échec.
      const r = await envoyerEncaissementPdp(facture.user_id, facture.id, paidAt);
      if (!r.ok && r.raison !== "non_transmise") console.error(`[paiement-carte] encaissement PDP ${facture.id} : ${r.raison}`);
      await notifier(facture, "Facture payée par carte", `La facture ${facture.invoice_number} a été payée par carte (${montant.toFixed(2)} €).`);
      return res;
    }
  }
  // Déjà payée (par un autre moyen, ou par une autre session au même instant :
  // deux onglets) : le client a payé deux fois.
  res.doublePaiement = true;
  await notifier(facture, "Double paiement à rembourser", `La facture ${facture.invoice_number} était déjà réglée, et le client vient de la payer par carte (${montant.toFixed(2)} €). Remboursez le doublon depuis votre tableau de bord Stripe.`);
  return res;
}

async function notifier(facture: { id: string; user_id: string }, title: string, body: string): Promise<void> {
  await admin().from("notifications").insert({
    user_id: facture.user_id, type: "invoice_paid", title, body, link: `/invoices/${facture.id}`,
  });
}

// ── Suites : remboursement, litige, versement ───────────────────────────────

/**
 * Un événement sur une charge que Deviso n'a pas encore enregistrée : si elle
 * vient d'une facture Deviso (le constat n'est pas encore passé), on lève pour
 * que Stripe renvoie l'événement plus tard ; sinon (vente faite hors Deviso sur
 * le même compte) on l'ignore.
 */
async function chargeDeviso(charge: Stripe.Charge | string, stripeAccountId: string): Promise<boolean> {
  const c = typeof charge === "string"
    ? await stripe.charges.retrieve(charge, { expand: ["payment_intent"] }, { stripeAccount: stripeAccountId })
    : charge;
  const pi = c.payment_intent;
  const piObj = typeof pi === "string"
    ? await stripe.paymentIntents.retrieve(pi, {}, { stripeAccount: stripeAccountId })
    : pi;
  return Boolean(piObj?.metadata?.deviso_facture);
}

/**
 * Frais Stripe d'un paiement, dès que Stripe les a calculés (`charge.updated`
 * porte alors la transaction de solde). Au constat, ils ne sont souvent pas
 * encore connus ; sans eux, l'export n'écrirait pas la charge de frais.
 */
export async function constaterFrais(charge: Stripe.Charge, stripeAccountId: string): Promise<void> {
  const ref = charge.balance_transaction;
  if (!ref) return;
  const bt = typeof ref === "string"
    ? await stripe.balanceTransactions.retrieve(ref, {}, { stripeAccount: stripeAccountId })
    : ref;
  await admin().from("paiements_carte")
    .update({ frais: bt.fee / 100, net: bt.net / 100, disponible_le: new Date(bt.available_on * 1000).toISOString(), updated_at: new Date().toISOString() })
    .eq("stripe_account_id", stripeAccountId)
    .eq("charge_id", charge.id)
    .is("frais", null);
}

/**
 * Remboursement fait par l'utilisateur dans Stripe. Deviso NE défait PAS la
 * facture : une facture payée ne s'annule que par un avoir, et l'encaissement
 * déclaré à la Plateforme Agréée ne se reprend pas. On constate et on prévient.
 */
export async function constaterRemboursement(charge: Stripe.Charge, stripeAccountId: string): Promise<void> {
  const db = admin();
  const { data: p } = await db.from("paiements_carte")
    .update({ rembourse_montant: charge.amount_refunded / 100, rembourse_le: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("charge_id", charge.id)
    .select("invoice_id, user_id")
    .maybeSingle();
  if (!p) {
    if (await chargeDeviso(charge, stripeAccountId)) throw new Error(`Remboursement reçu avant le constat du paiement (${charge.id}) : à rejouer`);
    return;
  }
  const f = await facturePourPaiement(p.invoice_id);
  if (f) await notifier(f, "Paiement par carte remboursé", `Le paiement par carte de la facture ${f.invoice_number} a été remboursé (${(charge.amount_refunded / 100).toFixed(2)} €). Pour annuler la facture, établissez un avoir.`);
}

export async function constaterLitige(dispute: Stripe.Dispute, stripeAccountId: string): Promise<void> {
  const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return;
  const { data: p } = await admin().from("paiements_carte")
    .update({ litige_le: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("charge_id", chargeId)
    .select("invoice_id, user_id")
    .maybeSingle();
  if (!p) {
    if (await chargeDeviso(chargeId, stripeAccountId)) throw new Error(`Contestation reçue avant le constat du paiement (${chargeId}) : à rejouer`);
    return;
  }
  const f = await facturePourPaiement(p.invoice_id);
  if (f) await notifier(f, "Paiement par carte contesté", `Le client conteste le paiement par carte de la facture ${f.invoice_number}. Répondez à la contestation depuis votre tableau de bord Stripe.`);
}

/**
 * Versement de Stripe vers la banque de l'utilisateur. Enregistré à son
 * montant EXACT (versements_carte), qui est l'écriture de banque de l'export ;
 * chaque paiement Deviso qu'il contient reçoit sa date de versement, et ses
 * frais / net définitifs (relus ici : au constat, Stripe ne les avait pas
 * toujours calculés). Un versement échoué (`payout.failed`, y compris après un
 * « paid ») est retiré.
 */
export async function constaterVersement(payout: Stripe.Payout, stripeAccountId: string): Promise<number> {
  const db = admin();
  const compte = await compteParIdentifiant(stripeAccountId);
  if (!compte) return 0;
  if (payout.status === "failed" || payout.status === "canceled") {
    await db.from("versements_carte").update({ statut: "failed", updated_at: new Date().toISOString() }).eq("payout_id", payout.id);
    await db.from("paiements_carte").update({ payout_id: null, verse_le: null, updated_at: new Date().toISOString() }).eq("payout_id", payout.id);
    return 0;
  }
  if (payout.status !== "paid") return 0;
  const arrive = new Date((payout.arrival_date ?? payout.created) * 1000).toISOString();
  const { error } = await db.from("versements_carte").upsert({
    payout_id: payout.id,
    user_id: compte.user_id,
    stripe_account_id: stripeAccountId,
    livemode: Boolean(payout.livemode),
    montant: payout.amount / 100,
    arrive_le: arrive,
    statut: "paid",
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(`Enregistrement du versement : ${error.message}`);

  // Virement déclenché à la main par l'utilisateur dans son tableau de bord :
  // Stripe ne sait pas dire quels paiements il contient (filtre réservé aux
  // virements automatiques, constaté en test le 09/12). Le versement reste
  // enregistré à son montant exact, c'est lui qui fait l'écriture de banque ;
  // seul le rattachement paiement par paiement est sauté.
  if (!payout.automatic) return 0;
  let n = 0;
  for await (const bt of stripe.balanceTransactions.list(
    { payout: payout.id, limit: 100, expand: ["data.source"] },
    { stripeAccount: stripeAccountId },
  )) {
    const src = bt.source as { id?: string } | string | null;
    const id = typeof src === "string" ? src : src?.id;
    if (!id || !(id.startsWith("ch_") || id.startsWith("py_"))) continue;
    const { data } = await db.from("paiements_carte")
      .update({ payout_id: payout.id, verse_le: arrive, frais: bt.fee / 100, net: bt.net / 100, updated_at: new Date().toISOString() })
      .eq("stripe_account_id", stripeAccountId)
      .eq("charge_id", id)
      .select("id");
    n += (data ?? []).length;
  }
  return n;
}
