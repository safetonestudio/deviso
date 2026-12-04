"use client";

import { useRef, useState } from "react";
import type { DelaiClient } from "@/lib/tableau-de-bord";
import { barreH, couleurClient, Infobulle, Pastille, useLargeur, type LigneTip, type TipEtat } from "./outils";

export type DelaisClientsProps = {
  clients: DelaiClient[];
  /** Délai de paiement que vous accordez le plus souvent, en jours ; null : pas de repère. */
  delaiCourant: number | null;
  /**
   * Clients rangés comme dans « Qui fait votre chiffre d'affaires » : chacun garde
   * la même couleur d'un graphique à l'autre.
   */
  ordreClients?: string[];
};

const jours = (n: number) => `${n} jour${n > 1 ? "s" : ""}`;

/** En combien de jours chaque client vous paie, face à votre délai. */
export function DelaisClients({ clients, delaiCourant, ordreClients = [] }: DelaisClientsProps) {
  const boite = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const largeur = useLargeur(boite, 620);
  const [tip, setTip] = useState<TipEtat | null>(null);

  const W = Math.max(300, largeur);
  const etroit = W < 480;
  // Colonne des noms, puis un écart, puis le cadre du graphique.
  const NOMS = etroit ? 112 : 168;
  const ECART = etroit ? 10 : 16;
  const PAD = 12;
  const L = NOMS + ECART + PAD;
  const R = (etroit ? 58 : 76) + PAD;
  const row = 38;
  const T = 30;
  const BAS = 22;
  const H = clients.length * row + T + BAS;
  const plusGrand = Math.max(0, ...clients.map((c) => c.jours), delaiCourant ?? 0);
  const xMax = Math.max(60, Math.ceil(plusGrand / 15) * 15);
  const x = (d: number) => L + (d / xMax) * (W - L - R);
  let pas = 15;
  while (xMax / pas > 6) pas *= 2;
  const reperes: number[] = [];
  for (let d = 0; d <= xMax; d += pas) if (d !== delaiCourant) reperes.push(d);
  if (!reperes.includes(xMax) && xMax !== delaiCourant) reperes.push(xMax);

  if (!clients.length) return <div className="tb-graphe" ref={boite} />;

  const couleur = (nom: string, i: number) => {
    const rang = ordreClients.indexOf(nom);
    return couleurClient(rang >= 0 ? rang : ordreClients.length + i);
  };

  const cadreX = NOMS + ECART;
  const cadreW = W - R + PAD - cadreX;
  const hautCadre = T - 6;
  const basCadre = H - BAS;

  function survole(i: number, cy: number) {
    const c = clients[i];
    const svg = svgRef.current;
    const k = svg ? svg.getBoundingClientRect().width / W : 1;
    const retard = c.retardMoyen !== null && c.retardMoyen > 0;
    const lignes: LigneTip[] = [
      { texte: c.client },
      { texte: `en moyenne, sur ${c.factures} facture${c.factures > 1 ? "s" : ""}`, couleur: couleur(c.client, i), valeur: jours(c.jours) },
    ];
    if (c.retardMoyen !== null) lignes.push({ texte: retard ? `${jours(Math.round(c.retardMoyen))} après l'échéance` : "dans les délais" });
    setTip({ x: x(c.jours) * k, y: (cy - 10) * k, lignes });
  }

  return (
    <div className="tb-graphe" ref={boite}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Délai moyen de paiement par client${delaiCourant !== null ? `, face à votre délai de ${jours(delaiCourant)}` : ""}`}>
        {/* Cadre du graphique, séparé de la colonne des noms. */}
        <rect x={cadreX} y={hautCadre} width={cadreW} height={basCadre - hautCadre} rx={10} fill="var(--tb-sunk)" stroke="var(--tb-line)" />
        {/* Bande « dans votre délai » de 0 au délai courant. */}
        {delaiCourant !== null && (
          <rect x={x(0)} y={hautCadre + 1} width={x(delaiCourant) - x(0)} height={basCadre - hautCadre - 2} fill="color-mix(in srgb, var(--tb-s1) 8%, transparent)" />
        )}
        {reperes.map((d) => (
          <g key={d}>
            <line x1={x(d)} x2={x(d)} y1={hautCadre + 1} y2={basCadre - 1} stroke="var(--tb-grid)" />
            <text x={x(d)} y={H - 6} textAnchor="middle">
              {d === xMax ? `${d} j` : String(d)}
            </text>
          </g>
        ))}
        {delaiCourant !== null && (
          <>
            <line x1={x(delaiCourant)} x2={x(delaiCourant)} y1={hautCadre} y2={basCadre} stroke="var(--tb-ink)" strokeWidth={1} opacity={0.35} />
            <Pastille x={x(delaiCourant)} y={hautCadre - 8} texte={etroit ? `Votre délai : ${delaiCourant} j` : `Votre délai : ${jours(delaiCourant)}`} fond="var(--tb-ink)" encre="var(--tb-surface)" ancre="middle" />
            <text x={x(delaiCourant)} y={H - 6} textAnchor="middle">
              {delaiCourant}
            </text>
          </>
        )}
        {clients.map((c, i) => {
          const cy = T + row / 2 + i * row;
          const retard = c.retardMoyen !== null && c.retardMoyen > 0;
          const col = couleur(c.client, i);
          const max = etroit ? 14 : 22;
          const nom = c.client.length > max ? `${c.client.slice(0, max - 1)}…` : c.client;
          const largeurBarre = Math.max(x(c.jours) - x(0), 3);
          return (
            <g key={c.client}>
              {i > 0 && <line x1={0} x2={NOMS} y1={cy - row / 2} y2={cy - row / 2} stroke="var(--tb-line)" />}
              <text x={0} y={cy + 4} textAnchor="start" style={{ fill: "var(--tb-ink)", fontSize: "13px" }}>
                <title>{c.client}</title>
                {nom}
              </text>
              <path d={barreH(x(0), cy - 8, largeurBarre, 16, 4)} fill={col} className="tb-etire-x" style={{ animationDelay: `${i * 70}ms` }} />
              {/* Valeur dans une colonne fixe, alignée à droite, hors du cadre. */}
              <text
                x={W}
                y={cy + 4}
                textAnchor="end"
                style={retard ? { fill: "var(--tb-warn-ink)", fontWeight: 600, fontSize: "13px" } : { fill: "var(--tb-ink)", fontSize: "13px" }}
              >
                {jours(c.jours)}
              </text>
              <rect x={0} y={cy - row / 2} width={W} height={row} fill="transparent" onPointerEnter={() => survole(i, cy)} onPointerLeave={() => setTip(null)} />
            </g>
          );
        })}
      </svg>
      <Infobulle tip={tip} />
    </div>
  );
}
