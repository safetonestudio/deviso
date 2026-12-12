import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { estComptableDe } from "@/lib/cabinet-acces";
import { journaliser } from "@/lib/cabinet-journal";
import { signalementsDuDossier } from "@/lib/cabinet-signalements";
import { CabinetSignalements } from "@/components/CabinetSignalements";
import {
  syntheseDossiers,
  lireFacturesDossiers,
  tvaParTaux,
  tvaExigibleParTaux,
  estEmise,
  signe,
  type FactureCabinet,
} from "@/lib/cabinet-dossiers";
import { estAvoir } from "@/lib/exports-comptables";
import { formatDuLogiciel, logicielParId } from "@/lib/logiciels-comptables";
import { libelleStatut } from "@/lib/superpdp-statuts";
import { Check, TriangleAlert } from "lucide-react";
import { Bande } from "@/components/tableau-de-bord/Blocs";
import { Pastille, montantSeul, tonMontant, type Ton } from "@/components/cabinet/Blocs";
import { ListeATraiter } from "@/components/cabinet/ListeATraiter";
import { OngletsDossier } from "@/components/cabinet/OngletsDossier";
import { euros } from "@/lib/format";

export const metadata: Metadata = { title: "Dossier client" };
export const dynamic = "force-dynamic";

const pct = (t: number) => `${String(t).replace(".", ",")} %`;
const dateFr = (d: string) => new Date(d).toLocaleDateString("fr-FR");

const STATUT: Record<string, string> = {
  draft: "Brouillon",
  sent: "Émise",
  paid: "Payée",
  cancelled: "Annulée",
};

// Libelle officiel du cycle de vie (lib/superpdp-statuts.ts) : une facture
// refusee ou rejetee ne doit jamais apparaitre comme « transmise ».
function plateforme(f: FactureCabinet): { texte: string; ton: Ton } | null {
  if (!estEmise(f)) return null;
  if (f.superpdp_error) return { texte: "Erreur de transmission", ton: "rouge" };
  const st = libelleStatut(f.superpdp_status);
  if (!st) {
    // Code hors table : affiche brut plutot que sous un libelle invente.
    return { texte: f.superpdp_status || "Non transmise", ton: "gris" };
  }
  const ton: Ton = st.ton === "attention" ? (st.cloture ? "rouge" : "orange") : st.ton === "bien" ? "vert" : "gris";
  return { texte: st.texte, ton };
}

export default async function FicheClient({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ annee?: string }>;
}) {
  const { id } = await params;
  const { annee: anneeParam } = await searchParams;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient();
  // Un dossier hors portefeuille n'existe pas, vu du cabinet.
  if (!(await estComptableDe(admin, user.id, id))) notFound();

  // Trace l'acces au dossier (best-effort, ne bloque jamais l'affichage).
  await journaliser(admin, user.id, "consultation", id);

  const maintenant = new Date();
  const anneeCourante = maintenant.getFullYear();
  const annee = /^\d{4}$/.test(anneeParam ?? "") ? Number(anneeParam) : anneeCourante;

  const [[synthese], toutes] = await Promise.all([
    syntheseDossiers(admin, [id], maintenant),
    // On lit aussi l'annee precedente : elle sert a la comparaison N-1.
    lireFacturesDossiers(admin, [id], `${annee - 1}-01-01`),
  ]);
  const factures = toutes.filter((f) => f.issue_date.startsWith(String(annee)));
  const emises = factures.filter(estEmise);

  // Comparaison N-1 sur une base comparable : pour l'annee en cours, on arrete
  // les deux periodes a la meme date du calendrier (year-to-date), sinon on
  // compare deux annees pleines. Sans cela, le « YTD » de cette annee serait
  // compare a une annee complete et afficherait toujours une baisse.
  const finPeriode = annee === anneeCourante ? maintenant.toISOString().slice(5, 10) : "12-31";
  const totauxPeriode = (an: number) => {
    const em = toutes.filter(
      (f) => estEmise(f) && f.issue_date >= `${an}-01-01` && f.issue_date <= `${an}-${finPeriode}`,
    );
    return {
      caHt: Math.round(em.reduce((s, f) => s + signe(f) * Number(f.total_ht ?? 0), 0) * 100) / 100,
      tva: Math.round(tvaParTaux(em).reduce((s, t) => s + t.tva, 0) * 100) / 100,
      nb: em.filter((f) => !estAvoir(f)).length,
    };
  };
  const nActuel = totauxPeriode(annee);
  const nPrecedent = totauxPeriode(annee - 1);

  const signalements = await signalementsDuDossier(admin, user.id, id);

  const caHt = Math.round(emises.reduce((s, f) => s + signe(f) * Number(f.total_ht ?? 0), 0) * 100) / 100;
  const nbAvoirs = emises.filter((f) => estAvoir(f)).length;
  const tvaAn = tvaParTaux(factures);
  const tvaTotale = Math.round(tvaAn.reduce((s, t) => s + t.tva, 0) * 100) / 100;

  // TVA exigible mois par mois, le plus recent en tete : c'est la base de la
  // declaration du mois (ou du trimestre, en additionnant trois lignes). Les
  // prestations comptent au mois de leur paiement, d'ou la lecture sur
  // `toutes` (une facture de l'an dernier payee cette annee compte ici).
  const moisMax = annee === anneeCourante ? maintenant.getMonth() + 1 : 12;
  // Colonnes : tous les taux du tableau, y compris celui d'une prestation de
  // l'an dernier payée cette année (sinon la somme des colonnes ne fait pas le total).
  const lignesTva = Array.from({ length: moisMax }, (_, i) => {
    const prefixe = `${annee}-${String(i + 1).padStart(2, "0")}`;
    const finMois = new Date(Date.UTC(annee, i + 1, 0)).toISOString().slice(0, 10);
    const parTaux = tvaExigibleParTaux(toutes, `${prefixe}-01`, finMois);
    return {
      mois: new Date(annee, i, 1).toLocaleDateString("fr-FR", { month: "long" }),
      base: parTaux.reduce((s, t) => s + t.base_ht, 0),
      tva: parTaux.reduce((s, t) => s + t.tva, 0),
      parTaux,
    };
  }).reverse();
  const taux = [...new Set([...tvaAn, ...lignesTva.flatMap((l) => l.parTaux)].map((t) => t.taux))].sort((a, b) => b - a);

  // Format des écritures : celui du logiciel choisi dans les paramètres du cabinet.
  const { data: prefs } = await supabase.from("profiles").select("logiciel_comptable").eq("id", user.id).maybeSingle();
  const formatEcritures = formatDuLogiciel(prefs?.logiciel_comptable);
  const logiciel = logicielParId(prefs?.logiciel_comptable);
  const exportUrl = (format: "fec" | "quadra" | "csv") => `/api/cabinet/export?format=${format}&year=${annee}&clients=${id}`;
  // Chiffres clés : un grand chiffre par case, le détail en dessous (11/12/2026 :
  // « 26 · 15480,00€ » collait deux nombres, et le « € » partait seul à la ligne
  // sur téléphone). Même bande que l'accueil de l'app client, sans animation.
  const nbFactures = emises.filter((f) => !estAvoir(f)).length;
  const periode = annee === anneeCourante ? "depuis le 1er janvier" : "année complète";
  const tuiles = [
    { libelle: `CA HT ${annee}`, valeur: montantSeul(caHt), unite: "€", sous: periode },
    { libelle: `TVA collectée ${annee}`, valeur: montantSeul(tvaTotale), unite: "€", sous: "avoirs déduits" },
    {
      libelle: `Factures émises ${annee}`,
      valeur: String(nbFactures),
      sous: nbAvoirs ? `et ${nbAvoirs} avoir${nbAvoirs > 1 ? "s" : ""}` : "aucun avoir",
    },
    synthese.impayes.nb
      ? {
          libelle: "Impayés échus",
          valeur: montantSeul(synthese.impayes.montant),
          unite: "€",
          sous: (
            <span className="tb-encre-retard font-semibold">
              {synthese.impayes.nb} facture{synthese.impayes.nb > 1 ? "s" : ""} à relancer
            </span>
          ),
        }
      : { libelle: "Impayés échus", valeur: "Aucun", sous: "rien d'échu" },
  ];

  // Conformité : le libellé dit l'état réel (avant, « SIRET valide » s'affichait
  // en orange pour dire qu'il ne l'était pas).
  const pointsConformite = [
    { ok: synthese.conformite.raccordePA, oui: "Raccordé à une plateforme agréée", non: "Non raccordé à une plateforme agréée" },
    { ok: synthese.conformite.joignableAnnuaire, oui: "Peut recevoir des factures (annuaire)", non: "Ne peut pas recevoir de factures (annuaire)" },
    { ok: synthese.conformite.siretValide, oui: "SIRET valide", non: synthese.siret ? "SIRET invalide" : "SIRET manquant" },
    { ok: synthese.conformite.tvaConforme, oui: "Régime et n° de TVA cohérents", non: "Régime ou n° de TVA incohérent" },
    { ok: true, oui: "Émet au format Factur-X", non: "" },
  ];

  // Totaux de pied de tableau : TVA de l'année, factures émises (avoirs déduits).
  const totalTva = {
    base: lignesTva.reduce((s, l) => s + l.base, 0),
    tva: lignesTva.reduce((s, l) => s + l.tva, 0),
    parTaux: (t: number) => lignesTva.reduce((s, l) => s + (l.parTaux.find((x) => x.taux === t)?.tva ?? 0), 0),
  };
  const totalFactures = {
    ht: emises.reduce((s, f) => s + signe(f) * Number(f.total_ht ?? 0), 0),
    ttc: emises.reduce((s, f) => s + signe(f) * Number(f.total_ttc ?? 0), 0),
  };
  const cellule = "px-4 py-2 text-right tabular-nums whitespace-nowrap";

  const comparaisons = [
    { label: "CA HT", actuel: nActuel.caHt, precedent: nPrecedent.caHt, fmt: euros },
    { label: "TVA collectée", actuel: nActuel.tva, precedent: nPrecedent.tva, fmt: euros },
    { label: "Factures émises", actuel: nActuel.nb, precedent: nPrecedent.nb, fmt: (n: number) => String(n) },
  ];
  const evolution = (actuel: number, precedent: number): { texte: string; ton: string } | null => {
    if (!precedent) return actuel ? { texte: "nouveau", ton: "text-gray-500" } : null;
    const pct = Math.round(((actuel - precedent) / Math.abs(precedent)) * 100);
    return { texte: `${pct > 0 ? "+" : ""}${pct} %`, ton: pct > 0 ? "text-emerald-400" : pct < 0 ? "text-amber-400" : "text-gray-500" };
  };

  return (
    <div className="w-full">
      <Link href="/cabinet/dossiers" className="text-sm text-gray-400 hover:text-ink transition-colors">
        ← Portefeuille
      </Link>

      <div className="mt-3 mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="titre-page truncate">{synthese.nom}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {synthese.siret && <span className="text-[13px] text-gray-400 tabular-nums">SIRET {synthese.siret}</span>}
            {synthese.raccorde ? (
              <Pastille ton="vert">Raccordé à une plateforme agréée</Pastille>
            ) : (
              <Pastille ton="rouge">Non raccordé</Pastille>
            )}
          </div>
        </div>
        {/* Année et exports sur une seule ligne compacte, aussi sur téléphone. */}
        <div className="flex flex-wrap items-center gap-2">
          <nav className="tb-seg" aria-label="Exercice">
            {[anneeCourante, anneeCourante - 1].map((a) => (
              <Link key={a} href={`/cabinet/${id}?annee=${a}`} aria-current={a === annee ? "true" : undefined} className="tabular-nums">
                {a}
              </Link>
            ))}
          </nav>
          <a
            href={exportUrl(formatEcritures)}
            title={logiciel ? `Exporter pour ${logiciel.nom}` : "Exporter le FEC"}
            className="h-10 inline-flex items-center px-3.5 bg-indigo-600 text-on-accent rounded-lg hover:bg-indigo-700 text-sm font-medium transition-colors whitespace-nowrap"
          >
            {/* Sur téléphone, libellé court pour garder l'année et les exports sur une ligne. */}
            <span className="sm:hidden">Exporter {annee}</span>
            <span className="hidden sm:inline">
              {logiciel ? `Exporter pour ${logiciel.nom.split(" (")[0]}` : "Exporter le FEC"} {annee}
            </span>
          </a>
          <a
            href={exportUrl("csv")}
            className="h-10 inline-flex items-center px-3.5 border border-ds-border text-gray-300 rounded-lg hover:bg-ink/5 hover:text-ink text-sm font-medium transition-colors whitespace-nowrap"
          >
            CSV
          </a>
        </div>
      </div>

      <div className="tb-ecran mb-6">
        <Bande indicateurs={tuiles} fixe />
      </div>

      <OngletsDossier
        onglets={[
          {
            id: "a-traiter",
            libelle: "À traiter",
            compteur: synthese.anomalies.length,
            alerte: true,
            contenu: (
              <>
                <section className="carte p-4 mb-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-ds-border">
                    <h2 className="text-[14.5px] font-semibold text-ink">Conformité à la réforme</h2>
                    {synthese.conformite.pret ? <Pastille ton="vert">Prêt</Pastille> : <Pastille ton="orange">À régulariser</Pastille>}
                  </div>
                  <ul className="grid grid-cols-1 sm:grid-cols-2 gap-y-2 gap-x-6 text-sm">
                    {pointsConformite.map((c) => (
                      <li key={c.oui} className="flex items-start gap-2.5">
                        <span
                          className={`mt-px w-[18px] h-[18px] rounded-full shrink-0 inline-flex items-center justify-center ${
                            c.ok ? "bg-emerald-500/12 text-emerald-400" : "bg-amber-500/12 text-amber-400"
                          }`}
                          aria-hidden="true"
                        >
                          {c.ok ? <Check size={11} strokeWidth={3} /> : <TriangleAlert size={11} strokeWidth={2.5} />}
                        </span>
                        <span className={c.ok ? "text-gray-300" : "text-amber-400 font-medium"}>
                          {c.ok ? c.oui : c.non}
                          <span className="sr-only">{c.ok ? " : conforme" : " : à régulariser"}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
                {synthese.anomalies.length > 0 ? (
                  <ListeATraiter clientId={id} anomalies={synthese.anomalies} />
                ) : (
                  <p className="carte p-4 text-sm text-gray-400">Aucun point à traiter sur ce dossier.</p>
                )}
              </>
            ),
          },
          {
            id: "messages",
            libelle: "Messages au client",
            compteur: signalements.length,
            contenu: <CabinetSignalements clientId={id} initiaux={signalements} />,
          },
          {
            id: "tva",
            libelle: "TVA par mois",
            contenu: (
              <div className="carte overflow-hidden">
                <div className="p-4 border-b border-ds-border">
                  <h2 className="text-ink font-semibold">TVA exigible par mois</h2>
                  <p className="text-sm text-gray-400 mt-0.5">TVA à déclarer : biens au mois de la facture, prestations au mois du paiement. Avoirs déduits. Pour une déclaration trimestrielle, additionnez les trois mois.</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="entete-tableau border-b border-ds-border">
                        <th className="px-4 py-2.5 font-semibold">Mois</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Base HT</th>
                        {taux.map((t) => (
                          <th key={t} className="px-4 py-2.5 font-semibold text-right">TVA {pct(t)}</th>
                        ))}
                        <th className="px-4 py-2.5 font-semibold text-right">TVA totale</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lignesTva.map((l) => (
                        <tr key={l.mois} className="border-b border-ds-border last:border-0 hover:bg-ds-elevated/40 transition-colors">
                          <td className="px-4 py-2 text-gray-300 capitalize">{l.mois}</td>
                          <td className={`${cellule} ${tonMontant(l.base)}`}>{euros(l.base)}</td>
                          {taux.map((t) => {
                            const v = l.parTaux.find((x) => x.taux === t)?.tva ?? 0;
                            return (
                              <td key={t} className={`${cellule} ${tonMontant(v)}`}>
                                {euros(v)}
                              </td>
                            );
                          })}
                          <td className={`${cellule} font-medium ${tonMontant(l.tva, "text-ink")}`}>{euros(l.tva)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 border-gray-500 bg-ds-elevated/60 font-semibold text-ink">
                        <td className="px-4 py-2.5 whitespace-nowrap">Total exigible {annee}</td>
                        <td className={`${cellule} py-2.5`}>{euros(totalTva.base)}</td>
                        {taux.map((t) => (
                          <td key={t} className={`${cellule} py-2.5`}>{euros(totalTva.parTaux(t))}</td>
                        ))}
                        <td className={`${cellule} py-2.5`}>{euros(totalTva.tva)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            ),
          },
          {
            id: "comparaison",
            libelle: `Comparaison ${annee - 1}`,
            contenu: (
              <div className="carte p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                  <h2 className="text-ink font-semibold">Comparaison avec {annee - 1}</h2>
                  <span className="text-[13px] text-gray-400">
                    {annee === anneeCourante ? "À date, du 1er janvier à aujourd'hui" : "Année complète"}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {comparaisons.map((c) => {
                    const ev = evolution(c.actuel, c.precedent);
                    return (
                      <div key={c.label} className="bg-ds-bg border border-ds-border rounded-lg p-3">
                        <div className="text-[13px] text-gray-400">{c.label}</div>
                        <div className="flex items-baseline gap-2 mt-1">
                          <span className="text-lg font-semibold text-ink tabular-nums">{c.fmt(c.actuel)}</span>
                          {ev && <span className={`text-xs font-medium ${ev.ton}`}>{ev.texte}</span>}
                        </div>
                        <div className="text-sm text-gray-400 mt-0.5 tabular-nums">{annee - 1} : {c.fmt(c.precedent)}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ),
          },
          {
            id: "factures",
            libelle: `Factures ${annee}`,
            compteur: factures.length,
            contenu: (
              <div className="carte overflow-hidden">
                {factures.length === 0 ? (
                  <p className="p-4 text-sm text-gray-500">Aucune facture sur {annee}.</p>
                ) : (
                  // Hauteur bornée : l'en-tête des colonnes reste visible en faisant défiler.
                  <div className="overflow-auto max-h-[75vh]">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 z-10">
                        <tr className="entete-tableau shadow-[inset_0_-1px_0_var(--ds-border)]">
                          <th className="px-4 py-2.5 font-semibold">Numéro</th>
                          <th className="px-4 py-2.5 font-semibold">Date</th>
                          <th className="px-4 py-2.5 font-semibold">Client</th>
                          <th className="px-4 py-2.5 font-semibold text-right">HT</th>
                          <th className="px-4 py-2.5 font-semibold text-right">TTC</th>
                          <th className="px-4 py-2.5 font-semibold">Statut</th>
                          <th className="px-4 py-2.5 font-semibold">Plateforme</th>
                        </tr>
                      </thead>
                      <tbody>
                        {factures.map((f) => {
                          const s = signe(f);
                          const pf = plateforme(f);
                          const avoir = estAvoir(f);
                          const tonMt = avoir ? "text-amber-400" : "text-gray-300";
                          return (
                            <tr key={f.id} className="border-b border-ds-border last:border-0 hover:bg-ds-elevated/40 transition-colors">
                              <td className="px-4 py-2 text-gray-200 whitespace-nowrap tabular-nums">
                                {f.invoice_number || "Brouillon"}
                                {avoir && (
                                  <span className="ml-2 align-middle">
                                    <Pastille ton="orange" point={false}>Avoir</Pastille>
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2 text-gray-400 whitespace-nowrap tabular-nums">{dateFr(f.issue_date)}</td>
                              <td className="px-4 py-2 text-gray-300">{f.client_company || f.client_name || ""}</td>
                              <td className={`${cellule} ${tonMt}`}>{euros(s * Number(f.total_ht ?? 0))}</td>
                              <td className={`${cellule} ${tonMt}`}>{euros(s * Number(f.total_ttc ?? 0))}</td>
                              <td className="px-4 py-2 text-gray-400 whitespace-nowrap">{STATUT[f.status] ?? f.status}</td>
                              <td className="px-4 py-2" title={f.superpdp_error ?? undefined}>
                                {pf && <Pastille ton={pf.ton}>{pf.texte}</Pastille>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="sticky bottom-0">
                        <tr className="bg-ds-elevated font-semibold text-ink shadow-[inset_0_2px_0_var(--color-gray-500)]">
                          <td className="px-4 py-2.5" colSpan={3}>
                            Total des factures émises <span className="font-normal text-gray-400">(avoirs déduits)</span>
                          </td>
                          <td className={`${cellule} py-2.5`}>{euros(totalFactures.ht)}</td>
                          <td className={`${cellule} py-2.5`}>{euros(totalFactures.ttc)}</td>
                          <td colSpan={2} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
