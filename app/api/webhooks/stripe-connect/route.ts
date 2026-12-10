import { NextRequest, NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import {
  constaterSession, constaterFrais, constaterRemboursement, constaterLitige, constaterLitigeClos, constaterVersement, synchroniserCompte, compteDeconnecte, ErreurCarte,
} from "@/lib/paiement-carte";
import { cleReelle } from "@/lib/paiement-carte-regles";

/**
 * Événements des comptes Stripe CONNECTÉS (ceux des utilisateurs), distincts du
 * webhook des abonnements Deviso (`/api/webhooks/stripe`) : autre point
 * d'arrivée, autre secret de signature (`STRIPE_CONNECT_WEBHOOK_SECRET`). Les
 * deux chaînes ne se touchent pas.
 *
 * Chaque traitement relit l'objet chez Stripe ou ne fait qu'enregistrer un
 * constat : un événement rejoué ne paie pas deux fois.
 */
export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
  if (!sig || !secret) return NextResponse.json({ error: "Signature absente" }, { status: 400 });

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, secret);
  } catch {
    return NextResponse.json({ error: "Signature invalide" }, { status: 400 });
  }
  const compte = event.account;
  if (!compte) return NextResponse.json({ recu: true, ignore: "sans compte connecté" });
  // Le point d'arrivée réel reçoit aussi les événements de TEST des comptes
  // connectés : ils ne sont jamais traités avec la clé réelle (et inversement).
  // Sans ce tri, chacun finissait en 500 rejoué pendant trois jours.
  if (Boolean(event.livemode) !== cleReelle()) return NextResponse.json({ recu: true, ignore: "autre monde" });

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const s = event.data.object as Stripe.Checkout.Session;
        await constaterSession(s.id, compte);
        break;
      }
      case "charge.succeeded":
      case "charge.updated":
        await constaterFrais(event.data.object as Stripe.Charge, compte);
        break;
      case "charge.refunded":
        await constaterRemboursement(event.data.object as Stripe.Charge, compte);
        break;
      case "charge.dispute.created":
        await constaterLitige(event.data.object as Stripe.Dispute, compte);
        break;
      case "charge.dispute.closed":
        await constaterLitigeClos(event.data.object as Stripe.Dispute, compte);
        break;
      case "account.application.deauthorized":
        await compteDeconnecte(compte);
        break;
      case "payout.paid":
      case "payout.failed":
      case "payout.canceled":
        await constaterVersement(event.data.object as Stripe.Payout, compte);
        break;
      case "account.updated":
        await synchroniserCompte(compte, event.data.object as Stripe.Account);
        break;
      default:
        break;
    }
  } catch (e) {
    // Constat concurrent en cours (retour du client à la même seconde) : rien
    // d'anormal, Stripe renverra l'événement, sans bruit dans le journal.
    if (e instanceof ErreurCarte && e.code === "EN_COURS") return NextResponse.json({ error: "Constat en cours" }, { status: 503 });
    // 500 : Stripe réessaiera, et tous les traitements sont idempotents.
    console.error(`[webhooks/stripe-connect] ${event.type} ${event.id}`, e);
    return NextResponse.json({ error: "Traitement impossible" }, { status: 500 });
  }
  return NextResponse.json({ recu: true });
}
