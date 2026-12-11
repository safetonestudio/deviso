/**
 * Blocs communs de l'Accueil et de l'Activité (maquette v3 approuvée le
 * 04/12/2026) : carte à en-tête, bande d'indicateurs, listes d'actions,
 * agenda, fil d'activité, parcours des devis. Rendu serveur, sans état :
 * les graphiques interactifs vivent dans components/graphes/.
 */
import "./blocs.css";
import Link from "next/link";
import type { ReactNode } from "react";
import { eurosEntiers } from "@/lib/format";
import type { Action, Echeance, Evenement } from "@/lib/tableau-de-bord";

/** Carte à en-tête : titre à gauche, mention ou lien à droite. */
export function Carte({ titre, aux, className = "", children }: { titre: ReactNode; aux?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`carte p-[18px] flex flex-col gap-3.5 min-w-0 ${className}`}>
      <div className="tb-entete flex items-baseline justify-between gap-2.5 flex-wrap">
        <h2 className="text-[14.5px] font-semibold text-ink">{titre}</h2>
        {aux ? <span className="text-[13px] text-gray-400">{aux}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** Phrase de lecture sous un graphique. */
export function Constat({ children }: { children: ReactNode }) {
  return <p className="tb-constat text-[13.5px] text-gray-400 max-w-[62ch]">{children}</p>;
}

export type Indicateur = { libelle: string; valeur: ReactNode; unite?: string; sous?: ReactNode; lien?: string };

/**
 * Une seule bande partagée pour les chiffres clés, sans icônes.
 * `fixe` : sans l'arrivée animée des chiffres, réservée à l'Accueil et à
 * l'Activité (règle nº7, option B) ; l'espace cabinet la pose ainsi.
 */
export function Bande({ indicateurs, fixe = false }: { indicateurs: Indicateur[]; fixe?: boolean }) {
  return (
    <div className="tb-bande carte">
      {indicateurs.map((i) => {
        const corps = (
          <>
            <span className="text-[13px] font-medium text-gray-400">{i.libelle}</span>
            <span className={`${fixe ? "" : "tb-entre "}text-[26px] font-semibold tracking-[-0.02em] leading-[1.1] text-ink tabular-nums`}>
              {i.valeur}
              {i.unite ? <small className="text-[13px] text-gray-400 font-medium ml-1 tracking-normal">{i.unite}</small> : null}
            </span>
            {i.sous ? <span className="text-[12.5px] text-gray-400">{i.sous}</span> : null}
          </>
        );
        return i.lien ? (
          <Link key={i.libelle} href={i.lien} className="tb-bande-case">{corps}</Link>
        ) : (
          <div key={i.libelle} className="tb-bande-case">{corps}</div>
        );
      })}
    </div>
  );
}

const MARQUE: Record<Action["ton"], string> = {
  retard: "bg-[var(--tb-warn)]",
  accent: "bg-[var(--tb-s1)]",
  neutre: "bg-[var(--tb-prev)]",
};

/** À faire : une ligne par action, avec son bouton vers le document. */
export function ListeActions({ actions }: { actions: Action[] }) {
  return (
    <ul className="flex flex-col">
      {actions.map((a, k) => (
        <li key={k} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-center py-[11px] border-t border-ds-border first:border-t-0 first:pt-0.5">
          <div className="flex gap-2.5 items-start min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 mt-1.5 ${MARQUE[a.ton]}`} aria-hidden />
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-ink leading-[1.35]">{a.titre}</div>
              <div className="text-[12.5px] text-gray-400 mt-0.5">
                {a.detail}
                {a.alerte ? <>, <span className="tb-encre-retard font-semibold">{a.alerte}</span>{a.suite ? ` ${a.suite}` : ""}</> : null}
              </div>
            </div>
          </div>
          <Link href={a.lien} className="tb-btn tb-btn-petit">{a.bouton}</Link>
        </li>
      ))}
    </ul>
  );
}

const MOIS_COURT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

/** À venir : une date dans sa case, l'événement, le montant. */
export function Agenda({ echeances }: { echeances: Echeance[] }) {
  return (
    <ul className="flex flex-col">
      {echeances.map((e, k) => {
        const corps = (
          <>
            <span className="tb-jour" aria-hidden>
              {e.jourConnu ? <b>{Number(e.date.slice(8, 10))}</b> : null}
              <span>{MOIS_COURT[Number(e.date.slice(5, 7)) - 1]}</span>
            </span>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-ink leading-[1.35]">{e.titre}</div>
              <div className="text-[12.5px] text-gray-400 mt-0.5">{e.detail}</div>
            </div>
            {e.montant !== null ? (
              <span className={`text-right tabular-nums font-semibold text-[14px] whitespace-nowrap ${e.ton === "accent" ? "tb-encre-s1" : "text-ink"}`}>
                {eurosEntiers(e.montant)}
                <small className="block text-[11.5px] font-normal text-gray-400">{e.sousMontant}</small>
              </span>
            ) : <span />}
          </>
        );
        return (
          <li key={k} className="border-t border-ds-border first:border-t-0">
            {e.lien ? (
              <Link href={e.lien} className="tb-agenda-ligne">{corps}</Link>
            ) : (
              <div className="tb-agenda-ligne">{corps}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const POINT: Record<Evenement["genre"], string> = {
  paiement: "tb-pt tb-pt-plein",
  signature: "tb-pt tb-pt-plein",
  ouverture: "tb-pt",
  retard: "tb-pt tb-pt-retard",
};

/** Fil : chaque ligne mène au document. `long` : phrase complète (Activité). */
export function Fil({ evenements, long = false }: { evenements: Evenement[]; long?: boolean }) {
  return (
    <ul className="tb-fil">
      {evenements.map((e, k) => (
        <li key={k}>
          <Link href={e.lien}>
            <span className={POINT[e.genre]} aria-hidden />
            <span className="tb-fil-m">
              {long ? e.long : e.court}
              <span className="tb-fil-q">{long ? capitaliser(e.detail.slice(1).join(", ")) : e.detail.slice(0, 2).join(", ")}</span>
            </span>
            <span className="tb-fil-v">{eurosEntiers(e.montant)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const capitaliser = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Parcours des devis : envoyés, ouverts, signés. */
export function Parcours({ etapes }: { etapes: { valeur: number; libelle: string; sous: string }[] }) {
  const depart = etapes[0]?.valeur ?? 0;
  return (
    <div className="tb-parcours">
      {etapes.map((e, i) => {
        const part = depart > 0 ? Math.round((e.valeur / depart) * 100) : 0;
        return (
          <div key={e.libelle} className="contents">
            {i > 0 ? <span className="tb-fleche" aria-hidden>→</span> : null}
            <div className={`tb-pas tb-entre ${i === etapes.length - 1 ? "tb-pas-fin" : ""}`} style={{ animationDelay: `${i * 120}ms` }}>
              <b>{e.valeur}</b>
              <span className="tb-pas-l">{e.libelle}</span>
              <span className="tb-pas-s">{e.sous}</span>
              {/* Part des devis envoyés arrivés à cette étape */}
              <span className="tb-pas-part">
                <span>{i === 0 ? "100 %" : `${part} % des envoyés`}</span>
                {/* La jauge en dernier : collée au bas de la case, elle s'aligne d'une case à l'autre */}
                <span className="tb-pas-jauge" aria-hidden><i style={{ width: `${part}%` }} /></span>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Texte d'état vide d'un bloc. */
export function Vide({ children }: { children: ReactNode }) {
  return <p className="text-[13.5px] text-gray-400 py-2">{children}</p>;
}
