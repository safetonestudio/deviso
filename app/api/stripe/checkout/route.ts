import { NextRequest, NextResponse } from "next/server";
import { lireCorps } from "@/lib/corps-requete";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { stripe, PLANS } from "@/lib/stripe";
import { BETA, BETA_OUVERTE, STATUT_BETA } from "@/lib/beta";
import { creeApresOuverture } from "@/lib/beta-acces";
import { appUrl } from "@/lib/public-url";

/** Souscription anticipée d'un testeur : ouverte ce nombre de jours avant la fin de sa bêta. */
const JOURS_SOUSCRIPTION_ANTICIPEE = 28;
import { MESSAGE_DEMO } from "@/lib/stripe-guard";
import { prixSiegePour, estPrixSiege } from "@/lib/stripe-seats";
import { collaborateursARetirer, retirerEquipePourSolo } from "@/lib/equipe-solo";
import type Stripe from "stripe";

/**
 * Les statuts sous lesquels un abonnement existe encore chez Stripe et
 * continue de porter, ou de reprendre, une facturation. En ouvrir un second
 * pendant que l'un de ceux-là court, c'est facturer deux fois.
 */
const ABONNEMENT_VIVANT = new Set<Stripe.Subscription.Status>([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
  "paused",
]);

/** Tous les identifiants de prix de plan connus, mensuels et annuels. */
function prixDePlan(): Set<string> {
  return new Set(
    [
      PLANS.solo.priceId,
      PLANS.solo.annualPriceId,
      PLANS.pro.priceId,
      PLANS.pro.annualPriceId,
    ].filter(Boolean) as string[]
  );
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const body = ((await lireCorps(req)) ?? {});

  // Rejet explicite plutôt que repli silencieux. La version précédente écrivait
  // `body.plan === "pro" ? "pro" : "solo"` : n'importe quelle valeur inconnue
  // devenait « solo ». Sur une route qui déclenche un prélèvement, une erreur du
  // client aboutissait à abonner quelqu'un à une formule qu'il n'a pas demandée,
  // sans le moindre message.
  if (body.plan !== "solo" && body.plan !== "pro") {
    return NextResponse.json(
      { error: "Plan invalide", message: "Formule inconnue. Choisissez Solo ou Pro." },
      { status: 400 }
    );
  }
  if (body.billing !== undefined && body.billing !== "monthly" && body.billing !== "annual") {
    return NextResponse.json(
      { error: "Périodicité invalide", message: "Choisissez une facturation mensuelle ou annuelle." },
      { status: 400 }
    );
  }

  const targetPlan: "solo" | "pro" = body.plan;
  const billing: "monthly" | "annual" = body.billing === "annual" ? "annual" : "monthly";
  const priceId = billing === "annual" ? PLANS[targetPlan].annualPriceId : PLANS[targetPlan].priceId;

  if (!priceId) {
    return NextResponse.json({ error: "Plan invalide" }, { status: 400 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("stripe_customer_id, stripe_subscription_id, email, full_name, is_demo, subscription_status, beta_debut, beta_fin, created_at")
    .eq("id", user.id)
    .single();

  // Bloquer les comptes démo, pas d'abonnement réel possible
  if (profile?.is_demo) {
    return NextResponse.json({ error: "DEMO", message: MESSAGE_DEMO }, { status: 403 });
  }

  /**
   * Bêta (lib/beta.ts).
   *
   * Les écritures de profil de cette route passent par la clé de service
   * (`admin`) : depuis le 24/11, la base refuse qu'un utilisateur écrive
   * lui-même sa formule ou ses identifiants Stripe
   * (migration 20261124_profil_colonnes_protegees).
   *
   * - Bêta-testeur, pendant ou après sa bêta : abonnement au tarif promis
   *   (-30 % pendant 12 mois, coupon STRIPE_COUPON_BETA), sans essai de
   *   14 jours ; pendant la bêta, premier prélèvement le jour où elle se
   *   termine. Tant que le coupon n'est pas configuré, la souscription est
   *   refusée : un testeur ne paie jamais le plein tarif par erreur. Cette
   *   règle ne dépend PAS de l'interrupteur : la promesse tient après la bêta.
   * - Bêta ouverte, compte neuf qui n'est pas bêta-testeur (jamais de client
   *   Stripe) : refus. Les comptes s'ouvrent sur invitation, l'essai de
   *   14 jours est fermé. Un ancien client (client Stripe existant) reprend
   *   normalement, sans essai, comme avant la bêta.
   * - Tout compte qui a déjà un abonnement : inchangé (modification ci-dessous).
   *
   * Le testeur est reconnu par beta_debut (colonne protégée, que Stripe
   * n'écrit jamais), pas par subscription_status, que le webhook réécrit dès
   * qu'un abonnement existe : un testeur qui résilie garde ainsi sa remise.
   *
   * Remise de 12 mois : chez Stripe, la durée d'un coupon « repeating » court
   * dès la souscription, période gratuite comprise. Une souscription anticipée
   * n'est donc acceptée que dans les 28 derniers
   * jours de la bêta : la première facture tombe alors avant la fin du premier
   * mois de remise, et les 12 factures mensuelles sont toutes remisées.
   */
  const admin = createAdminClient();
  const estBetaTesteur = Boolean(profile?.beta_debut);
  const enBeta = estBetaTesteur && profile?.subscription_status === STATUT_BETA;
  const couponBeta = process.env.STRIPE_COUPON_BETA || "";
  if (estBetaTesteur && !profile?.stripe_subscription_id && enBeta && profile?.beta_fin) {
    const ouvertureMs = new Date(profile.beta_fin).getTime() - JOURS_SOUSCRIPTION_ANTICIPEE * 86400_000;
    if (Date.now() < ouvertureMs) {
      const le = new Date(ouvertureMs).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
      return NextResponse.json(
        {
          error: "BETA_TROP_TOT",
          message: `Ta bêta est en cours, tu n'as rien à payer. L'abonnement au tarif bêta-testeur s'ouvre le ${le}.`,
        },
        { status: 409 }
      );
    }
  }
  if (estBetaTesteur && !profile?.stripe_subscription_id && !couponBeta) {
    return NextResponse.json(
      {
        error: "BETA_ABONNEMENT_BIENTOT",
        message: `L'abonnement au tarif bêta-testeur (-${BETA.remise} % pendant 12 mois) ouvre très bientôt. Vous n'avez rien à faire d'ici là, vous serez prévenu par courriel.`,
      },
      { status: 409 }
    );
  }
  // Un compte créé avant l'ouverture de la bêta garde son essai d'avant.
  if (BETA_OUVERTE && !estBetaTesteur && !profile?.stripe_subscription_id && !profile?.stripe_customer_id && creeApresOuverture(profile?.created_at)) {
    return NextResponse.json(
      {
        error: "BETA_INVITATION",
        message: "Deviso est en bêta : les comptes et les abonnements s'ouvrent sur invitation. Écrivez à support@getdeviso.fr.",
      },
      { status: 403 }
    );
  }

  /**
   * Un abonnement en cours se MODIFIE ; il ne se double pas.
   *
   * Cette route ouvrait un tunnel de paiement quoi qu'il arrive. Un client
   * Solo qui cliquait « Passer à Pro » se retrouvait donc avec DEUX
   * abonnements actifs, Solo + Pro tous les mois, et le webhook écrasait
   * `stripe_subscription_id` au passage, si bien que Deviso ne savait même
   * plus que le premier existait, ni comment l'annuler.
   *
   * Ce n'est pas une hypothèse : le 11/07/2026, le client
   * cus_UrZfhGPUjRshd1 a porté un Solo et un Pro en parallèle pendant
   * vingt-huit jours. Les deux essais se sont éteints faute de carte, ce qui
   * est la seule raison pour laquelle personne n'a rien payé.
   *
   * On remplace donc l'ARTICLE DE PLAN de l'abonnement existant. L'article
   * « siège supplémentaire », qui vit sur le même abonnement, n'est pas touché :
   * le remplacer reviendrait à faire perdre ses collaborateurs au client.
   * Une fin d'essai en cours est conservée par Stripe.
   */
  const abonnementExistant = profile?.stripe_subscription_id;
  if (abonnementExistant) {
    let sub: Stripe.Subscription | null = null;
    try {
      sub = await stripe.subscriptions.retrieve(abonnementExistant, { expand: ["items"] });
    } catch {
      // L'abonnement mémorisé n'existe plus chez Stripe (compte de test,
      // migration). On l'oublie et on repart sur un tunnel normal.
      sub = null;
      await admin
        .from("profiles")
        .update({ stripe_subscription_id: null })
        .eq("id", user.id);
    }

    if (sub && ABONNEMENT_VIVANT.has(sub.status)) {
      const connus = prixDePlan();
      const articlePlan = sub.items.data.find((a) => connus.has(a.price.id));

      if (!articlePlan) {
        // Aucun article ne correspond à un plan connu : on ne sait pas quoi
        // remplacer, et deviner reviendrait à facturer au hasard.
        console.error(
          `[stripe/checkout] abonnement ${sub.id} : aucun article de plan connu ` +
            `(${sub.items.data.map((a) => a.price.id).join(", ")})`
        );
        return NextResponse.json(
          {
            error: "PLAN_ILLISIBLE",
            message:
              "Votre abonnement actuel n'a pas pu être lu. Écrivez-nous à " +
              "support@getdeviso.fr, nous le changeons à la main.",
          },
          { status: 409 }
        );
      }

      /**
       * Redescendre en Solo, c'est renoncer à son équipe, il faut le dire
       * avant, pas le découvrir après.
       *
       * Le chemin Pro → Solo n'existait pas avant le 15/09 ; en l'ouvrant, on a
       * créé deux situations que rien ne traitait. L'article « siège » reste
       * sur l'abonnement, donc un abonné Solo continue de payer un siège par
       * collaborateur. Et ses collaborateurs gardent leur accès, alors que la
       * page Équipe lui répond « plan insuffisant » : il paie pour des gens
       * qu'il ne peut plus gérer.
       *
       * On demande donc une confirmation explicite, en annonçant le nombre de
       * collaborateurs qui seront retirés. Sans elle, rien n'est modifié.
       */
      const cibleSansEquipe = targetPlan === "solo";
      let membresARetirer = 0;

      if (cibleSansEquipe) {
        // L'expert-comptable n'est pas un collaborateur : il reste sur Solo
        // et n'est ni compté ni retiré (lib/equipe-solo.ts).
        membresARetirer = await collaborateursARetirer(supabase, user.id);

        if (membresARetirer > 0 && body.confirmerRetraitMembres !== true) {
          return NextResponse.json(
            {
              error: "MEMBRES_A_RETIRER",
              nbMembres: membresARetirer,
              message:
                `La formule Solo ne comporte qu'un seul utilisateur. Passer à Solo ` +
                `retirera ${membresARetirer} collaborateur${membresARetirer > 1 ? "s" : ""} ` +
                `de votre espace : ${membresARetirer > 1 ? "ils perdront" : "il perdra"} ` +
                `immédiatement l'accès. Vos devis et factures, eux, sont conservés.`,
            },
            { status: 409 }
          );
        }
      }

      if (articlePlan.price.id === priceId) {
        return NextResponse.json(
          {
            error: "DEJA_SUR_CE_PLAN",
            message: "Vous êtes déjà sur cette formule.",
          },
          { status: 409 }
        );
      }

      /**
       * Le siège suit la périodicité de la formule, dans le MÊME appel.
       *
       * Stripe refuse deux périodicités sur un abonnement (version d'API de
       * Deviso). Un Pro mensuel avec un siège ne pouvait donc pas passer à
       * l'annuel : l'appel échouait et le client restait bloqué au mensuel
       * (constaté en mode test le 23/11/2026). On change les deux articles
       * ensemble ; la quantité, elle, reste celle de synchroniserSieges.
       */
      const articleSiege = sub.items.data.find((a) => estPrixSiege(a.price.id));
      const articles: Stripe.SubscriptionUpdateParams.Item[] = [{ id: articlePlan.id, price: priceId }];
      if (articleSiege && cibleSansEquipe) {
        // Solo n'a pas d'équipe : le siège disparaît dans le même appel. Le
        // convertir à la nouvelle périodicité le ferait figurer sur la facture
        // immédiate qu'émet Stripe à un changement de périodicité, puis
        // rembourser au cycle suivant : le client avancerait de l'argent pour
        // des sièges qu'il n'a plus (relevé en revue indépendante le 23/11).
        articles.push({ id: articleSiege.id, deleted: true });
      } else if (articleSiege) {
        let prixSiege: string;
        try {
          prixSiege = prixSiegePour(billing === "annual" ? "year" : "month");
        } catch (err) {
          console.error("[stripe/checkout] prix du siège introuvable, changement refusé :", err);
          return NextResponse.json(
            { error: "Changement de formule impossible pour le moment. Écrivez-nous à support@getdeviso.fr." },
            { status: 500 }
          );
        }
        if (articleSiege.price.id !== prixSiege) articles.push({ id: articleSiege.id, price: prixSiege });
      }

      try {
        await stripe.subscriptions.update(sub.id, {
          items: articles,
          // La proration est calculée et REPORTÉE sur la prochaine facture.
          // `always_invoice` facturerait sur-le-champ, impossible pendant un
          // essai sans carte, et brutal juste après.
          proration_behavior: "create_prorations",
          metadata: { target_plan: targetPlan, billing },
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Erreur Stripe inconnue";
        console.error("[stripe/checkout] subscriptions.update error:", message);
        return NextResponse.json({ error: message }, { status: 500 });
      }

      /**
       * Le plan n'est écrit en base QUE si l'abonnement est à jour.
       *
       * `ABONNEMENT_VIVANT` inclut volontairement les impayés : face à un
       * client en retard, on veut MODIFIER son abonnement plutôt que lui en
       * ouvrir un second, c'est tout l'objet de cette branche. Mais modifier
       * n'est pas payer.
       *
       * La version précédente écrivait `plan: targetPlan` sans condition. Un
       * client que le webhook venait de repasser en `free` pour impayé
       * récupérait donc un accès payant d'un seul clic ; et si cette écriture
       * arrivait APRÈS celle du webhook, elle gagnait, sans rien pour la
       * corriger avant le prochain événement Stripe. Trouvé en relecture le
       * 20/09/2026, pas par le banc, qui ne jouait qu'un abonnement à jour.
       *
       * La règle est désormais celle du webhook, mot pour mot : actif ou en
       * essai. Sinon on laisse le plan tel quel et on le dit à l'utilisateur.
       */
      /**
       * La formule est changée : on retire maintenant l'équipe, puis on
       * réaligne les sièges.
       *
       * Dans cet ordre, et après Stripe. Purger d'abord exposerait à supprimer
       * les collaborateurs d'un client dont le changement de formule aurait
       * ensuite échoué. Ici, un échec laisse l'équipe en place, ce qui se
       * répare d'un second clic.
       *
       * `synchroniserSieges` recalcule depuis les membres restants, zéro -
       * et supprime donc l'article « siège » de lui-même. Aucune quantité n'est
       * écrite à la main.
       */
      // Toujours, même sans collaborateur actif : une invitation en attente ou
      // un siège resté par erreur n'ont pas leur place sur un Solo. Idempotent.
      if (cibleSansEquipe) {
        const { erreur } = await retirerEquipePourSolo(user.id);
        if (erreur) {
          console.error(
            `[stripe/checkout] passage à Solo de ${user.id} (${membresARetirer} collaborateur(s)) : ${erreur}`
          );
        }
      }

      const aJour = sub.status === "active" || sub.status === "trialing";
      if (aJour) {
        // L'écran doit refléter le changement tout de suite, sans dépendre du
        // délai d'un webhook.
        await admin
          .from("profiles")
          .update({ plan: targetPlan })
          .eq("id", user.id);
      }

      return NextResponse.json({
        changed: true,
        plan: targetPlan,
        billing,
        aJour,
        ...(aJour
          ? {}
          : {
              message:
                "Votre formule est modifiée. L'accès reprendra dès le règlement " +
                "de la facture en attente.",
            }),
      });
    }
  }

  let customerId = profile?.stripe_customer_id;

  // Vérifier que le customer existe dans Stripe, sinon en créer un nouveau
  if (customerId) {
    try {
      await stripe.customers.retrieve(customerId);
    } catch {
      customerId = null;
      await admin.from("profiles").update({ stripe_customer_id: null }).eq("id", user.id);
    }
  }

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: profile?.email || user.email,
      name: profile?.full_name || undefined,
      metadata: { supabase_user_id: user.id },
    });
    customerId = customer.id;
    await admin
      .from("profiles")
      .update({ stripe_customer_id: customerId })
      .eq("id", user.id);
  }

  const baseUrl = appUrl();

  // L'essai de 14 jours n'est accordé qu'UNE fois par client Stripe.
  //
  // Sans ce contrôle, l'essai était inconditionnel et sans carte
  // (`payment_method_collection: "if_required"`), et le webhook remet
  // `stripe_subscription_id` à null à l'annulation : un utilisateur pouvait
  // donc souscrire → annuler → re-souscrire en boucle et cumuler des essais
  // Pro gratuits à l'infini. On regarde si ce client a DÉJÀ eu un abonnement
  // (quel que soit son état) ; si oui, pas de nouvel essai, et la carte est
  // exigée immédiatement. En cas de doute (erreur Stripe), on refuse l'essai.
  let aDejaEuUnAbonnement = false;
  try {
    const anterieurs = await stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 1,
    });
    aDejaEuUnAbonnement = anterieurs.data.length > 0;
  } catch (err) {
    console.error("[stripe/checkout] vérification d'essai antérieur impossible, essai refusé par prudence :", err);
    aDejaEuUnAbonnement = true;
  }

  // Bêta-testeur : jamais d'essai de 14 jours, carte exigée, remise promise.
  // Pendant sa bêta, le premier prélèvement tombe le jour où elle se termine
  // (Stripe exige une fin de période gratuite à 48 h au moins) ; après, tout
  // de suite.
  const finBetaS = estBetaTesteur && profile?.beta_fin ? Math.floor(new Date(profile.beta_fin).getTime() / 1000) : 0;
  const finGratuiteBeta = finBetaS > Math.floor(Date.now() / 1000) + 48 * 3600 ? finBetaS : null;
  const sansEssai = estBetaTesteur || aDejaEuUnAbonnement;
  const metaBeta: Record<string, string> = estBetaTesteur ? { beta: "1" } : {};
  const periodeGratuite: Pick<Stripe.Checkout.SessionCreateParams.SubscriptionData, "trial_end" | "trial_period_days" | "trial_settings"> =
    estBetaTesteur
      ? finGratuiteBeta
        ? { trial_end: finGratuiteBeta }
        : {}
      : aDejaEuUnAbonnement
        ? {}
        : {
            trial_period_days: 14,
            trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
          };

  const parametres: Stripe.Checkout.SessionCreateParams = {
      customer: customerId,
      payment_method_types: ["card"],
      // Essai (premier abonnement) : pas de carte pendant l'essai. Re-souscription
      // ou changement : carte exigée tout de suite, la période est active.
      payment_method_collection: sansEssai ? "always" : "if_required",
      ...(estBetaTesteur ? { discounts: [{ coupon: couponBeta }] } : {}),
      line_items: [{ price: priceId, quantity: 1 }],
      mode: "subscription",
      success_url: `${baseUrl}/billing?upgraded=1`,
      cancel_url: `${baseUrl}/billing`,
      locale: "fr",
      subscription_data: {
        /**
         * Essai sans carte qui se termine : résiliation nette, pas de facture.
         *
         * Le défaut de Stripe (`create_invoice`) émettait une facture que
         * personne ne pouvait payer, passait l'abonnement en impayé et le
         * laissait traîner trois semaines dans les relances Stripe avant de le
         * résilier : c'est ce qu'ont vécu les trois abonnements de juillet. Avec
         * `cancel`, l'abonnement s'arrête à l'heure de fin d'essai ; le webhook
         * le reconnaît (lib/fin-essai.ts), coupe, écrit au titulaire, et l'écran
         * de reprise propose une carte via un NOUVEL abonnement, sans essai.
         */
        ...periodeGratuite,
        metadata: { target_plan: targetPlan, billing, ...metaBeta },
      },
      metadata: { target_plan: targetPlan, billing, ...metaBeta },
  };

  let session;
  try {
    session = await stripe.checkout.sessions.create(parametres);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erreur Stripe inconnue";
    console.error("[stripe/checkout] session.create error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }

  return NextResponse.json({ url: session.url });
}
