import { redirect } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { dossiersDuCabinet } from "@/lib/cabinet-acces";
import { syntheseDossiers, lireFacturesDossiers } from "@/lib/cabinet-dossiers";
import { calendrierTva } from "@/lib/cabinet-tva-calendrier";
import { euros } from "@/lib/format";
import { Bande, Carte, Vide } from "@/components/tableau-de-bord/Blocs";
import { ETAT_DOSSIER, Pastille, montantSeul } from "@/components/cabinet/Blocs";

export const metadata: Metadata = { title: "Accueil cabinet" };
export const dynamic = "force-dynamic";


/**
 * Accueil de l'espace cabinet (20/11/2026) : un tableau de bord, comme
 * l'accueil de l'app du client. La synthèse en haut, puis les dossiers à
 * traiter et la TVA à déclarer ; la liste complète vit sur /cabinet/dossiers.
 */
export default async function CabinetAccueil() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient();
  const ownerIds = await dossiersDuCabinet(admin, user.id);
  const maintenant = new Date();
  const dossiers = await syntheseDossiers(admin, ownerIds, maintenant);
  const factures = await lireFacturesDossiers(admin, ownerIds, `${maintenant.getFullYear() - 1}-01-01`);
  const calendrier = calendrierTva(dossiers, factures, maintenant);
  const conformite = dossiers.map((d) => ({ id: d.id, nom: d.nom, conformite: d.conformite }));

  const rouges = dossiers.filter((d) => d.niveau === "rouge").length;
  const oranges = dossiers.filter((d) => d.niveau === "orange").length;
  const caMois = dossiers.reduce((s, d) => s + d.caHtMois, 0);
  const moisLibelle = maintenant.toLocaleDateString("fr-FR", { month: "long" });
  const prets = conformite.filter((c) => c.conformite.pret).length;
  const tvaADeclarer = calendrier.filter((l) => l.aDeclarer && l.aDeclarer.tva > 0);
  const tvaTotale = tvaADeclarer.reduce((s, l) => s + (l.aDeclarer?.tva ?? 0), 0);
  const pl = (n: number, mot: string) => `${n} ${mot}${n > 1 ? "s" : ""}`;
  const prioritaires = dossiers.filter((d) => d.niveau !== "vert").slice(0, 5);
  const tvaTriee = [...tvaADeclarer].sort((a, b) => (b.aDeclarer?.tva ?? 0) - (a.aDeclarer?.tva ?? 0)).slice(0, 5);
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

  return (
    <div className="w-full">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="titre-page">Accueil</h1>
          <p className="sous-titre-page">Ce qui demande votre attention dans votre portefeuille, en un coup d&apos;œil.</p>
        </div>
        <Link
          href="/cabinet/inviter"
          className="h-9 inline-flex items-center px-3.5 bg-indigo-600 text-on-accent rounded-lg hover:bg-indigo-700 text-sm font-medium transition-colors whitespace-nowrap"
        >
          Inviter un client
        </Link>
      </div>

      {dossiers.length === 0 ? (
        <div className="carte carte-heros p-8 text-center">
          <p className="text-ink font-semibold mb-1">Aucun dossier rattaché pour l&apos;instant</p>
          <p className="text-gray-400 text-sm max-w-lg mx-auto">
            <Link href="/cabinet/inviter" className="text-indigo-400 hover:text-indigo-300">Invitez un client</Link> : dès
            qu&apos;il saisit votre code dans Deviso, son dossier apparaît ici. Ses factures de vente y seront déjà,
            conformes et horodatées : rien à réclamer ni à ressaisir.
          </p>
        </div>
      ) : (
        <div className="tb-ecran">
          {/* Chiffres clés : la même bande que l'accueil de l'app client (11/12/2026),
              sans l'arrivée animée, réservée à l'Accueil et à l'Activité du client. */}
          <Bande
            fixe
            indicateurs={[
              {
                libelle: "Dossiers suivis",
                valeur: String(dossiers.length),
                lien: "/cabinet/dossiers",
                sous: rouges ? (
                  <span className="text-red-400 font-semibold">
                    {rouges} demande{rouges > 1 ? "nt" : ""} une action
                  </span>
                ) : oranges ? `${oranges} à surveiller` : "aucun dossier bloqué",
              },
              {
                libelle: "TVA à déclarer",
                valeur: montantSeul(tvaTotale),
                unite: "€",
                lien: "/cabinet/tva",
                sous: tvaADeclarer.length ? `${pl(tvaADeclarer.length, "dossier")}, période close` : "rien à déclarer",
              },
              {
                libelle: "Conformité réforme",
                valeur: `${prets} / ${dossiers.length}`,
                unite: prets > 1 ? "prêts" : "prêt",
                lien: "/cabinet/conformite",
                sous: prets === dossiers.length ? (
                  "tous peuvent recevoir"
                ) : (
                  <span className="tb-encre-retard font-semibold">{pl(dossiers.length - prets, "dossier")} à régulariser</span>
                ),
              },
              {
                libelle: `CA HT de ${moisLibelle}`,
                valeur: montantSeul(caMois),
                unite: "€",
                lien: "/cabinet/dossiers",
                sous: "tout le portefeuille",
              },
            ]}
          />

          <div className="tb-grille">
            <Carte
              titre="À traiter en priorité"
              aux={<Link href="/cabinet/dossiers" className="font-medium hover:text-ink">Tout le portefeuille →</Link>}
              className="tb-c7"
            >
              {prioritaires.length === 0 ? (
                <Vide>Tous vos dossiers sont à jour.</Vide>
              ) : (
                <ul className="divide-y divide-ds-border -my-1">
                  {prioritaires.map((d) => {
                    const e = ETAT_DOSSIER[d.niveau];
                    return (
                      <li key={d.id}>
                        <Link href={`/cabinet/${d.id}`} className="flex items-center gap-3 px-2 -mx-2 py-3 rounded-lg hover:bg-ds-elevated/60 transition-colors">
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium text-ink truncate">{d.nom}</span>
                            <span className="flex gap-1 text-[13px] text-gray-400 min-w-0">
                              <span className="truncate">{d.anomalies[0]?.libelle}</span>
                              {d.anomalies.length > 1 && (
                                <span className="shrink-0 text-gray-500">
                                  · et {d.anomalies.length - 1} autre{d.anomalies.length > 2 ? "s" : ""}
                                </span>
                              )}
                            </span>
                          </span>
                          <Pastille ton={e.ton}>{e.libelle}</Pastille>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Carte>

            <Carte
              titre="TVA à déclarer"
              aux={<Link href="/cabinet/tva" className="font-medium hover:text-ink">Calendrier →</Link>}
              className="tb-c5"
            >
              {tvaTriee.length === 0 ? (
                <Vide>Aucune TVA à déclarer sur les périodes closes.</Vide>
              ) : (
                <ul className="divide-y divide-ds-border -my-1">
                  {tvaTriee.map((l) => (
                    <li key={l.id}>
                      <Link href={`/cabinet/${l.id}#tva`} className="flex items-center justify-between gap-3 px-2 -mx-2 py-3 rounded-lg hover:bg-ds-elevated/60 transition-colors">
                        <span className="min-w-0">
                          <span className="block font-medium text-ink truncate">{l.nom}</span>
                          <span className="block text-[13px] text-gray-400">{cap(l.aDeclarer?.libelle ?? "")}</span>
                        </span>
                        <span className="shrink-0 font-semibold text-ink tabular-nums whitespace-nowrap">{euros(l.aDeclarer?.tva ?? 0)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Carte>
          </div>
        </div>
      )}

    </div>
  );
}
