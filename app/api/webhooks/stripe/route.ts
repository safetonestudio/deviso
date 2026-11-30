import { NextRequest, NextResponse } from "next/server";
import { STATUT_BETA } from "@/lib/beta";
import { stripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import type Stripe from "stripe";
import { envoyerCourriel } from "@/lib/resend";
import { synchroniserSieges } from "@/lib/stripe-seats";
import { retirerEquipePourSolo } from "@/lib/equipe-solo";
import { trialEndingEmailHtml } from "@/lib/emails/trial-ending";
import { trialEndedEmailHtml, OBJET_ESSAI_TERMINE } from "@/lib/emails/trial-ended";
import {
  STATUT_ESSAI_TERMINE,
  essaiTermineSansPaiement,
  formuleEssayee,
} from "@/lib/fin-essai";
import { EXPEDITEUR_DEVISO } from "@/lib/expediteur";

/**
 * Un profil marqué « essai terminé » ne doit pas voir cet état effacé par la
 * suite du récit Stripe (past_due -> unpaid -> canceled, quelques semaines plus
 * tard) : l'écran de reprise disparaîtrait sans que rien n'ait été réglé. Seul
 * un abonnement redevenu actif ou en essai l'efface. Filtre PostgREST : `neq`
 * seul exclurait les NULL.
 */
const PAS_ESSAI_TERMINE = `subscription_status.is.null,subscription_status.neq.${STATUT_ESSAI_TERMINE}`;

// Correspondance price_id → plan (mensuel ET annuel)
function planFromPriceId(priceId: string): "solo" | "pro" | null {
  if (priceId === process.env.STRIPE_SOLO_PRICE_ID) return "solo";
  if (priceId === process.env.STRIPE_SOLO_ANNUAL_PRICE_ID) return "solo";
  if (priceId === process.env.STRIPE_PRO_PRICE_ID) return "pro";
  if (priceId === process.env.STRIPE_PRO_ANNUAL_PRICE_ID) return "pro";
  return null;
}

/**
 * Abonnement souscrit par un bêta-testeur, encore dans sa période gratuite
 * (fin de bêta, trial_end) : il garde la formule complète de la bêta et son
 * équipe jusqu'au premier prélèvement, quelle que soit la formule choisie.
 * Le passage effectif à la formule choisie se fait quand l'abonnement devient
 * « active » (même événement customer.subscription.updated).
 */
function abonnementPendantBeta(sub: Stripe.Subscription): boolean {
  return sub.metadata?.beta === "1" && sub.status === "trialing";
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");

  if (!sig || !process.env.STRIPE_WEBHOOK_SECRET) {
    return NextResponse.json({ error: "Signature manquante" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error("Webhook signature invalide:", err);
    return NextResponse.json({ error: "Signature invalide" }, { status: 400 });
  }

  const supabase = createAdminClient();

  /**
   * Idempotence : on LIT la marque avant, on l'ÉCRIT après.
   *
   * Elle était écrite AVANT le traitement, et c'était un piège à événement
   * perdu. `stripe.subscriptions.retrieve` juste en dessous n'est protégé par
   * aucun `try` : au moindre incident réseau ou 500 de Stripe, l'exception
   * remontait, Next renvoyait 500, Stripe réessayait, et la deuxième
   * tentative tombait sur la marque déjà posée et repartait avec
   * « duplicate: true » sans rien faire. Toutes les suivantes aussi, y compris
   * un rejeu manuel depuis le tableau de bord Stripe.
   *
   * Conséquence : le client a payé, son plan reste « free », et rien ne le
   * signale. C'est le pire cas possible pour un webhook de facturation.
   *
   * Dans ce sens-ci, le risque résiduel est le double traitement quand deux
   * livraisons du même événement se croisent. Il est sans conséquence : tous
   * les traitements ci-dessous sont des `update` vers un état fixe, donc
   * idempotents par nature, et l'unique effet non idempotent, la déclaration
   * d'encaissement, porte sa propre réservation atomique
   * (`lib/superpdp-encaissement.ts`).
   */
  const { data: dejaTraite } = await supabase
    .from("stripe_processed_events")
    .select("event_id")
    .eq("event_id", event.id)
    .maybeSingle();

  if (dejaTraite) {
    return NextResponse.json({ received: true, duplicate: true });
  }

  /**
   * Le plan porté par un abonnement, quel que soit l'ordre des articles.
   *
   * `sub.items.data[0]` supposait un seul article. Or `lib/stripe-seats.ts`
   * ajoute un SECOND article sur le même abonnement dès qu'un collaborateur
   * est invité, et Stripe ne garantit aucun ordre. Si l'article « siège »
   * arrivait en premier, `planFromPriceId` renvoyait `null` et
   * `customer.subscription.updated` était abandonné en entier, y compris les
   * événements portant `past_due` ou `canceled`. Un client Pro avec un
   * collaborateur pouvait donc cesser de payer sans jamais être déclassé.
   */
  const planDeAbonnement = (sub: Stripe.Subscription): "solo" | "pro" | null => {
    for (const article of sub.items.data) {
      const p = planFromPriceId(article.price.id);
      if (p) return p;
    }
    return null;
  };

  /** Un `update` qui ne touche aucune ligne est un silence, pas un succès. */
  const verifierPortee = (quoi: string, lignes: unknown[] | null, customerId: string) => {
    if (!lignes || lignes.length === 0) {
      console.error(
        `[stripe/webhook] ${quoi} : aucun profil ne porte stripe_customer_id=${customerId}. ` +
          `Le client paie et son plan n'a pas été mis à jour.`
      );
    }
  };

  try {
  /**
   * Fin d'essai sans carte : coupure, marque, et UN courriel.
   *
   * Traité avant le `switch`, parce que le même fait arrive sous deux types
   * d'événements (voir lib/fin-essai.ts). La marque est écrite AVANT l'envoi et
   * seulement si elle n'y était pas : un second récit du même fait (updated puis
   * deleted, rejeu manuel) ne renvoie rien.
   */
  /**
   * Sur le récit « impayé » (ancien réglage `create_invoice`), une carte
   * refusée produit la même séquence qu'une absence de carte. On ne dit « aucune
   * carte n'était enregistrée » que si c'est vrai.
   */
  let sansCarte = true;
  if (event.type === "customer.subscription.updated" && essaiTermineSansPaiement(event)) {
    const subImpaye = event.data.object as Stripe.Subscription;
    const cust = await stripe.customers.retrieve(subImpaye.customer as string);
    if (!(cust as Stripe.DeletedCustomer).deleted) {
      sansCarte = !(cust as Stripe.Customer).invoice_settings?.default_payment_method;
    }
    // Un abonnement qui a déjà été payé une fois n'est pas une fin d'essai :
    // c'est un impayé ordinaire.
    if (sansCarte) {
      const payees = await stripe.invoices.list({
        subscription: subImpaye.id,
        status: "paid",
        limit: 10,
      });
      sansCarte = !payees.data.some((f) => f.amount_paid > 0);
    }
  }

  if (sansCarte && essaiTermineSansPaiement(event)) {
    const sub = event.data.object as Stripe.Subscription;
    const customerId = sub.customer as string;
    const formule = formuleEssayee(sub, planDeAbonnement);
    const supprime = event.type === "customer.subscription.deleted";

    const { data: marques, error } = await supabase
      .from("profiles")
      .update({
        plan: "free",
        subscription_status: STATUT_ESSAI_TERMINE,
        stripe_subscription_id: supprime ? null : sub.id,
      })
      .eq("stripe_customer_id", customerId)
      .or(PAS_ESSAI_TERMINE)
      .select("id, email, full_name, is_demo");
    if (error) throw error;

    if (supprime) {
      // Déjà marqué par un récit précédent (create_invoice -> past_due) : on
      // oublie seulement l'abonnement mort, sans toucher à la marque.
      await supabase
        .from("profiles")
        .update({ stripe_subscription_id: null })
        .eq("stripe_customer_id", customerId)
        .eq("stripe_subscription_id", sub.id);
    }

    for (const prof of marques ?? []) {
      if (!prof.email || prof.is_demo) continue;
      const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://getdeviso.fr";
      const envoi = await envoyerCourriel(prof.id, {
        from: EXPEDITEUR_DEVISO,
        to: prof.email,
        replyTo: "support@getdeviso.fr",
        subject: OBJET_ESSAI_TERMINE,
        html: trialEndedEmailHtml(prof.full_name ?? "", {
          url: `${appUrl}/dashboard`,
          planLabel: formule === "pro" ? "Pro" : "Solo",
        }),
      });
      if (envoi.error) {
        console.error(
          `[stripe/webhook] fin d'essai de ${prof.id} : courriel NON parti (${envoi.error.message}). ` +
            `La marque est posée, l'écran de reprise s'affichera quand même.`
        );
      } else {
        console.info(`[stripe/webhook] fin d'essai : courriel envoyé au titulaire ${prof.id}`);
      }
    }
  } else
  switch (event.type) {

    // ── Paiement initial réussi ──────────────────────────────────────────
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;

      /**
       * Un paiement autre qu'un abonnement n'existe pas sur ce compte Stripe.
       *
       * Ce bloc traitait les sessions `mode: "payment"` portant un
       * `metadata.invoice_id` : il marquait la facture payée et déclarait
       * l'encaissement à la Plateforme Agréée. Il était devenu du CODE MORT,
       * et c'est plus grave que de l'inutile, il donnait à lire, au milieu du
       * webhook, l'affirmation qu'un paiement par lien se rapproche tout seul.
       *
       * Ce n'est pas le cas, et ce ne PEUT pas l'être :
       * `app/api/invoices/[id]/payment-link` ne crée plus aucune session
       * Stripe. Elle renvoie le lien de paiement personnel de l'utilisateur,
       * configuré dans son profil. L'argent va directement de son client à
       * lui, il ne transite jamais par le compte Stripe de Deviso, et ce
       * webhook, qui n'écoute que ce compte-là, ne peut par construction rien
       * en voir. Aucune session `mode: "payment"` n'est plus créée nulle part
       * (`grep metadata.invoice_id` ne trouve aucun émetteur).
       *
       * Le rapprochement automatique suppose donc Stripe Connect : lire les
       * paiements arrivant sur le compte du client, avec son autorisation.
       * C'est une fonctionnalité, pas une correction, et elle n'a pas sa place
       * ici.
       *
       * En attendant, le chemin réel est manuel et il est complet : marquer la
       * facture payée déclenche `envoyerEncaissementPdp` dans
       * `PATCH /api/invoices/[id]`, où l'obligation est accrochée au FAIT du
       * paiement plutôt qu'à l'un de ses appelants. L'interface le dit
       * maintenant au moment où l'utilisateur copie son lien.
       */
      if (session.mode !== "subscription") break;

      // Cas 2 : souscription abonnement
      const customerId = session.customer as string;
      const subscriptionId = session.subscription as string;
      const targetPlan = session.metadata?.target_plan as "solo" | "pro" | null;

      if (!customerId) break;

      // Récupère l'abonnement pour avoir le plan ET le statut réel (trialing si essai sans carte)
      let plan: "solo" | "pro" = targetPlan ?? "solo";
      let subscriptionStatus = "active";
      const sub = await stripe.subscriptions.retrieve(subscriptionId);
      if (!targetPlan) plan = planDeAbonnement(sub) ?? "solo";
      subscriptionStatus = sub.status; // "trialing", "active", etc.

      // On n'accorde le plan payant que si l'abonnement est réellement à jour
      // (active/trialing), comme le fait customer.subscription.updated. Sinon
      // (incomplete, past_due…) le plan reste « free » : pas d'accès Pro sur un
      // abonnement non honoré. Défense en profondeur, ce chemin est
      // normalement en trialing, mais il n'a pas à faire confiance à ça.
      const aJour = subscriptionStatus === "active" || subscriptionStatus === "trialing";

      const { data: touchees, error } = await supabase
        .from("profiles")
        .update({
          plan: aJour ? (abonnementPendantBeta(sub) ? "pro" : plan) : "free",
          stripe_customer_id: customerId,
          stripe_subscription_id: subscriptionId,
          subscription_status: subscriptionStatus,
        })
        .eq("stripe_customer_id", customerId)
        .select("id");

      if (error) throw error;
      verifierPortee("checkout.session.completed", touchees, customerId);

      /**
       * Un nouvel abonnement porte la formule seule, jamais les sièges.
       *
       * La résiliation ne retire pas l'équipe : un client Pro qui résilie puis
       * se réabonne retrouve ses collaborateurs. Sans ce réalignement, ses
       * sièges au-delà des 3 inclus n'étaient plus facturés tant que personne
       * n'entrait ni ne sortait de l'équipe (revue indépendante du 23/11/2026).
       * Erreur journalisée, jamais levée : le plan est déjà écrit, et un rejeu
       * de l'événement ne réparerait rien de plus.
       */
      if (aJour) {
        for (const { id } of touchees ?? []) {
          await synchroniserSieges(id).catch((err) =>
            console.error(`[stripe/webhook] sièges non réalignés à la souscription de ${id} :`, err)
          );
        }
      }
      break;
    }

    // ── Abonnement modifié (upgrade / downgrade / renouvellement) ─────────
    case "customer.subscription.updated": {
      const sub = event.data.object as Stripe.Subscription;
      const customerId = sub.customer as string;
      const plan = planDeAbonnement(sub);
      const status = sub.status; // active, past_due, canceled, etc.

      // Un abonnement dont aucun article ne correspond à un plan connu n'est
      // pas ignorable en silence : c'est soit un identifiant de prix mal
      // configuré, soit un plan retiré du catalogue, et dans les deux cas
      // l'utilisateur est bloqué sur un état qu'on ne sait plus lire.
      if (!plan) {
        console.error(
          `[stripe/webhook] abonnement ${sub.id} : aucun article ne correspond à un plan connu ` +
            `(${sub.items.data.map((a) => a.price.id).join(", ")})`
        );
        break;
      }

      // trialing = utilisateur en essai → accès au plan souscrit (pas "free")
      const isActive = status === "active" || status === "trialing";
      const pendantBeta = abonnementPendantBeta(sub);
      let requete = supabase
        .from("profiles")
        .update({
          plan: isActive ? (pendantBeta ? "pro" : plan) : "free",
          subscription_status: status,
          stripe_subscription_id: sub.id,
        })
        .eq("stripe_customer_id", customerId);
      // Un impayé qui suit une fin d'essai ne remplace pas la marque « essai
      // terminé » (sinon l'écran de reprise disparaît sans rien de réglé).
      if (!isActive) requete = requete.or(PAS_ESSAI_TERMINE);
      const { data: touchees, error } = await requete.select("id");

      if (error) throw error;
      if (isActive) verifierPortee("customer.subscription.updated", touchees, customerId);

      /**
       * Passage à Solo depuis le portail client Stripe.
       *
       * Le portail change la formule sans passer par Deviso, donc sans la
       * confirmation ni le retrait d'équipe de la page Abonnement. Les
       * collaborateurs gardaient alors l'accès sur un espace Solo. On applique
       * ici la même règle (lib/equipe-solo.ts) : équipe retirée, comptable
       * gardé, sièges réalignés. Sans effet si l'équipe est déjà vide.
       */
      if (isActive && plan === "solo" && !pendantBeta) {
        // Stripe ne garantit pas l'ordre des événements : un « Solo » ancien,
        // livré après un retour à Pro, supprimerait la nouvelle équipe. On ne
        // retire donc rien sans relire l'abonnement tel qu'il est MAINTENANT.
        const actuel = await stripe.subscriptions.retrieve(sub.id);
        const encoreSolo =
          planDeAbonnement(actuel) === "solo" &&
          (actuel.status === "active" || actuel.status === "trialing");
        for (const { id } of encoreSolo ? touchees ?? [] : []) {
          const { erreur, retires } = await retirerEquipePourSolo(id);
          if (erreur) console.error(`[stripe/webhook] passage à Solo de ${id} : ${erreur}`);
          else if (retires > 0) console.log(`[stripe/webhook] passage à Solo de ${id} : ${retires} collaborateur(s) retiré(s)`);
        }
      }
      break;
    }

    // ── Abonnement résilié ────────────────────────────────────────────────
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      const customerId = sub.customer as string;

      const { data: touchees, error } = await supabase
        .from("profiles")
        .update({
          plan: "free",
          subscription_status: "canceled",
          stripe_subscription_id: null,
        })
        .eq("stripe_customer_id", customerId)
        .or(PAS_ESSAI_TERMINE)
        .select("id");

      if (error) throw error;

      // Bêta (lib/beta.ts) : un testeur qui résilie l'abonnement souscrit
      // pendant sa bêta retrouve sa bêta jusqu'à son terme, au lieu de perdre
      // les jours gratuits qui lui restaient. Le cron fin-beta la terminera.
      const { error: eBeta } = await supabase
        .from("profiles")
        .update({ plan: "pro", subscription_status: STATUT_BETA })
        .eq("stripe_customer_id", customerId)
        .is("stripe_subscription_id", null)
        .gt("beta_fin", new Date().toISOString())
        .is("beta_fin_notifiee_le", null);
      if (eBeta) throw eBeta;

      if (!touchees || touchees.length === 0) {
        // Essai déjà marqué terminé : la marque reste, l'abonnement mort est oublié.
        const { data: marquees, error: e2 } = await supabase
          .from("profiles")
          .update({ plan: "free", stripe_subscription_id: null })
          .eq("stripe_customer_id", customerId)
          .eq("subscription_status", STATUT_ESSAI_TERMINE)
          .select("id");
        if (e2) throw e2;
        verifierPortee("customer.subscription.deleted", marquees, customerId);
      }
      break;
    }

    // Essai bientot termine : relance si aucune carte enregistree (J-3).
    case "customer.subscription.trial_will_end": {
      const sub = event.data.object as Stripe.Subscription;
      const customerId = sub.customer as string;

      // Deja une carte ? Alors il sera preleve normalement : pas de relance.
      let aUneCarte = Boolean(sub.default_payment_method);
      if (!aUneCarte) {
        const cust = await stripe.customers.retrieve(customerId);
        if (!(cust as Stripe.DeletedCustomer).deleted) {
          aUneCarte = Boolean(
            (cust as Stripe.Customer).invoice_settings?.default_payment_method
          );
        }
      }
      if (aUneCarte) break;

      const plan = planDeAbonnement(sub);
      const { data: prof } = await supabase
        .from("profiles")
        .select("id, email, full_name, is_demo")
        .eq("stripe_customer_id", customerId)
        .maybeSingle();

      if (!prof?.email || prof.is_demo) break;

      const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://getdeviso.fr";
      // Premier argument = l'identifiant du profil (garde démo), pas l'adresse :
      // l'adresse passait jusqu'ici, et la garde ne tenait que par le test
      // `is_demo` juste au-dessus.
      const rappel = await envoyerCourriel(prof.id, {
        from: EXPEDITEUR_DEVISO,
        to: prof.email,
        subject:
          "Ton essai Deviso se termine dans 3 jours \u00b7 ajoute une carte pour continuer",
        html: trialEndingEmailHtml(prof.full_name ?? "", {
          url: `${appUrl}/billing`,
          planLabel: plan === "pro" ? "Pro" : "Solo",
        }),
      });
      if (rappel.error) {
        console.error(`[stripe/webhook] rappel J-3 de ${prof.id} : courriel NON parti (${rappel.error.message})`);
      } else {
        console.info(`[stripe/webhook] rappel J-3 : courriel envoy\u00e9 au titulaire ${prof.id}`);
      }
      break;
    }

    default:
      // Événement non géré, on ignore silencieusement
      break;
  }
  } catch (err) {
    // 500, et surtout PAS de marque d'idempotence : Stripe réessaiera.
    //
    // Toutes les erreurs repartaient en 200 (`console.error` puis `break`).
    // Stripe considérait l'événement remis et n'insistait plus jamais. Une
    // coupure passagère de la base pendant `customer.subscription.deleted`
    // laissait donc un abonnement résilié chez Stripe et un plan Pro actif
    // chez nous, indéfiniment, et l'inverse est vrai aussi.
    console.error(`[stripe/webhook] ${event.type} (${event.id}) :`, err);
    return NextResponse.json({ error: "traitement_echoue" }, { status: 500 });
  }

  // Traité sans exception : on pose la marque. Un échec ici ne coûte qu'un
  // éventuel double traitement idempotent, alors que l'absence de traitement
  // coûte un abonnement fantôme.
  const { error: marqueError } = await supabase
    .from("stripe_processed_events")
    .insert({ event_id: event.id });
  if (marqueError && marqueError.code !== "23505") {
    console.error("[stripe/webhook] marque d'idempotence non posée :", marqueError);
  }

  return NextResponse.json({ received: true });
}
