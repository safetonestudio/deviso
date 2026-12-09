"use client";

import { useEffect, useState } from "react";
import { CreditCard, Copy, Ban, RotateCcw } from "lucide-react";
import { BoutonListe, Retour } from "@/components/document/PageDocument";
import { euros, dateLongue } from "@/lib/format";

type Paiement = {
  id: string; montant: number; frais: number | null; net: number | null; paye_le: string;
  disponible_le: string | null; verse_le: string | null; rembourse_montant: number;
  rembourse_le: string | null; litige_le: string | null;
};
type Etat = {
  compte_actif: boolean; carte_retiree: boolean; proposee: boolean; raison: string | null;
  lien: string | null; paiements: Paiement[];
};

const RAISONS: Record<string, string> = {
  pas_envoyee: "La carte sera proposée au client une fois la facture envoyée.",
  au_dela_du_plafond: "Montant au-delà de votre plafond de paiement par carte (onglet Paiements).",
  carte_desactivee: "Le paiement par carte est désactivé dans l'onglet Paiements.",
  montant_nul: "Montant trop faible pour un paiement par carte.",
};

/**
 * Page d'une facture : ce que la carte a donné (paiement, frais, versement,
 * remboursement, contestation) et, tant qu'elle est due, le lien de paiement
 * par carte et le choix de la retirer de cette facture.
 *
 * `peutModifier` = droit « envoyer une facture » (même règle que la route).
 * Rafraîchit quand `statut` change (facture marquée payée, envoyée…).
 */
export function FactureCarte({ invoiceId, statut, peutModifier }: { invoiceId: string; statut: string; peutModifier: boolean }) {
  const [etat, setEtat] = useState<Etat | null>(null);
  const [message, setMessage] = useState<{ ton: "succes" | "attention"; texte: string } | null>(null);
  const [envoi, setEnvoi] = useState(false);

  useEffect(() => {
    let vivant = true;
    fetch(`/api/invoices/${invoiceId}/carte`).then(async (r) => {
      if (r.ok && vivant) setEtat(await r.json());
    });
    return () => { vivant = false; };
  }, [invoiceId, statut]);

  async function basculer(carte_retiree: boolean) {
    setEnvoi(true);
    setMessage(null);
    const r = await fetch(`/api/invoices/${invoiceId}/carte`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ carte_retiree }),
    });
    setEnvoi(false);
    if (!r.ok) {
      setMessage({ ton: "attention", texte: "Le réglage n'a pas été enregistré." });
      return;
    }
    const recharge = await fetch(`/api/invoices/${invoiceId}/carte`);
    if (recharge.ok) setEtat(await recharge.json());
  }

  async function copier() {
    if (!etat?.lien) return;
    try { await navigator.clipboard.writeText(etat.lien); } catch { /* le lien reste affiché */ }
    setMessage({ ton: "succes", texte: `Lien copié : ${etat.lien}. Quand le client paie, la facture passe à « payée » toute seule.` });
  }

  if (!etat) return null;

  return (
    <>
      {etat.paiements.map((p) => (
        <Retour key={p.id} ton={p.rembourse_montant > 0 || p.litige_le ? "attention" : "succes"}>
          <p className="font-medium">Payée par carte le {dateLongue(p.paye_le)} : {euros(p.montant)}</p>
          {p.frais !== null && (
            <p className="text-xs mt-1 opacity-90">Frais Stripe {euros(p.frais)}, reçu {euros(p.net ?? p.montant - p.frais)}.</p>
          )}
          <p className="text-xs mt-0.5 opacity-90">
            {p.verse_le
              ? `Versé sur votre banque le ${dateLongue(p.verse_le)}.`
              : p.disponible_le
                ? `Disponible chez Stripe le ${dateLongue(p.disponible_le)}, puis versé sur votre banque.`
                : "Versement sur votre banque à venir."}
          </p>
          {p.rembourse_montant > 0 && (
            <p className="text-xs mt-1">Remboursé : {euros(p.rembourse_montant)}. Pour annuler la facture, établissez un avoir.</p>
          )}
          {p.litige_le && <p className="text-xs mt-1">Le client conteste ce paiement : répondez depuis votre tableau de bord Stripe.</p>}
        </Retour>
      ))}

      {etat.compte_actif && statut !== "paid" && statut !== "cancelled" && (
        etat.proposee ? (
          <>
            <BoutonListe icone={Copy} onClick={copier}>Copier le lien de paiement par carte</BoutonListe>
            {peutModifier && (
              <BoutonListe icone={Ban} onClick={() => basculer(true)} disabled={envoi}>Ne pas proposer la carte sur cette facture</BoutonListe>
            )}
          </>
        ) : etat.carte_retiree ? (
          peutModifier && (
            <BoutonListe icone={RotateCcw} onClick={() => basculer(false)} disabled={envoi}>Proposer à nouveau la carte</BoutonListe>
          )
        ) : etat.raison && RAISONS[etat.raison] ? (
          <p className="text-xs text-gray-500 px-3 py-1 flex items-start gap-2">
            <CreditCard size={14} className="shrink-0 mt-0.5" />
            {RAISONS[etat.raison]}
          </p>
        ) : null
      )}
      {message && <Retour ton={message.ton}>{message.texte}</Retour>}
    </>
  );
}
