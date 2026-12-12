import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { dossiersDuCabinet } from "@/lib/cabinet-acces";
import { lireJournal, LIBELLE_ACTION } from "@/lib/cabinet-journal";
import { Pastille } from "@/components/cabinet/Blocs";

export const metadata: Metadata = { title: "Journal des accès" };
export const dynamic = "force-dynamic";

// Heure de Paris : le serveur de production tourne en UTC.
const PARIS = "Europe/Paris";
const cleJour = (d: Date) => d.toLocaleDateString("fr-CA", { timeZone: PARIS });
const heure = (d: string) => new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: PARIS });

/** « Aujourd'hui, 11 décembre », « Hier, 10 décembre », « Dimanche 22 novembre » (année si autre). */
function libelleJour(d: Date, maintenant: Date): string {
  const hier = new Date(maintenant.getTime() - 86_400_000);
  const memeAnnee = d.toLocaleDateString("fr-FR", { year: "numeric", timeZone: PARIS }) === maintenant.toLocaleDateString("fr-FR", { year: "numeric", timeZone: PARIS });
  const date = d.toLocaleDateString("fr-FR", { day: "numeric", month: "long", ...(memeAnnee ? {} : { year: "numeric" }), timeZone: PARIS });
  if (cleJour(d) === cleJour(maintenant)) return `Aujourd'hui, ${date}`;
  if (cleJour(d) === cleJour(hier)) return `Hier, ${date}`;
  const jour = d.toLocaleDateString("fr-FR", { weekday: "long", timeZone: PARIS });
  return `${jour.charAt(0).toUpperCase()}${jour.slice(1)} ${date}`;
}

export default async function JournalCabinet() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient();
  // Controle d'acces : on ne travaille que sur le portefeuille du cabinet. Sert
  // aussi a nommer les dossiers cites dans le journal.
  const ownerIds = await dossiersDuCabinet(admin, user.id);
  const [{ data: profils }, entrees] = await Promise.all([
    ownerIds.length
      ? admin.from("profiles").select("id, company_name, full_name").in("id", ownerIds)
      : Promise.resolve({ data: [] as { id: string; company_name: string | null; full_name: string | null }[] }),
    lireJournal(admin, user.id),
  ]);

  const nom = (id: string | null) => {
    if (!id) return "Tout le portefeuille";
    const p = (profils ?? []).find((x) => x.id === id);
    return p?.company_name || p?.full_name || "Dossier retiré";
  };

  // Rangé par jour (11/12/2026) : la date complète n'est plus répétée sur
  // chaque ligne, et un export (sortie de données) se distingue d'une
  // consultation au premier coup d'œil.
  const maintenant = new Date();
  const jours: { cle: string; libelle: string; lignes: typeof entrees }[] = [];
  for (const e of entrees) {
    const d = new Date(e.created_at);
    const cle = cleJour(d);
    const dernier = jours[jours.length - 1];
    if (dernier?.cle === cle) dernier.lignes.push(e);
    else jours.push({ cle, libelle: libelleJour(d, maintenant), lignes: [e] });
  }

  return (
    <div className="w-full">
      <div className="mb-6">
        <h1 className="titre-page">Journal des accès et exports</h1>
        <p className="sous-titre-page">
          Chaque consultation de dossier et chaque export de votre cabinet est tracé ici. Vous seul y avez accès.
        </p>
      </div>

      {entrees.length === 0 ? (
        <div className="carte p-8 text-center">
          <p className="text-ink font-semibold mb-1">Aucune activité pour l&apos;instant</p>
          <p className="text-gray-500 text-sm">Les consultations et exports apparaîtront ici au fil de l&apos;eau.</p>
        </div>
      ) : (
        <div className="carte overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="entete-tableau border-b border-ds-border">
                  <th className="px-4 py-2.5 w-20">Heure</th>
                  <th className="px-4 py-2.5">Action</th>
                  <th className="px-4 py-2.5">Dossier</th>
                  <th className="px-4 py-2.5">Détail</th>
                </tr>
              </thead>
              {jours.map((j) => (
                <tbody key={j.cle}>
                  <tr className="border-b border-ds-border bg-ds-elevated/50">
                    <th colSpan={4} scope="colgroup" className="px-4 pt-3 pb-2 text-left text-[13px] font-semibold text-gray-200">
                      {j.libelle}
                    </th>
                  </tr>
                  {j.lignes.map((e) => (
                    <tr key={e.id} className="border-b border-ds-border hover:bg-ds-elevated/40 transition-colors">
                      <td className="px-4 py-2 text-gray-400 tabular-nums whitespace-nowrap">{heure(e.created_at)}</td>
                      <td className="px-4 py-2">
                        <Pastille ton={e.action === "consultation" ? "gris" : "vert"} point={false}>
                          {LIBELLE_ACTION[e.action]}
                        </Pastille>
                      </td>
                      <td className="px-4 py-2 text-gray-200 whitespace-nowrap">{nom(e.client_id)}</td>
                      <td className="px-4 py-2 text-gray-500 tabular-nums whitespace-nowrap">{e.details ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
