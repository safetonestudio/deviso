import Link from "next/link";
import { redirect } from "next/navigation";
import { BarChart3 } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceProfile, getWorkspaceUserId } from "@/lib/workspace";
import { UpgradeButton } from "@/components/UpgradeButton";
import { GuidedTourBanner } from "@/components/GuidedTourBanner";
import { eurosEntiers } from "@/lib/format";
import { caMensuelHt, lignesRecettes } from "@/lib/recettes";
import { lireDonneesTb } from "@/lib/tableau-de-bord-lecture";
import {
  caPeriode, delaisPaiement, encours, filActivite, fluxSemaines, jourParis, parcoursDevis, partClients, periode,
  type CodePeriode,
} from "@/lib/tableau-de-bord";
import { Bande, Carte, Constat, Fil, Parcours, Vide } from "@/components/tableau-de-bord/Blocs";
import { FluxSemaines } from "@/components/graphes/FluxSemaines";
import { BarreAnciennete } from "@/components/graphes/BarreAnciennete";
import { DelaisClients } from "@/components/graphes/DelaisClients";
import { MoisCompare } from "@/components/graphes/MoisCompare";
import { PartClients } from "@/components/graphes/PartClients";

const PERIODES: { code: CodePeriode; libelle: string }[] = [
  { code: "3m", libelle: "3 mois" },
  { code: "12m", libelle: "12 mois" },
  { code: "annee", libelle: "" },
];
const jours = (n: number) => `${n} ${n > 1 ? "jours" : "jour"}`;

/**
 * Activité : « quel argent arrive, et qui me fait attendre ? ».
 * Titulaire seulement (les membres sont renvoyés à l'Accueil, ici et dans le
 * layout), formules Solo et Pro. Chiffre d'affaires selon la règle du livre
 * des recettes (date du paiement, hors taxes, avoirs retranchés).
 */
export default async function StatsPage({ searchParams }: { searchParams: Promise<{ periode?: string }> }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const workspaceId = await getWorkspaceUserId(user.id);
  // Droit vérifié côté serveur, pas seulement masqué dans le menu.
  if (workspaceId !== user.id) redirect("/dashboard");

  const profil = await getWorkspaceProfile<{ plan: string | null }>(workspaceId, "plan");
  if (!["solo", "pro"].includes(profil?.plan ?? "")) {
    return (
      <div className="w-full">
        <GuidedTourBanner pageKey="stats" />
        <div className="max-w-lg mx-auto mt-24 text-center space-y-4">
          <div className="w-12 h-12 bg-ds-elevated rounded-xl flex items-center justify-center mx-auto">
            <BarChart3 size={24} className="text-gray-500" />
          </div>
          <h1 className="titre-page">Activité</h1>
          <p className="sous-titre-page">L&apos;argent qui entre, les délais de paiement de vos clients et le suivi de vos devis, inclus dans les formules Solo et Pro.</p>
          <UpgradeButton plan="solo" label="Passer Solo" />
        </div>
      </div>
    );
  }

  const { periode: brut } = await searchParams;
  const code: CodePeriode = brut === "3m" || brut === "annee" ? brut : "12m";
  const aujourdhui = jourParis(new Date());
  const annee = Number(aujourdhui.slice(0, 4));
  const p = periode(code, aujourdhui);

  const { factures, devis } = await lireDonneesTb(supabase, workspaceId, null);
  const lignes = lignesRecettes(factures);

  const ca = caPeriode(lignes, p);
  const caAvant = caPeriode(lignes, p.precedente);
  const evolution = caAvant > 0 ? Math.round(((ca - caAvant) / caAvant) * 100) : null;
  const delais = delaisPaiement(factures, p);
  const parcours = parcoursDevis(devis, p);
  const du = encours(factures, aujourdhui);
  const semaines = fluxSemaines(lignes, factures, aujourdhui);
  const aVenirHt = semaines.slice(8).reduce((s, x) => s + x.attendu + x.enRetard, 0);
  const retardHt = semaines[8].enRetard;
  const factures_ = new Set(factures.filter((f) => f.proposal_id).map((f) => f.proposal_id));
  const signesNonFactures = devis.filter((d) => d.status === "signed" && !factures_.has(d.id));
  const signesNonFacturesHt = signesNonFactures.reduce((s, d) => s + (d.total_ht ?? d.total_ttc ?? 0), 0);
  const clients = partClients(lignes, p);
  const totalClients = clients.reduce((s, c) => s + c.montant, 0);
  const fil = filActivite(factures, devis, aujourdhui).slice(0, 8);
  const lent = delais.clients.filter((c) => (c.retardMoyen ?? 0) > 0).sort((a, b) => (b.retardMoyen ?? 0) - (a.retardMoyen ?? 0))[0];
  const mois = caMensuelHt(factures, annee);
  const moisAvant = caMensuelHt(factures, annee - 1);
  const libelleAnnee = String(annee);
  const vieux = du.creances.filter((c) => c.retard > 30).length;

  return (
    <div className="tb-ecran w-full">
      <GuidedTourBanner pageKey="stats" />

      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="titre-page">Activité</h1>
          <p className="text-[14px] text-gray-400 mt-1">
            {delais.moyen !== null
              ? <>Vos clients paient en <b className="text-ink font-semibold">{jours(delais.moyen)}</b> en moyenne.{lent ? ` ${lent.client} paie en moyenne ${jours(lent.retardMoyen!)} après l'échéance.` : ""}</>
              : "Vos encaissements, vos clients et vos devis."}
          </p>
        </div>
        <nav className="tb-seg" aria-label="Période">
          {PERIODES.map((x) => (
            <Link key={x.code} href={x.code === "12m" ? "/stats" : `/stats?periode=${x.code}`} aria-current={x.code === code ? "true" : undefined} scroll={false}>
              {x.libelle || libelleAnnee}
            </Link>
          ))}
        </nav>
      </div>

      <Bande indicateurs={[
        {
          libelle: code === "annee" ? `Encaissé en ${annee}` : `Encaissé ${p.libelle}`, valeur: eurosEntiers(ca), unite: "HT", lien: "/livre-recettes",
          sous: evolution === null ? "pas de période précédente à comparer"
            : <><b className={evolution >= 0 ? "tb-encre-bon" : "tb-encre-retard"}>{evolution >= 0 ? "+" : ""}{evolution} %</b> sur la période précédente</>,
        },
        {
          libelle: "Délai moyen de paiement", valeur: delais.moyen === null ? "-" : String(delais.moyen), unite: delais.moyen === null ? undefined : (delais.moyen > 1 ? "jours" : "jour"),
          sous: delais.moyen === null ? "aucune facture payée sur la période"
            : delais.moyenPrecedent === null ? `sur ${delais.factures} ${delais.factures > 1 ? "factures payées" : "facture payée"}`
            : delais.moyen === delais.moyenPrecedent ? "comme sur la période précédente"
            : <><b className={delais.moyen < delais.moyenPrecedent ? "tb-encre-bon" : "tb-encre-retard"}>{jours(Math.abs(delais.moyen - delais.moyenPrecedent))} de {delais.moyen < delais.moyenPrecedent ? "moins" : "plus"}</b> que sur la période précédente</>,
        },
        {
          libelle: "Devis signés", valeur: parcours.envoyes ? `${parcours.signes} sur ${parcours.envoyes}` : "-", lien: "/proposals",
          sous: parcours.envoyes ? `${Math.round((parcours.signes / parcours.envoyes) * 100)} % des devis envoyés` : "aucun devis envoyé sur la période",
        },
        {
          libelle: "Devis moyen signé", valeur: parcours.moyenSigneHt === null ? "-" : eurosEntiers(parcours.moyenSigneHt), unite: parcours.moyenSigneHt === null ? undefined : "HT",
          sous: p.libelle,
        },
      ]} />

      <div className="tb-grille">
        <Carte titre="L'argent qui entre, semaine par semaine" aux="hors taxes" className="tb-c12">
          <Constat>
            {aVenirHt > 0
              ? <><b>{eurosEntiers(aVenirHt)}</b> doivent encore vous arriver{retardHt > 0 ? <>, dont <b>{eurosEntiers(retardHt)} déjà en retard</b></> : null}.</>
              : "Aucune facture en attente de paiement."}
            {signesNonFacturesHt > 0 ? <> Vos {eurosEntiers(signesNonFacturesHt)} de devis signés n&apos;y sont pas : ils apparaîtront ici dès que vous les facturerez.</> : null}
          </Constat>
          <FluxSemaines semaines={semaines} />
        </Carte>

        <Carte titre="Ce que vos clients vous doivent" aux={<><b className="text-ink">{eurosEntiers(du.total)}</b> TTC</>} className="tb-c5">
          {du.creances.length === 0 ? <Vide>Aucune facture en attente de paiement.</Vide> : (
            <>
              <BarreAnciennete aVenir={du.aVenir} enRetard={du.enRetard} />
              <ul className="flex flex-col">
                {du.creances.slice(0, 5).map((c) => (
                  <li key={c.id} className="border-t border-ds-border first:border-t-0">
                    <Link href={`/invoices/${c.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-center py-[11px] hover:bg-ds-elevated rounded-lg -mx-2 px-2">
                      <div className="flex gap-2.5 items-start min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 mt-1.5 ${c.retard > 0 ? "bg-[var(--tb-warn)]" : "bg-[var(--tb-s1)]"}`} aria-hidden />
                        <div className="min-w-0">
                          <div className="text-[14px] font-semibold text-ink leading-[1.35]">{c.client}</div>
                          <div className={`text-[12.5px] mt-0.5 ${c.retard > 0 ? "tb-encre-retard" : "text-gray-400"}`}>
                            {c.retard > 0 ? `En retard de ${jours(c.retard)}` : c.echeance ? `À venir, échéance le ${new Date(c.echeance).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" })}` : "Sans échéance"}
                            {c.retard > 0 && c.derniereRelance ? `, relance envoyée le ${new Date(c.derniereRelance).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" })}` : ""}
                          </div>
                        </div>
                      </div>
                      <span className="tabular-nums font-semibold text-[14px] text-ink whitespace-nowrap">{eurosEntiers(c.ttc)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="text-[13px] text-gray-400">
                {du.creances.length > 5 ? <Link href="/invoices" className="hover:text-ink">Et {du.creances.length - 5} autres factures. </Link> : null}
                {vieux === 0 ? "Aucune facture en retard de plus de 30 jours." : `${vieux} ${vieux > 1 ? "factures en retard" : "facture en retard"} de plus de 30 jours.`}
              </p>
            </>
          )}
        </Carte>

        <Carte titre="En combien de jours vos clients vous paient" aux={`moyenne ${p.libelle}`} className="tb-c7">
          {delais.clients.length === 0 ? <Vide>Aucune facture payée avec sa date de paiement sur la période.</Vide> : (
            <>
              <DelaisClients clients={delais.clients} delaiCourant={delais.delaiCourant} />
              <Constat>
                {lent
                  ? <><b>{lent.client} paie en moyenne {jours(lent.retardMoyen!)} après l&apos;échéance.</b></>
                  : "Vos clients paient dans les délais que vous leur accordez."}
              </Constat>
            </>
          )}
        </Carte>

        <Carte
          titre={parcours.envoyes ? `Sur ${parcours.envoyes} ${parcours.envoyes > 1 ? "devis envoyés" : "devis envoyé"}, ${parcours.signes} ${parcours.signes > 1 ? "ont été signés" : "a été signé"}` : "Vos devis"}
          aux={p.libelle}
          className="tb-c5"
        >
          {parcours.envoyes === 0 ? <Vide>Aucun devis envoyé sur la période.</Vide> : (
            <>
              <Parcours etapes={[
                { valeur: parcours.envoyes, libelle: parcours.envoyes > 1 ? "envoyés" : "envoyé", sous: `${eurosEntiers(parcours.htEnvoyes)} HT` },
                { valeur: parcours.ouverts, libelle: "ouverts par le client", sous: parcours.joursOuverture !== null ? `en ${String(parcours.joursOuverture).replace(".", ",")} ${parcours.joursOuverture > 1 ? "jours" : "jour"} en moyenne` : "au moins une fois" },
                { valeur: parcours.signes, libelle: parcours.signes > 1 ? "signés" : "signé", sous: `${eurosEntiers(parcours.htSignes)} HT` },
              ]} />
              {parcours.relances.relances > 0 && (
                <Constat>
                  <b>Relances :</b> {phraseRelances(parcours.relances.relances, parcours.relances.signes)}
                </Constat>
              )}
            </>
          )}
        </Carte>

        <Carte titre="Chaque mois, comparé à l'an dernier" aux="encaissé, hors taxes" className="tb-c7">
          <MoisCompare annee={annee} mois={mois} moisPrecedent={moisAvant} moisCourant={Number(aujourdhui.slice(5, 7)) - 1} />
          <div className="tb-cle">
            <span><i style={{ background: "var(--tb-s1)" }} />{annee}</span>
            {moisAvant.some((v) => v > 0) ? <span><i style={{ background: "var(--tb-prev)" }} />{annee - 1}</span> : null}
          </div>
        </Carte>

        <Carte titre="Ce que vos clients ont fait" aux="30 derniers jours" className="tb-c7">
          {fil.length > 0 ? <Fil evenements={fil} long /> : <Vide>Aucun paiement, signature ou ouverture de devis ces 30 derniers jours.</Vide>}
        </Carte>

        <Carte titre="Qui fait votre chiffre d'affaires" aux={p.libelle} className="tb-c5">
          {clients.length === 0 ? <Vide>Aucun encaissement sur la période.</Vide> : (
            <>
              <PartClients clients={clients} />
              {clients.length > 1 && (
                <Constat>
                  <b>{clients[0].client} représente {Math.round((clients[0].montant / totalClients) * 100)} % de votre chiffre d&apos;affaires.</b>
                  {clients[0].montant / totalClients >= 0.3 ? " Si ce client partait, vous le sentiriez fortement." : ""}
                </Constat>
              )}
            </>
          )}
        </Carte>
      </div>
    </div>
  );
}

/** « sur vos 3 devis relancés, 2 ont été signés », accordé au singulier et à zéro. */
function phraseRelances(relances: number, signes: number): string {
  if (relances === 1) return signes ? "votre devis relancé a été signé." : "votre devis relancé n'a pas encore été signé.";
  const fin = signes === 0 ? "aucun n'a encore été signé" : signes === 1 ? "1 a été signé" : `${signes} ont été signés`;
  return `sur vos ${relances} devis relancés, ${fin}.`;
}
