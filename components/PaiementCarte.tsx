"use client";

import { useEffect, useState } from "react";
import { CreditCard, CheckCircle2, AlertTriangle, ExternalLink } from "lucide-react";
import { fraisEstimes } from "@/lib/paiement-carte-tarif";

type Etat = {
  compte: {
    actif: boolean;
    versements: boolean;
    inscription_finie: boolean;
    carte_active: boolean;
    carte_plafond: number | null;
  } | null;
  test: boolean;
};

const euros = (n: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(n);
const EXEMPLES = [100, 500, 1000];

/**
 * Onglet Paiements, section « Paiement par carte » (Stripe Connect).
 *
 * L'utilisateur ouvre SON compte Stripe ; ses clients paient la facture par
 * carte, l'argent va sur ce compte, la facture passe à « payée » seule. Les
 * frais sont annoncés en euros avant l'activation (décision du 09/12/2026).
 */
export function PaiementCarte() {
  const [retour, setRetour] = useState<string | null>(null);
  const [etat, setEtat] = useState<Etat | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [plafond, setPlafond] = useState("");
  const [enregistre, setEnregistre] = useState(false);

  async function charger() {
    const r = await fetch("/api/stripe-connect/reglages");
    if (!r.ok) return;
    const d: Etat = await r.json();
    setEtat(d);
    setPlafond(d.compte?.carte_plafond != null ? String(d.compte.carte_plafond) : "");
  }
  useEffect(() => {
    setRetour(new URLSearchParams(window.location.search).get("carte"));
    charger();
  }, []);

  async function activer() {
    setEnvoi(true);
    setErreur(null);
    const r = await fetch("/api/stripe-connect/activer", { method: "POST" });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.url) {
      window.location.href = d.url;
      return;
    }
    setErreur(d.message || "L'activation n'a pas abouti. Réessayez dans un moment.");
    setEnvoi(false);
  }

  async function regler(maj: { carte_active?: boolean; carte_plafond?: number | null }) {
    setErreur(null);
    setEnregistre(false);
    const r = await fetch("/api/stripe-connect/reglages", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(maj),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setErreur(d.message || "Le réglage n'a pas été enregistré.");
      return;
    }
    setEtat((e) => (e && e.compte ? { ...e, compte: { ...e.compte, ...d } } : e));
    setPlafond(d.carte_plafond != null ? String(d.carte_plafond) : "");
    setEnregistre(true);
  }

  if (!etat) return null;
  const c = etat.compte;

  return (
    <section className="carte p-5 mb-5" id="paiement-carte">
      <div className="flex items-center gap-2 mb-3">
        <CreditCard size={16} className="text-emerald-400" />
        <h2 className="font-semibold text-ink">Paiement par carte</h2>
        {etat.test && <span className="text-xs text-amber-400 border border-amber-500/30 rounded-sm px-1.5">mode test</span>}
      </div>

      {!c ? (
        <>
          <p className="text-sm text-gray-400 leading-relaxed">
            Vos clients règlent la facture par carte en un clic, depuis le courriel. L&apos;argent arrive sur votre compte Stripe puis
            sur votre banque, et la facture passe à « payée » toute seule, à la date du paiement. Deviso ne prend aucune commission.
          </p>
          <div className="mt-4 rounded-xl border border-ds-border p-4">
            <p className="text-sm font-medium text-ink mb-2">Frais de Stripe, retenus sur ce que vous recevez</p>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-gray-500 text-xs">
                  <th className="text-left font-normal pb-1">Facture</th>
                  <th className="text-right font-normal pb-1">Carte de particulier</th>
                  <th className="text-right font-normal pb-1">Carte professionnelle</th>
                </tr>
              </thead>
              <tbody className="text-gray-300 tabular-nums">
                {EXEMPLES.map((m) => (
                  <tr key={m}>
                    <td className="py-0.5">{euros(m)}</td>
                    <td className="text-right">{euros(fraisEstimes(m, "particulier"))}</td>
                    <td className="text-right">{euros(fraisEstimes(m, "professionnelle"))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-gray-500 mt-2">
              Tarif Stripe : 1,5 % + 0,25 € (carte européenne de particulier), 2,8 % + 0,25 € (carte professionnelle). La loi interdit
              de faire payer ces frais au client ; le virement reste toujours proposé à côté.
            </p>
          </div>
          <button
            onClick={activer}
            disabled={envoi}
            className="mt-4 h-10 inline-flex items-center justify-center px-4 bg-indigo-600 text-on-accent rounded-lg hover:bg-indigo-700 text-sm font-semibold transition-colors disabled:opacity-60"
          >
            {envoi ? "Ouverture de Stripe…" : "Activer le paiement par carte"}
          </button>
          <p className="text-xs text-gray-500 mt-2">Stripe vous demandera votre identité, votre SIREN et votre IBAN. Comptez cinq minutes.</p>
        </>
      ) : !c.actif ? (
        <>
          <div className="flex items-start gap-2 text-sm text-amber-300">
            <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
            <p>
              {c.inscription_finie
                ? "Stripe vérifie encore vos informations. La carte sera proposée à vos clients dès que ce sera fait."
                : "Votre inscription chez Stripe n'est pas terminée."}
            </p>
          </div>
          {!c.inscription_finie && (
            <button
              onClick={activer}
              disabled={envoi}
              className="mt-4 h-10 inline-flex items-center justify-center px-4 bg-indigo-600 text-on-accent rounded-lg hover:bg-indigo-700 text-sm font-semibold transition-colors disabled:opacity-60"
            >
              {envoi ? "Ouverture de Stripe…" : "Terminer l'inscription chez Stripe"}
            </button>
          )}
        </>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-sm text-emerald-300">
            <CheckCircle2 size={16} className="text-emerald-400" />
            <span>Compte Stripe prêt{c.versements ? "" : " (versements vers votre banque pas encore activés)"}.</span>
          </div>
          <label className="flex items-center gap-3 text-sm text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={c.carte_active}
              onChange={(e) => regler({ carte_active: e.target.checked })}
              className="w-4 h-4 accent-indigo-600"
            />
            Proposer le paiement par carte sur mes factures
          </label>
          <div>
            <label htmlFor="plafond-carte" className="block text-sm text-gray-400 mb-1">
              Ne pas proposer la carte au-delà de (TTC, facultatif)
            </label>
            <div className="flex gap-2">
              <input
                id="plafond-carte"
                inputMode="decimal"
                value={plafond}
                onChange={(e) => setPlafond(e.target.value)}
                placeholder="Sans plafond"
                className="w-40 bg-ds-bg border border-ds-border text-ink placeholder:text-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-hidden focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30"
              />
              <button
                onClick={() => regler({ carte_plafond: plafond.trim() === "" ? null : Number(plafond.replace(",", ".")) })}
                className="h-10 px-4 rounded-lg border border-ds-border text-sm text-ink hover:bg-ds-elevated"
              >
                Enregistrer
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-1">Utile entre entreprises : les cartes professionnelles coûtent 2,8 %.</p>
          </div>
          <a
            href={etat.test ? "https://dashboard.stripe.com/test/payments" : "https://dashboard.stripe.com/payments"}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-sm text-indigo-400 hover:underline"
          >
            Mon tableau de bord Stripe (paiements, remboursements, versements) <ExternalLink size={13} />
          </a>
          {enregistre && <p className="text-xs text-emerald-400">Enregistré.</p>}
        </div>
      )}
      {retour === "erreur" && !erreur && <p className="text-sm text-amber-400 mt-3">L&apos;inscription chez Stripe n&apos;a pas pu reprendre. Réessayez.</p>}
      {erreur && <p className="text-sm text-amber-400 mt-3">{erreur}</p>}
    </section>
  );
}
