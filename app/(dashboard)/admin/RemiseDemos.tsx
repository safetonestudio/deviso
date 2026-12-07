"use client";

import { useState } from "react";

const CIBLES = [
  {
    cible: "atelier",
    titre: "Atelier Lumière",
    texte: "Douze mois de factures jusqu'à aujourd'hui, six devis. Les restes des tests Super PDP sont effacés ; le raccordement au bac à sable n'est pas touché.",
  },
  {
    cible: "cabinet",
    titre: "Cabinet de démonstration",
    texte: "Boulangerie Durand en vert, Studio Lumen en orange, Ferrand Rénovation en rouge, un code d'invitation et un signalement, datés d'aujourd'hui.",
  },
] as const;

/**
 * Remise à neuf des comptes de démonstration avant un rendez-vous. Écrase
 * leurs factures et devis : une confirmation est demandée.
 */
export function RemiseDemos() {
  const [enCours, setEnCours] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; texte: string } | null>(null);

  async function remettre(cible: string, titre: string) {
    if (!window.confirm(`Remettre ${titre} à neuf ? Ses factures et devis actuels seront remplacés.`)) return;
    setEnCours(cible);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/demo-comptes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cible }),
      });
      const json = await res.json().catch(() => ({}));
      setMessage(res.ok ? { ok: true, texte: json.message } : { ok: false, texte: json.error ?? `Erreur ${res.status}` });
    } catch {
      setMessage({ ok: false, texte: "Connexion impossible." });
    } finally {
      setEnCours(null);
    }
  }

  return (
    <section className="carte p-4 mb-6">
      <h2 className="text-base font-semibold text-ink">Comptes de démonstration</h2>
      <p className="text-sm text-gray-400 mt-1">
        À remettre à neuf avant un rendez-vous : les dates repartent d&apos;aujourd&apos;hui. Rien n&apos;est envoyé à la plateforme, à Chorus Pro ni par courriel.
      </p>
      <div className="grid sm:grid-cols-2 gap-3 mt-4">
        {CIBLES.map((c) => (
          <div key={c.cible} className="rounded-lg border border-ds-border p-4 flex flex-col gap-3">
            <div>
              <p className="font-medium text-ink">{c.titre}</p>
              <p className="text-sm text-gray-400 mt-1">{c.texte}</p>
            </div>
            <button
              type="button"
              disabled={enCours !== null}
              onClick={() => remettre(c.cible, c.titre)}
              className="self-start h-10 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-on-accent text-[14px] font-semibold disabled:opacity-60"
            >
              {enCours === c.cible ? "Remise à neuf…" : "Remettre à neuf"}
            </button>
          </div>
        ))}
      </div>
      {message && (
        <p role="status" className={`text-sm mt-3 ${message.ok ? "text-emerald-400" : "text-red-400"}`}>
          {message.texte}
        </p>
      )}
    </section>
  );
}
