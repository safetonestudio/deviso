import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { CreditCard, CheckCircle2, AlertCircle } from "lucide-react";
import { lireJetonCarte, carteProposee } from "@/lib/paiement-carte-regles";
import { compteDeLEspace, constaterSession, facturePourPaiement, ErreurCarte } from "@/lib/paiement-carte";
import { ipDe, visiteAutorisee } from "@/lib/limite-regler";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Régler une facture", robots: { index: false, follow: false } };

type Props = {
  params: Promise<{ jeton: string }>;
  searchParams: Promise<{ session?: string; erreur?: string }>;
};

const euros = (n: number | string | null) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(Number(n ?? 0));

const MESSAGES_ERREUR: Record<string, string> = {
  DEJA_PAYEE: "Cette facture est déjà réglée.",
  INDISPONIBLE: "Le paiement par carte n'est plus proposé pour cette facture. Contactez votre prestataire.",
  DEMO: "Paiement indisponible sur une démonstration.",
  STRIPE: "Le service de paiement n'a pas répondu. Réessayez dans un moment.",
  TROP: "Trop de tentatives depuis votre connexion. Réessayez dans quelques minutes.",
};

/**
 * Page publique de règlement d'une facture par carte (lien des courriels).
 *
 * Au retour de Stripe (`?session=`), le paiement est CONSTATÉ ici aussi, en
 * relisant la session chez Stripe : le client voit « réglée » sans attendre le
 * webhook, et le webhook, s'il arrive ensuite, ne refait rien (idempotent).
 */
export default async function ReglerPage({ params, searchParams }: Props) {
  const { jeton } = await params;
  const { session, erreur } = await searchParams;
  const invoiceId = lireJetonCarte(jeton);
  if (!invoiceId) notFound();

  let facture = await facturePourPaiement(invoiceId);
  if (!facture) notFound();
  const compte = await compteDeLEspace(facture.user_id);

  let retourEnAttente = false;
  // Paiement de CETTE facture confirmé par Stripe à ce retour : le client voit
  // « paiement reçu » même si la facture n'est pas encore relue « payée »
  // (constat concurrent en cours). Sans cela, il revoyait le bouton « Payer »
  // et pouvait payer une seconde fois (revue du 10/12).
  let paiementRecu = false;
  // Retour de Stripe au-delà de la limite de débit : pas de constat ici
  // (le webhook de Stripe l'enregistre de toute façon), page « en attente ».
  const autorise = session ? await visiteAutorisee(ipDe(await headers()), invoiceId) : true;
  if (session && !autorise) retourEnAttente = true;
  if (session && autorise && /^cs_[A-Za-z0-9_]+$/.test(session) && compte) {
    try {
      const r = await constaterSession(session, compte.stripe_account_id, invoiceId);
      if (r.ok) paiementRecu = true;
      else if (r.raison === "non_payee") retourEnAttente = true;
    } catch (e) {
      // Constat concurrent en cours : Stripe a confirmé le paiement.
      if (e instanceof ErreurCarte && e.code === "EN_COURS") paiementRecu = true;
      else {
        console.error("[regler] constat au retour", e);
        retourEnAttente = true;
      }
    }
    facture = (await facturePourPaiement(invoiceId)) ?? facture;
  }

  const vendeur = facture.seller_company || facture.seller_name || "Votre prestataire";
  const payee = facture.status === "paid" || paiementRecu;
  const proposee = carteProposee(facture, compte);

  return (
    <div className="min-h-screen bg-ds-elevated/30 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-ds-surface rounded-2xl border border-ds-border p-6 space-y-5">
        <div>
          <p className="text-sm text-gray-500">{vendeur}</p>
          <h1 className="text-xl font-semibold text-ink mt-1">Facture {facture.invoice_number}</h1>
        </div>

        <div className="flex items-baseline justify-between border-y border-ds-border py-4">
          <span className="text-sm text-gray-400">Montant TTC</span>
          <span className="text-2xl font-semibold text-ink tabular-nums">{euros(facture.total_ttc)}</span>
        </div>

        {payee ? (
          <div className="flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
            <CheckCircle2 size={20} className="text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-medium text-ink">Facture réglée</p>
              <p className="text-sm text-gray-400 mt-0.5">
                {paiementRecu ? "Merci, votre paiement a bien été reçu. Un reçu vous est envoyé par Stripe." : "Aucun paiement n'est attendu."}
              </p>
            </div>
          </div>
        ) : retourEnAttente ? (
          <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
            <AlertCircle size={20} className="text-amber-400 shrink-0 mt-0.5" />
            <p className="text-sm text-gray-300">Votre paiement est en cours de confirmation. Vous pouvez fermer cette page : votre prestataire sera prévenu dès qu'il sera confirmé.</p>
          </div>
        ) : proposee.ok ? (
          <form method="post" action={`/api/regler/${jeton}`}>
            {erreur && MESSAGES_ERREUR[erreur] && (
              <p className="text-sm text-amber-400 mb-3">{MESSAGES_ERREUR[erreur]}</p>
            )}
            <button
              type="submit"
              className="w-full h-11 inline-flex items-center justify-center gap-2 bg-indigo-600 text-on-accent rounded-lg hover:bg-indigo-700 text-sm font-semibold transition-colors"
            >
              <CreditCard size={16} />
              Payer {euros(facture.total_ttc)} par carte
            </button>
            <p className="text-xs text-gray-500 mt-3 text-center">
              Paiement sécurisé par Stripe, versé directement à {vendeur}.
            </p>
          </form>
        ) : (
          <p className="text-sm text-gray-400">
            {proposee.raison === "deja_payee_carte" ? "Un paiement par carte a déjà été reçu pour cette facture." : erreur && MESSAGES_ERREUR[erreur] ? MESSAGES_ERREUR[erreur] : "Le paiement par carte n'est pas proposé pour cette facture. Les modalités de paiement figurent sur la facture."}
          </p>
        )}
      </div>
    </div>
  );
}
