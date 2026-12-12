"use client";

import { useRouter } from "next/navigation";
import { euros } from "@/lib/format";
import { tonMontant } from "@/components/cabinet/Blocs";

// Forme locale : composant envoye au navigateur, aucun import du code serveur
// cabinet (check:cabinet, regle 7).
type Periodicite = "monthly" | "quarterly" | "simplified";
type Periode = { cle: string; libelle: string; base_ht: number; tva: number } | null;
type Ligne = {
  id: string;
  nom: string;
  periodicite: Periodicite | null;
  franchise: boolean;
  aDeclarer: Periode;
  enCours: Periode;
};

const LIBELLE: Record<Periodicite, string> = {
  monthly: "Mensuelle",
  quarterly: "Trimestrielle",
  simplified: "Annuelle (supprimée en 2027)",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Calendrier TVA du portefeuille : par dossier assujetti, la TVA de la derniere
 * periode close (prete a declarer) et celle qui s'accumule sur la periode en
 * cours. Les dossiers en franchise n'ont rien a declarer.
 */
export function CabinetCalendrierTva({ lignes }: { lignes: Ligne[] }) {
  const router = useRouter();
  const assujettis = lignes.filter((l) => !l.franchise);
  const franchises = lignes.filter((l) => l.franchise);
  // Totaux : seulement les dossiers dont l'échéance est calculée (périodicité connue).
  const calcules = assujettis.filter((l) => l.periodicite);
  const totalADeclarer = calcules.reduce((s, l) => s + (l.aDeclarer?.tva ?? 0), 0);
  const totalEnCours = calcules.reduce((s, l) => s + (l.enCours?.tva ?? 0), 0);

  if (assujettis.length === 0) {
    return (
      <div className="carte p-4 mb-6">
        <h2 className="text-ink font-semibold mb-1">TVA à déclarer</h2>
        <p className="text-sm text-gray-500">
          Aucun dossier assujetti à la TVA dans votre portefeuille : rien à déclarer
          {franchises.length > 0 ? ` (${franchises.length} dossier${franchises.length > 1 ? "s" : ""} en franchise en base).` : "."}
        </p>
      </div>
    );
  }

  return (
    // Le titre et l'explication sont portés par la page (11/12/2026 : le cadre
    // les répétait presque mot pour mot).
    <div className="carte mb-6 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="entete-tableau border-b border-ds-border">
              <th className="px-4 py-2.5 font-semibold">Dossier</th>
              <th className="px-4 py-2.5 font-semibold">Périodicité</th>
              <th className="px-4 py-2.5 font-semibold">Période à déclarer</th>
              <th className="px-4 py-2.5 font-semibold text-right">TVA à déclarer</th>
              <th className="px-4 py-2.5 font-semibold">Période en cours</th>
              <th className="px-4 py-2.5 font-semibold text-right">TVA en cours</th>
            </tr>
          </thead>
          <tbody>
            {assujettis.map((l) => (
              <tr
                key={l.id}
                onClick={() => router.push(`/cabinet/${l.id}`)}
                className="border-b border-ds-border last:border-0 cursor-pointer hover:bg-ds-elevated transition-colors"
              >
                <td className="px-4 py-2 text-ink font-medium whitespace-nowrap">{l.nom}</td>
                <td className="px-4 py-2 text-gray-400 whitespace-nowrap">{l.periodicite ? LIBELLE[l.periodicite] : "À renseigner"}</td>
                {l.periodicite ? (
                  <>
                    <td className="px-4 py-2 text-gray-300 whitespace-nowrap">{cap(l.aDeclarer?.libelle ?? "")}</td>
                    <td className={`px-4 py-2 text-right font-semibold tabular-nums whitespace-nowrap ${tonMontant(l.aDeclarer?.tva ?? 0, "text-ink")}`}>{euros(l.aDeclarer?.tva ?? 0)}</td>
                    <td className="px-4 py-2 text-gray-400 whitespace-nowrap">{cap(l.enCours?.libelle ?? "")}</td>
                    <td className={`px-4 py-2 text-right tabular-nums whitespace-nowrap ${tonMontant(l.enCours?.tva ?? 0, "text-gray-300")}`}>{euros(l.enCours?.tva ?? 0)}</td>
                  </>
                ) : (
                  <td className="px-4 py-2 text-amber-400" colSpan={4}>
                    Renseignez la périodicité de TVA dans le profil du client pour calculer l&apos;échéance.
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          {calcules.length > 1 && (
            <tfoot>
              <tr className="border-t-2 border-gray-500 bg-ds-elevated/60 font-semibold text-ink">
                <td className="px-4 py-2.5" colSpan={3}>Total du portefeuille</td>
                <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap">{euros(totalADeclarer)}</td>
                <td />
                <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap">{euros(totalEnCours)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {franchises.length > 0 && (
        <div className="px-4 py-3 border-t border-ds-border text-[13px] text-gray-400">
          {franchises.length} dossier{franchises.length > 1 ? "s" : ""} en franchise en base : rien à déclarer.
        </div>
      )}
    </div>
  );
}
