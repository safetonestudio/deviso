import Link from "next/link";
import { BETA_OUVERTE } from "@/lib/beta";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isTeamMember, getWorkspaceUserId } from "@/lib/workspace";
import { ProductTour } from "@/components/ProductTour";
import { GuidedTourBanner } from "@/components/GuidedTourBanner";
import { ActionsGlobales } from "@/components/ActionsGlobales";
import { tauxCotisationCategorie, TAUX_COTISATIONS_VENTE } from "@/lib/tarifs-data";
import { SignalementsClient } from "@/components/SignalementsClient";
import { encaisseTtcDuMois, lignesRecettes, totauxParCategorie } from "@/lib/recettes";
import { etatFranchise, jaugeFranchise, messageFranchise } from "@/lib/seuils-micro";
import { StatutAPreciser } from "@/components/dashboard/StatutAPreciser";
import { vueTableauDeBord, prochaineDeclarationTva } from "@/lib/statut-entreprise";
import { echeanceDossier } from "@/lib/cabinet-tva-calendrier";
import type { FactureCabinet } from "@/lib/cabinet-dossiers";
import type { ReactNode } from "react";
import { FileText, Plus } from "lucide-react";
import { eurosEntiers } from "@/lib/format";
import { lireDonneesTb } from "@/lib/tableau-de-bord-lecture";
import {
  aFaire, aVenir, cumulAnnee, echeanceUrssaf, encours, filActivite, jourParis, previsionFinAnnee, rangDansAnnee,
  type Echeance,
} from "@/lib/tableau-de-bord";
import { Agenda, Bande, Carte, Constat, Fil, ListeActions, Vide } from "@/components/tableau-de-bord/Blocs";
import { syntheseDossiers } from "@/lib/cabinet-dossiers";
import { pointsTitulaire } from "@/lib/points-titulaire";
import { createAdminClient } from "@/lib/supabase/admin";
import { ListeDefilante } from "@/components/graphes/ListeDefilante";
import { CourbeCumul } from "@/components/graphes/CourbeCumul";

const MOIS_LONG = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const TRIMESTRE = ["1er", "2e", "3e", "4e"];

export default async function DashboardPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const isMember = await isTeamMember(user.id);
  const workspaceId = await getWorkspaceUserId(user.id);

  // Filtre d'espace écrit dans la lecture (lib/tableau-de-bord-lecture.ts), en
  // plus de la RLS, et lecture paginée (plus de troncature à 1 000 lignes). Un
  // membre ne voit que ce qu'il a créé, comme dans ses listes.
  const [{ factures, devis }, { data: profile }, { data: profilEspace }, { data: compteUrssaf }] = await Promise.all([
    lireDonneesTb(supabase, workspaceId, isMember ? user.id : null),
    supabase.from("profiles").select("plan, is_demo").eq("id", user.id).single(),
    supabase.from("profiles").select("tva_regime, tva_periodicite, statut_juridique").eq("id", workspaceId).maybeSingle(),
    supabase.from("urssaf_tdae_comptes").select("categorie_ca, acre").eq("user_id", workspaceId).maybeSingle(),
  ]);

  const plan = profile?.plan ?? "free";
  const isPaid = plan !== "free";
  const now = new Date();
  const aujourdhui = jourParis(now);
  const annee = Number(aujourdhui.slice(0, 4));
  const moisCourant = Number(aujourdhui.slice(5, 7)) - 1;

  // Chiffre d'affaires : règle unique du livre des recettes (date du paiement,
  // hors taxes, avoirs retranchés), via lignesRecettes. Un avoir garde des
  // montants positifs (BR-27) : c'est lignesRecettes qui applique
  // `invoice_type === "avoir" ? -1 : 1`.
  const lignes = lignesRecettes(factures);
  const cumul = cumulAnnee(lignes, annee, aujourdhui);
  const cumulPrecedent = cumulAnnee(lignes, annee - 1);
  const caAnnee = cumul.total;
  const memeDatePrecedent = cumulPrecedent.jours[Math.min(rangDansAnnee(aujourdhui), cumulPrecedent.jours.length - 1)] ?? 0;
  const prevision = previsionFinAnnee(factures, caAnnee, aujourdhui);

  // Vue adaptée à l'entreprise (lib/statut-entreprise.ts) : échéance URSSAF
  // pour le micro-entrepreneur seulement, seuil de franchise pour toute
  // entreprise en franchise, échéance de TVA pour les assujettis. Rien n'est
  // déduit du régime de TVA : un micro peut être assujetti, une société en franchise.
  const vue = vueTableauDeBord(profilEspace?.statut_juridique, profilEspace?.tva_regime);
  const echeancesUrssaf = vue.echeanceUrssaf;

  const totauxAnnee = totauxParCategorie(lignesRecettes(factures, annee));
  const jauge = vue.jaugeFranchise ? jaugeFranchise({ biens: totauxAnnee.biens.ht, services: totauxAnnee.services.ht }) : null;
  // Seuil majoré franchi, ou seuil de base franchi l'an dernier : la franchise
  // est perdue (art. 293 B). La jauge seule disait « seuil atteint » et les
  // factures continuaient de partir sans TVA.
  const totauxPrecedent = totauxParCategorie(lignesRecettes(factures, annee - 1));
  const alerteFranchise = vue.jaugeFranchise
    ? messageFranchise(
        etatFranchise(
          { biens: totauxAnnee.biens.ht, services: totauxAnnee.services.ht },
          { biens: totauxPrecedent.biens.ht, services: totauxPrecedent.services.ht },
        ),
        annee,
      )
    : null;
  // Le trait du seuil se pose sur la courbe du CA TOTAL : il n'est juste que
  // si la jauge porte sur ce total (seuil des ventes, qui s'applique au CA
  // global d'une activité mixte) ou si toute l'activité est en prestations.
  // Sinon (seuil des prestations sur une activité mixte), il mentirait.
  const uneCategorie = !jauge || jauge.categorie === "biens" || totauxAnnee.biens.ht === 0;
  const seuilFranchi = !!jauge && jauge.reste === 0;
  const seuilCourbe = jauge && uneCategorie
    ? { montant: jauge.seuil, libelle: "Seuil de TVA" }
    : null;

  // ── À encaisser, devis, encaissé ce mois, signés à facturer ──
  const du = encours(factures, aujourdhui);
  const enAttente = devis.filter((d) => ["sent", "viewed"].includes(d.status));
  const ouverts = enAttente.filter((d) => d.status === "viewed").length;
  const factures_ = new Set(factures.filter((f) => f.proposal_id).map((f) => f.proposal_id));
  const aFacturer = devis.filter((d) => d.status === "signed" && !factures_.has(d.id));
  const aFacturerTtc = aFacturer.reduce((s, d) => s + (d.total_ttc ?? 0), 0);
  const aaaaMm = (a: number, m: number) => `${a}-${String(m + 1).padStart(2, "0")}`;
  const encaisseMois = encaisseTtcDuMois(factures, aaaaMm(annee, moisCourant));
  const mp = moisCourant === 0 ? { a: annee - 1, m: 11 } : { a: annee, m: moisCourant - 1 };
  const encaisseMoisPrecedent = encaisseTtcDuMois(factures, aaaaMm(mp.a, mp.m));

  // ── À faire, à venir, récemment ──
  const commerce = aFaire(factures, devis, aujourdhui);
  // Points de conformité, mêmes règles que l'espace cabinet (titulaire d'une
  // formule seulement ; la démonstration n'est raccordée à rien). Une lecture
  // impossible ne doit pas faire tomber l'Accueil.
  const points = !isMember && isPaid && !profile?.is_demo
    ? await syntheseDossiers(createAdminClient(), [workspaceId], now, { achats: false })
        .then(([s]) => pointsTitulaire(s?.anomalies ?? []))
        .catch((e) => { console.error("[accueil] points de conformité", e); return { urgents: [], autres: [] }; })
    : { urgents: [], autres: [] };
  const liste = [...points.urgents, ...commerce.actions, ...points.autres];
  const actions = { total: liste.length, actions: liste };
  const agenda: Echeance[] = aVenir(factures, devis, aujourdhui);

  // Déclaration URSSAF, micro-entrepreneur seulement : la prochaine date
  // limite (trimestre écoulé en janvier, avril, juillet, octobre ; sinon
  // trimestre en cours, montant à ce jour).
  if (echeancesUrssaf && !isMember) {
    const limite = echeanceUrssaf(aujourdhui);
    // Trimestre déclaré : en janvier, c'est le 4e de l'année écoulée.
    const finTrimestre = new Date(Date.UTC(Number(limite.slice(0, 4)), Number(limite.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
    const q = Math.floor((Number(finTrimestre.slice(5, 7)) - 1) / 3);
    const lignesQ = lignes.filter((l) => l.date.slice(0, 4) === finTrimestre.slice(0, 4) && Math.floor((Number(l.date.slice(5, 7)) - 1) / 3) === q);
    const caTrimestreHt = Math.round(lignesQ.reduce((s, l) => s + l.ht, 0) * 100) / 100;
    // Cotisations estimées : CA x taux 2026 de la catégorie Urssaf
    // (lib/tarifs-data.ts). Catégorie inconnue : seule une activité 100 %
    // vente de biens permet d'estimer sans la deviner. L'ACRE n'est pas déduite.
    const tauxCotisations =
      tauxCotisationCategorie(compteUrssaf?.categorie_ca) ??
      (lignesQ.length > 0 && lignesQ.every((l) => l.categorie === "biens") ? TAUX_COTISATIONS_VENTE : null);
    agenda.push({
      date: limite, jourConnu: true, ton: "neutre", lien: "/livre-recettes",
      titre: "Déclarer votre chiffre d'affaires à l'URSSAF",
      detail: `${TRIMESTRE[q]} trimestre : ${eurosEntiers(caTrimestreHt)}${finTrimestre >= aujourdhui ? " à ce jour" : ", montant prêt à reporter"}`,
      montant: tauxCotisations !== null ? Math.round(caTrimestreHt * tauxCotisations) : null,
      sousMontant: compteUrssaf?.acre ? "cotisations estimées, hors ACRE" : "cotisations estimées",
    });
  }

  // Prochaine déclaration de TVA des assujettis : mêmes montants que le
  // calendrier TVA du cabinet. Le jour exact dépend du SIREN : seul le mois est donné.
  const periodiciteTva = profilEspace?.tva_periodicite ?? null;
  if (vue.echeanceTva && periodiciteTva && !isMember) {
    const prochaine = prochaineDeclarationTva(periodiciteTva, now);
    const p = echeanceDossier(periodiciteTva, factures as unknown as FactureCabinet[], now)[prochaine.periode];
    const formulaire = periodiciteTva === "simplified" && /^\d{4}$/.test(p.cle) ? "CA12" : "CA3";
    const m = MOIS_LONG.findIndex((x) => prochaine.depot.includes(x));
    const a = Number(prochaine.depot.match(/\d{4}/)?.[0] ?? annee);
    agenda.push({
      date: `${a}-${String((m < 0 ? 0 : m) + 1).padStart(2, "0")}-01`, jourConnu: false, ton: "neutre", lien: null,
      titre: `Déclarer votre TVA (${formulaire})`,
      detail: `${p.libelle}${prochaine.periode === "enCours" ? ", à ce jour" : ""}, à déposer ${prochaine.depot}`,
      montant: Math.round(p.tva), sousMontant: "TVA à reverser",
    });
  }
  agenda.sort((a, b) => a.date.localeCompare(b.date));
  const fil = filActivite(factures, devis, aujourdhui);

  // ── Phrase du jour ──
  const jourTexte = now.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" });
  const morceaux: ReactNode[] = [];
  if (du.enRetard > 0) morceaux.push(<b key="r" className="text-ink font-semibold">{eurosEntiers(du.enRetard)} {du.enRetard >= 2 ? "sont" : "est"} en retard</b>);
  if (aFacturerTtc > 0) morceaux.push(<span key="f">{eurosEntiers(aFacturerTtc)} de devis signés attendent votre facture</span>);

  const ecart = memeDatePrecedent > 0 ? Math.round(((caAnnee - memeDatePrecedent) / memeDatePrecedent) * 100) : null;

  return (
    <>
    <div className="tb-ecran w-full">

      <GuidedTourBanner pageKey="dashboard" />

      {/* ── En-tête : titre, phrase du jour, actions ── */}
      <div className="en-tete-page flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-semibold text-ink tracking-tight leading-[1.15]">
            {isMember ? "Mon activité" : "Accueil"}
          </h1>
          <p className="text-[14px] text-gray-400 mt-1">
            {jourTexte[0].toUpperCase() + jourTexte.slice(1)}.{" "}
            {morceaux.length === 2 ? <>{morceaux[0]} et {morceaux[1]}.</>
              : morceaux.length === 1 ? <>{morceaux[0]}.</>
              : isMember ? "Vos devis et vos factures." : "Aucun retard de paiement, aucun devis signé à facturer."}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Link
            href="/proposals/new"
            className={
              isPaid
                ? "flex items-center gap-2 border border-ds-border bg-ds-surface hover:bg-ds-elevated text-ink font-semibold px-4 h-10 rounded-lg transition-colors text-sm"
                : "flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-ink font-semibold px-4 h-10 rounded-lg transition-colors text-sm"
            }
          >
            <Plus size={16} /> Nouveau devis
          </Link>
          {isPaid && (
            <Link
              href="/invoices/new"
              className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-ink font-semibold px-4 h-10 rounded-lg transition-colors text-sm"
            >
              <FileText size={16} /> Nouvelle facture
            </Link>
          )}
          <ActionsGlobales />
        </div>
      </div>

      <SignalementsClient workspaceId={workspaceId} />

      {/* Statut non renseigné : on le demande plutôt que de le deviner. */}
      {!isMember && vue.statutInconnu && <StatutAPreciser />}

      {/* ── Bandeau d'offre (inscrits sans formule, titulaires seulement) ── */}
      {/* Bêta (lib/beta.ts) : pas d'offre d'essai ni de prix pendant la bêta. */}
      {!isPaid && !isMember && !BETA_OUVERTE && (
        <div className="bg-linear-to-r/srgb from-indigo-600 to-violet-600 rounded-xl p-5 flex items-center justify-between gap-4 text-ink">
          <div>
            <div className="font-semibold text-sm">Passez à Solo : l&apos;IA, les factures et les relances</div>
            <div className="text-xs text-indigo-200 mt-0.5">Essai gratuit 14 jours · sans carte bancaire</div>
          </div>
          <Link
            href="/billing"
            className="shrink-0 bg-white text-indigo-600 hover:opacity-90 text-sm font-semibold px-4 py-2 rounded-lg transition-colors whitespace-nowrap"
          >
            Voir les offres →
          </Link>
        </div>
      )}

      <div className="tb-grille">
        {/* ── Chiffre d'affaires depuis le 1er janvier (titulaire) ── */}
        {!isMember && (
          <section className="carte p-[18px] flex flex-col gap-3.5 min-w-0 tb-c8">
            <div className="tb-entete flex items-baseline justify-between gap-2.5 flex-wrap">
              <h2 className="text-[14.5px] font-semibold text-ink">Votre chiffre d&apos;affaires depuis le 1er janvier</h2>
              <span className="text-[13px] text-gray-400">encaissé, hors taxes</span>
            </div>
            <div className="flex items-baseline gap-3.5 flex-wrap">
              <div className="tb-val tb-entre">{eurosEntiers(caAnnee).replace(/\s?€$/, "").replace(/\u202f/g, "\u00a0")}<small>€</small></div>
              {ecart !== null && (
                <p className="text-[13.5px] text-gray-400">
                  <span className={`font-semibold ${ecart >= 0 ? "tb-encre-bon" : "tb-encre-retard"}`}>{ecart >= 0 ? "+" : ""}{ecart} %</span>{" "}
                  par rapport à l&apos;an dernier à la même date ({eurosEntiers(memeDatePrecedent)})
                </p>
              )}
              {/* Légende à droite du grand chiffre, là où il y a de la place */}
              <div className="tb-cle ml-auto self-center" aria-hidden>
                <span><i className="tb-cle-point" />{annee}</span>
                {memeDatePrecedent > 0 || cumulPrecedent.total > 0 ? <span><i className="tb-cle-ligne" style={{ background: "var(--tb-faint)", opacity: 0.6 }} />{annee - 1}</span> : null}
                {prevision.factures > 0 ? <span><i className="tb-cle-ligne" style={{ background: "var(--tb-s1)", opacity: 0.35 }} />Prévision</span> : null}
              </div>
            </div>
            <CourbeCumul
              annee={annee}
              jours={cumul.jours}
              joursPrecedent={cumulPrecedent.jours}
              prevision={prevision.factures > 0 ? prevision.montant : null}
              seuil={seuilCourbe}
            />
            <Constat>
              {jauge && !seuilFranchi && !alerteFranchise && <>Il vous reste <b>{eurosEntiers(jauge.reste)}</b> avant le seuil de TVA{uneCategorie ? "" : " des prestations"}. </>}
              {alerteFranchise && <><b>{alerteFranchise.texte}</b> </>}
              {jauge && seuilFranchi && !alerteFranchise && <>Vous avez atteint le seuil de TVA {jauge.categorie === "biens" ? "des ventes" : "des prestations"} ({eurosEntiers(jauge.seuil)}). </>}
              {prevision.factures > 0
                ? <>Si vos clients paient à l&apos;échéance, vous finirez l&apos;année vers <b>{eurosEntiers(prevision.montant)}</b> (trait clair){jauge && !seuilFranchi && uneCategorie ? (prevision.montant < jauge.seuil ? ", donc en dessous." : ", donc au-dessus du seuil.") : "."}</>
                : caAnnee === 0 ? <>Votre courbe se remplit dès qu&apos;une facture est marquée payée.</> : null}
            </Constat>
          </section>
        )}

        {/* ── À faire ── */}
        <Carte titre="À faire" aux={actions.total > 0 ? `${actions.total} ${actions.total > 1 ? "actions" : "action"}` : undefined} className={isMember ? "tb-c12" : "tb-c4"}>
          {actions.total > 0
            ? (
              <ListeDefilante nombre={actions.actions.length} hauteurMin={Math.min(actions.actions.length * 94, 380)}>
                <ListeActions actions={actions.actions} />
              </ListeDefilante>
            )
            : <Vide>Rien ne vous attend : vos factures sont à jour et vos devis ont une réponse.</Vide>}
        </Carte>
      </div>

      {/* ── Bande d'indicateurs ── */}
      <Bande indicateurs={[
        {
          libelle: "À encaisser", valeur: eurosEntiers(du.total), lien: "/invoices",
          sous: du.total === 0 ? "aucune facture en attente"
            : du.enRetard > 0 ? <><span className="tb-encre-retard font-semibold">{eurosEntiers(du.enRetard)} en retard</span>, {eurosEntiers(du.aVenir)} à venir</>
            : "rien en retard",
        },
        {
          libelle: "Devis en attente", valeur: eurosEntiers(enAttente.reduce((s, d) => s + (d.total_ttc ?? 0), 0)), lien: "/proposals",
          sous: enAttente.length === 0 ? "aucun devis en cours" : <>{enAttente.length} devis, <b>{ouverts} {ouverts > 1 ? "ouverts" : "ouvert"}</b> par le client</>,
        },
        {
          libelle: `Encaissé en ${MOIS_LONG[moisCourant]}`, valeur: eurosEntiers(encaisseMois), lien: isMember ? "/invoices" : "/livre-recettes",
          sous: `${MOIS_LONG[mp.m]} : ${eurosEntiers(encaisseMoisPrecedent)}`,
        },
        {
          libelle: "Signés à facturer", valeur: eurosEntiers(aFacturerTtc), lien: "/proposals",
          sous: aFacturer.length === 0 ? "aucun devis signé en attente" : `${aFacturer.length} ${aFacturer.length > 1 ? "devis signés" : "devis signé"}`,
        },
      ]} />

      <div className="tb-grille">
        <Carte titre="À venir" aux="dans les 60 prochains jours" className="tb-c7">
          {agenda.length > 0 ? (
            <ListeDefilante nombre={agenda.length} hauteurMin={Math.min(agenda.length * 62, 320)}>
              <Agenda echeances={agenda} />
            </ListeDefilante>
          ) : <Vide>Aucune échéance de devis ou de facture dans les 60 prochains jours.</Vide>}
        </Carte>
        <Carte
          titre="Récemment"
          aux={!isMember && isPaid ? <Link href="/stats" className="font-medium hover:text-ink">Voir l&apos;activité</Link> : "30 derniers jours"}
          className="tb-c5"
        >
          {fil.length > 0 ? (
            <ListeDefilante nombre={fil.length} hauteurMin={Math.min(fil.length * 48, 320)}>
              <Fil evenements={fil} />
            </ListeDefilante>
          ) : <Vide>Aucun paiement, signature ou ouverture de devis ces 30 derniers jours.</Vide>}
        </Carte>
      </div>

    </div>

    <ProductTour isMember={isMember} />
    </>
  );
}
