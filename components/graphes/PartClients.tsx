"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { eurosEntiers } from "@/lib/format";
import type { Apport } from "@/lib/tableau-de-bord";
import { couleurClient, Repere, useDefilement, useLargeur } from "./outils";

export type PartClientsProps = {
  clients: Apport[];
};

const D = 176;
const RAYON = 68;
const EPAISSEUR = 24;

/**
 * Nom du client pour le centre de l'anneau : deux lignes de 13 caractères au plus,
 * coupées entre les mots, avec « … » si le nom est plus long. Ainsi il tient
 * toujours dans le trou, quelle que soit la taille de l'anneau.
 */
const PAR_LIGNE = 13;
/** Largeur utile d'une ligne dans le trou de l'anneau, en unités du dessin (trou de 112). */
const LARGEUR_TROU = 84;
function enLignes(nom: string): string[] {
  const lignes: string[] = [];
  let reste = nom.trim();
  while (reste && lignes.length < 2) {
    if (reste.length <= PAR_LIGNE) { lignes.push(reste); reste = ""; break; }
    const coupe = reste.lastIndexOf(" ", PAR_LIGNE);
    const n = coupe > 3 ? coupe : PAR_LIGNE;
    lignes.push(reste.slice(0, n).trim());
    reste = reste.slice(n).trim();
  }
  if (reste) {
    // La dernière ligne reprend la suite du nom jusqu'à la limite, puis « … ».
    const suite = `${lignes[lignes.length - 1]} ${reste}`;
    lignes[lignes.length - 1] = `${suite.slice(0, PAR_LIGNE - 1).trimEnd()}…`;
  }
  return lignes;
}

const pourcent = (p: number) => (p * 100 < 1 ? "< 1 %" : `${Math.round(p * 100)} %`);

/** Qui fait votre chiffre d'affaires : un anneau, une légende défilante, sans limite de clients. */
export function PartClients({ clients }: PartClientsProps) {
  const boite = useRef<HTMLDivElement>(null);
  const largeur = useLargeur(boite);
  const [actif, setActif] = useState<number | null>(null);

  const liste = useMemo(() => clients.filter((c) => c.montant > 0).sort((a, b) => b.montant - a.montant), [clients]);
  const total = liste.reduce((s, c) => s + c.montant, 0);
  const C = 2 * Math.PI * RAYON;
  const ecart = liste.length > 20 ? 0.8 : 1.6;
  const etroit = largeur < 400;

  let cumul = 0;
  const arcs = liste.map((c, i) => {
    const part = c.montant / total;
    const long = Math.max(part * C - ecart, 0.6);
    const arc = { ...c, i, part, long, decalage: -cumul * C, couleur: couleurClient(i) };
    cumul += part;
    return arc;
  });

  // Défilement de la liste : à la molette ou en cliquant-glissant ; le repère à droite est seulement visuel.
  const { ref: listeRef, repere, handlers } = useDefilement<HTMLUListElement>([liste.length]);

  const centreGrand = liste.length ? pourcent(actif === null ? liste[0].montant / total : arcs[actif].part) : "0 %";
  const centrePetit = liste.length ? (actif === null ? ["1er client"] : enLignes(liste[actif].client)) : ["aucun client"];
  // Le chiffre remonte quand le nom prend deux lignes : l'ensemble reste centré dans le trou.
  const decale = centrePetit.length > 1 ? -7 : 0;

  // Garde-fou : une ligne plus large que le trou (lettres larges, majuscules) est resserrée pour y tenir.
  const centreRef = useRef<SVGGElement>(null);
  const cle = centrePetit.join("|");
  useLayoutEffect(() => {
    centreRef.current?.querySelectorAll("text").forEach((t) => {
      t.removeAttribute("textLength");
      t.removeAttribute("lengthAdjust");
      try {
        if (t.getComputedTextLength() > LARGEUR_TROU) {
          t.setAttribute("textLength", String(LARGEUR_TROU));
          t.setAttribute("lengthAdjust", "spacingAndGlyphs");
        }
      } catch {
        /* mesure indisponible : la coupe à 13 caractères suffit */
      }
    });
  }, [cle]);

  return (
    <div className="tb-graphe tb-remplit" ref={boite}>
      <div className={etroit ? "tb-part tb-part-etroit" : "tb-part"}>
        <svg viewBox={`0 0 ${D} ${D}`} role="img" aria-label={`Part du chiffre d'affaires de vos ${liste.length} clients`}>
          <circle cx={D / 2} cy={D / 2} r={RAYON} fill="none" stroke="var(--tb-sunk)" strokeWidth={EPAISSEUR} />
          {arcs.map((a) => (
            <circle
              key={a.i}
              cx={D / 2}
              cy={D / 2}
              r={RAYON}
              fill="none"
              stroke={a.couleur}
              strokeWidth={EPAISSEUR}
              strokeDasharray={`${a.long} ${C - a.long}`}
              strokeDashoffset={a.decalage}
              transform={`rotate(-90 ${D / 2} ${D / 2})`}
              className="tb-apparait"
              style={{ animationDelay: `${Math.min(a.i, 10) * 60}ms`, cursor: "pointer", transition: "opacity .12s", opacity: actif === null || actif === a.i ? 1 : 0.18 }}
              onPointerEnter={() => setActif(a.i)}
              onPointerLeave={() => setActif(null)}
            />
          ))}
          <text x={D / 2} y={D / 2 + 4 + decale} textAnchor="middle" style={{ fontSize: "26px", fontWeight: 650, fill: "var(--tb-ink)", letterSpacing: "-.02em" }}>
            {centreGrand}
          </text>
          <g ref={centreRef}>
            {centrePetit.map((ligne, k) => (
              <text key={k} x={D / 2} y={D / 2 + 21 + decale + k * 13} textAnchor="middle" style={{ fontSize: "11px", fill: "var(--tb-muted)" }}>
                {ligne}
              </text>
            ))}
          </g>
        </svg>
        {liste.length > 0 && (
          // La liste prend toute la hauteur de la carte et défile au-delà.
          <div className={repere ? "tb-legende-boite tb-defile" : "tb-legende-boite"}>
            <ul
              ref={listeRef}
              className="tb-legende"
              {...handlers}
            >
              {arcs.map((a) => (
                <li key={a.i} className={actif === a.i ? "tb-vu" : undefined} onPointerEnter={() => setActif(a.i)} onPointerLeave={() => setActif(null)}>
                  <i style={{ background: a.couleur }} />
                  <span title={a.client}>{a.client}</span>
                  <b>{pourcent(a.part)}</b>
                </li>
              ))}
            </ul>
            <Repere repere={repere} />
          </div>
        )}
      </div>
      {liste.length > 0 && (
        <p className="tb-nb-clients">
          {liste.length} client{liste.length > 1 ? "s" : ""} · {eurosEntiers(total)}
        </p>
      )}
    </div>
  );
}
