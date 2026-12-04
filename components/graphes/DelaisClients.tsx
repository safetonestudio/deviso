"use client";

import { useRef, useState } from "react";
import type { DelaiClient } from "@/lib/tableau-de-bord";
import { Infobulle, Pastille, useLargeur, type LigneTip, type TipEtat } from "./outils";

export type DelaisClientsProps = {
  clients: DelaiClient[];
  /** Délai de paiement que vous accordez le plus souvent, en jours ; null : pas de repère. */
  delaiCourant: number | null;
};

const jours = (n: number) => `${n} jour${n > 1 ? "s" : ""}`;

/** En combien de jours chaque client vous paie, face à votre délai. */
export function DelaisClients({ clients, delaiCourant }: DelaisClientsProps) {
  const boite = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const largeur = useLargeur(boite, 620);
  const [tip, setTip] = useState<TipEtat | null>(null);

  const W = Math.max(300, largeur);
  const etroit = W < 480;
  const L = etroit ? 120 : 156;
  const R = etroit ? 58 : 76;
  const row = 38;
  const T = 28;
  const H = clients.length * row + T + 22;
  const plusGrand = Math.max(0, ...clients.map((c) => c.jours), delaiCourant ?? 0);
  const xMax = Math.max(60, Math.ceil(plusGrand / 15) * 15);
  const x = (d: number) => L + (d / xMax) * (W - L - R);
  let pas = 15;
  while (xMax / pas > 6) pas *= 2;
  const reperes: number[] = [];
  for (let d = 0; d <= xMax; d += pas) if (d !== delaiCourant) reperes.push(d);
  if (!reperes.includes(xMax) && xMax !== delaiCourant) reperes.push(xMax);

  if (!clients.length) return <div className="tb-graphe" ref={boite} />;

  function survole(i: number, cy: number) {
    const c = clients[i];
    const svg = svgRef.current;
    const k = svg ? svg.getBoundingClientRect().width / W : 1;
    const retard = c.retardMoyen !== null && c.retardMoyen > 0;
    const lignes: LigneTip[] = [
      { texte: c.client },
      { texte: `en moyenne, sur ${c.factures} facture${c.factures > 1 ? "s" : ""}`, couleur: retard ? "var(--tb-warn)" : "var(--tb-s1)", valeur: jours(c.jours) },
    ];
    if (c.retardMoyen !== null) lignes.push({ texte: retard ? `${jours(Math.round(c.retardMoyen))} après l'échéance` : "dans les délais" });
    setTip({ x: x(c.jours) * k, y: (cy - 10) * k, lignes });
  }

  return (
    <div className="tb-graphe" ref={boite}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Délai moyen de paiement par client${delaiCourant !== null ? `, face à votre délai de ${jours(delaiCourant)}` : ""}`}>
        {/* Bande « dans votre délai » de 0 au délai courant. */}
        {delaiCourant !== null && (
          <rect x={x(0)} y={T - 4} width={x(delaiCourant) - x(0)} height={H - 22 - T + 4} rx={8} fill="color-mix(in srgb, var(--tb-s1) 10%, transparent)" />
        )}
        {reperes.map((d) => (
          <g key={d}>
            <line x1={x(d)} x2={x(d)} y1={T} y2={H - 22} stroke="var(--tb-grid)" />
            <text x={x(d)} y={H - 6} textAnchor="middle">
              {d === xMax ? `${d} j` : String(d)}
            </text>
          </g>
        ))}
        {delaiCourant !== null && (
          <>
            <line x1={x(delaiCourant)} x2={x(delaiCourant)} y1={T - 4} y2={H - 22} stroke="var(--tb-ink)" strokeWidth={1} opacity={0.35} />
            <Pastille x={x(delaiCourant)} y={T - 12} texte={etroit ? `Votre délai : ${delaiCourant} j` : `Votre délai : ${jours(delaiCourant)}`} fond="var(--tb-ink)" encre="var(--tb-surface)" ancre="middle" />
            <text x={x(delaiCourant)} y={H - 6} textAnchor="middle">
              {delaiCourant}
            </text>
          </>
        )}
        {clients.map((c, i) => {
          const cy = T + row / 2 + i * row;
          const retard = c.retardMoyen !== null && c.retardMoyen > 0;
          const col = retard ? "var(--tb-warn)" : "var(--tb-s1)";
          const nom = etroit && c.client.length > 15 ? `${c.client.slice(0, 14)}…` : !etroit && c.client.length > 23 ? `${c.client.slice(0, 22)}…` : c.client;
          return (
            <g key={c.client}>
              {i > 0 && <line x1={0} x2={W} y1={cy - row / 2} y2={cy - row / 2} stroke="var(--tb-line)" />}
              <text x={0} y={cy + 4} textAnchor="start" style={{ fill: "var(--tb-ink)", fontSize: "13px" }}>
                {nom}
              </text>
              <rect x={x(0)} y={cy - 1.25} width={Math.max(x(c.jours) - x(0), 2)} height={2.5} rx={1.25} fill={col} className="tb-etire-x" style={{ animationDelay: `${i * 70}ms` }} />
              <circle cx={x(c.jours)} cy={cy} r={10} fill={col} opacity={0.16} className="tb-apparait" style={{ animationDelay: `${300 + i * 70}ms` }} />
              <circle cx={x(c.jours)} cy={cy} r={6} fill={col} stroke="var(--tb-surface)" strokeWidth={2} className="tb-apparait" style={{ animationDelay: `${300 + i * 70}ms` }} />
              {/* Valeur dans une colonne fixe, alignée à droite. */}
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
