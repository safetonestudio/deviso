"use client";

import { useId, useRef, useState } from "react";
import { eurosEntiers } from "@/lib/format";
import { axeEuros, axeEurosPlein, barre, Degrade, echelle, idSvg, Infobulle, MOIS_COURTS, Pastille, useLargeur, type LigneTip, type TipEtat } from "./outils";

export type MoisCompareProps = {
  annee: number;
  /** 12 montants HT de l'année en cours (les mois à venir sont ignorés). */
  mois: number[];
  /** 12 montants HT de l'année précédente. */
  moisPrecedent: number[];
  /** Mois en cours, de 0 (janvier) à 11. */
  moisCourant: number;
};

const INITIALES = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

/** Chaque mois, comparé à l'an dernier : l'an dernier large et pâle derrière, cette année fine devant. */
export function MoisCompare({ annee, mois, moisPrecedent, moisCourant }: MoisCompareProps) {
  const boite = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const largeur = useLargeur(boite, 680);
  const id = idSvg(useId());
  const [tip, setTip] = useState<TipEtat | null>(null);
  const [actif, setActif] = useState<number | null>(null);

  const W = Math.max(300, largeur);
  const etroit = W < 500;
  const H = etroit ? 200 : 236;
  const L = etroit ? 54 : 62;
  const R = 8;
  const T = 22;
  const B = 24;
  const base = H - B;
  const bw = (W - L - R) / 12;

  const v = (i: number) => Math.max(0, mois[i] ?? 0);
  const p = (i: number) => Math.max(0, moisPrecedent[i] ?? 0);
  const aPrec = moisPrecedent.some((x) => x > 0);
  const maxV = Math.max(1, ...Array.from({ length: 12 }, (_, i) => Math.max(i <= moisCourant ? v(i) : 0, aPrec ? p(i) : 0)));
  // Haut de l'axe au plus près du meilleur mois, pour que les barres prennent la hauteur.
  const ech = echelle(maxV, 4, 1.04);
  const y = (val: number) => ((H - T - B) * val) / ech.haut;
  const graduations = [0, ech.haut / 2, ech.haut];
  const format = ech.haut >= 100000 ? axeEuros : axeEurosPlein;

  // Meilleure barre de l'année en cours.
  let meilleur = -1;
  for (let i = 0; i <= moisCourant && i < 12; i++) if (v(i) > 0 && (meilleur < 0 || v(i) > v(meilleur))) meilleur = i;

  const gAnnee = `an${id}`;

  function survole(i: number) {
    const svg = svgRef.current;
    const k = svg ? svg.getBoundingClientRect().width / W : 1;
    const passe = i <= moisCourant;
    const lignes: LigneTip[] = [{ texte: MOIS_COURTS[i] + (i === moisCourant ? " (mois en cours)" : "") }];
    if (passe) lignes.push({ texte: `en ${annee}`, couleur: "var(--tb-s1)", valeur: eurosEntiers(v(i)) });
    if (aPrec) lignes.push({ texte: `en ${annee - 1}`, couleur: "var(--tb-prev)", valeur: eurosEntiers(p(i)) });
    if (passe && aPrec && p(i) > 0) {
      const pct = Math.round(((v(i) - p(i)) / p(i)) * 100);
      lignes.push({ texte: `${pct > 0 ? "+" : ""}${pct} % sur un an` });
    }
    setActif(i);
    setTip({ x: (L + i * bw + bw / 2) * k, y: (base - y(Math.max(passe ? v(i) : 0, aPrec ? p(i) : 0)) - 4) * k, lignes });
  }
  function quitte() {
    setActif(null);
    setTip(null);
  }

  return (
    <div className="tb-graphe" ref={boite}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Chiffre d'affaires de chaque mois, ${annee}${aPrec ? ` comparé à ${annee - 1}` : ""}`}
      >
        <defs>
          <Degrade id={gAnnee} couleur="var(--tb-s1)" o1={1} o2={0.7} />
        </defs>
        {graduations.map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={base - y(g)} y2={base - y(g)} stroke={g ? "var(--tb-grid)" : "var(--tb-line-2)"} />
            <text x={L - 10} y={base - y(g) + 4} textAnchor="end">
              {format(g)}
            </text>
          </g>
        ))}
        {actif !== null && <rect x={L + actif * bw + 1} y={T - 8} width={bw - 2} height={base - T + 8} rx={8} fill="var(--tb-ink)" opacity={0.05} />}
        {Array.from({ length: 12 }, (_, i) => {
          const cx = L + i * bw + bw / 2;
          const wf = Math.min(88, bw * 0.8);
          const w = Math.min(60, bw * 0.56);
          const courant = i === moisCourant;
          return (
            <g key={i}>
              {/* L'an dernier en fond, plus large et pâle ; cette année devant, pleine. */}
              {aPrec && p(i) > 0 && (
                <path d={barre(cx - wf / 2, base - y(p(i)), wf, Math.max(y(p(i)), 1), 6)} fill="var(--tb-prev)" opacity={0.5} className="tb-pousse" style={{ animationDelay: `${i * 30}ms` }} />
              )}
              {i <= moisCourant && (
                <path
                  d={barre(cx - w / 2, base - y(v(i)), w, Math.max(y(v(i)), 1), 5)}
                  fill={`url(#${gAnnee})`}
                  opacity={courant ? 0.45 : 1}
                  className="tb-pousse"
                  style={{ animationDelay: `${i * 30 + 80}ms` }}
                />
              )}
              <text x={cx} y={H - 6} textAnchor="middle" className={courant ? "tb-fort" : undefined} style={courant ? { fill: "var(--tb-s1)" } : undefined}>
                {etroit ? INITIALES[i] : MOIS_COURTS[i].replace(".", "")}
              </text>
              <rect x={L + i * bw} y={T - 8} width={bw} height={base - T + 8} fill="transparent" onPointerEnter={() => survole(i)} onPointerLeave={quitte} />
            </g>
          );
        })}
        {meilleur >= 0 && (
          <Pastille x={L + meilleur * bw + bw / 2} y={base - y(v(meilleur)) - 12} texte={eurosEntiers(v(meilleur))} fond="var(--tb-s1)" encre="var(--tb-surface)" ancre="middle" />
        )}
      </svg>
      <Infobulle tip={tip} />
    </div>
  );
}
