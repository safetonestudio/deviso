import { NextRequest, NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import {
  constaterSession, constaterFrais, constaterRemboursement, constaterLitige, constaterVersement, synchroniserCompte,
} from "@/lib/paiement-carte";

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
    // 500 : Stripe réessaiera, et tous les traitements sont idempotents.
    console.error(`[webhooks/stripe-connect] ${event.type} ${event.id}`, e);
    return NextResponse.json({ error: "Traitement impossible" }, { status: 500 });
  }
  return NextResponse.json({ recu: true });
}
