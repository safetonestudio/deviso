"use client";

import { useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { eurosEntiers } from "@/lib/format";
import { axeEuros, Degrade, echelle, idSvg, Infobulle, lisse, MOIS_COURTS, Pastille, useLargeur, type TipEtat } from "./outils";

export type CourbeCumulProps = {
  annee: number;
  /** Cumul HT à la fin de chaque jour, de l'année en cours, jusqu'à aujourd'hui inclus. */
  jours: number[];
  /** Cumul HT de l'année précédente, complète. */
  joursPrecedent: number[];
  /** Fin d'année prévue ; null : rien n'est dessiné. */
  prevision: number | null;
  seuil: { montant: number; libelle: string } | null;
};

const bissextile = (a: number) => (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;

/** Chiffre d'affaires cumulé depuis le 1er janvier, face à l'an dernier, au seuil et à la prévision. */
export function CourbeCumul({ annee, jours, joursPrecedent, prevision, seuil }: CourbeCumulProps) {
  const boite = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const largeur = useLargeur(boite);
  const id = idSvg(useId());
  const [tip, setTip] = useState<TipEtat | null>(null);
  const [survol, setSurvol] = useState<number | null>(null);

  const nJ = bissextile(annee) ? 366 : 365;
  // Rang (en jours écoulés) de la fin de chaque mois : 31, 59, 90...
  const finMois = useMemo(() => {
    const d0 = Date.UTC(annee, 0, 1);
    return Array.from({ length: 12 }, (_, i) => Math.round((Date.UTC(annee, i + 1, 1) - d0) / 86_400_000));
  }, [annee]);

  const aujourdhui = jours.length - 1;
  const total = aujourdhui >= 0 ? jours[aujourdhui] : 0;
  const aPrec = joursPrecedent.some((v) => v !== 0);
  const prec = (k: number) => (joursPrecedent.length ? joursPrecedent[Math.min(Math.max(k, 0), joursPrecedent.length - 1)] : 0);

  const W = Math.max(280, largeur);
  const etroit = W < 520;
  const H = etroit ? 230 : 310;
  const L = etroit ? 40 : 46;
  const R = etroit ? 12 : 84;
  const T = 16;
  const B = 30;

  const maxV = Math.max(1, ...(jours.length ? [Math.max(...jours)] : []), aPrec ? Math.max(...joursPrecedent) : 0, prevision ?? 0, seuil?.montant ?? 0);
  const ech = echelle(maxV, 5);
  const maxY = ech.haut;
  const xs = (d: number) => L + (d / nJ) * (W - L - R);
  const ys = (v: number) => T + (1 - v / maxY) * (H - T - B);
  const debMois = (i: number) => (i === 0 ? 0 : finMois[i - 1]);

  if (aujourdhui < 0) return <div className="tb-cadre-graphe"><div className="tb-graphe" ref={boite} /></div>;

  const moisCourant = new Date(Date.UTC(annee, 0, 1 + aujourdhui)).getUTCMonth();
  const xAuj = xs(aujourdhui + 1);

  // Courbe de l'année : par les fins de mois écoulés, puis aujourd'hui.
  const p1: [number, number][] = [[xs(0), ys(0)]];
  for (let i = 0; i < 12; i++) if (finMois[i] - 1 < aujourdhui) p1.push([xs(finMois[i]), ys(jours[finMois[i] - 1])]);
  p1.push([xAuj, ys(total)]);
  const d1 = lisse(p1);
  // Année précédente : par ses fins de mois.
  const p0: [number, number][] = [[xs(0), ys(0)], ...finMois.map((f): [number, number] => [xs(f), ys(prec(f - 1))])];

  const graduations = Array.from({ length: ech.n + 1 }, (_, i) => i * ech.pas);

  const libelleAria =
    `Chiffre d'affaires depuis le 1er janvier : ${eurosEntiers(total)} en ${annee}` +
    (aPrec ? `, ${eurosEntiers(prec(aujourdhui))} à la même date en ${annee - 1}` : "") +
    (seuil ? `. ${seuil.libelle} ${eurosEntiers(seuil.montant)}.` : ".");

  function surPointeur(e: PointerEvent<SVGRectElement>) {
    const svg = svgRef.current;
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    const mx = ((e.clientX - r.left) * W) / r.width;
    const k = Math.max(0, Math.min(aujourdhui, Math.round(((mx - L) / (W - L - R)) * nJ) - 1));
    const a = jours[k];
    const p = prec(k);
    const date = new Date(Date.UTC(annee, 0, 1 + k)).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" });
    const lignes: TipEtat["lignes"] = [
      { texte: date },
      { texte: String(annee), couleur: "var(--tb-s1)", valeur: eurosEntiers(a) },
    ];
    if (aPrec) {
      lignes.push({ texte: String(annee - 1), couleur: "var(--tb-faint)", valeur: eurosEntiers(p) });
      if (p > 0) {
        const pct = Math.round(((a - p) / p) * 100);
        lignes.push({ texte: `${pct > 0 ? "+" : ""}${pct} % sur un an` });
      }
    }
    // Chiffre d'affaires du mois survolé (à ce jour pour le mois en cours), et le même mois l'an dernier.
    const m = new Date(Date.UTC(annee, 0, 1 + k)).getUTCMonth();
    const avant = (cumul: (j: number) => number) => (m === 0 ? 0 : cumul(finMois[m - 1] - 1));
    const finM = Math.min(finMois[m] - 1, aujourdhui);
    const nomMois = new Date(Date.UTC(annee, m, 1)).toLocaleDateString("fr-FR", { month: "long", timeZone: "UTC" });
    const enCours = finMois[m] - 1 > aujourdhui;
    lignes.push({ texte: `CA de ${nomMois}${enCours ? ", à ce jour" : ""}`, valeur: eurosEntiers(jours[finM] - avant((j) => jours[j])) });
    if (aPrec) lignes.push({ texte: `${nomMois} ${annee - 1}`, valeur: eurosEntiers(prec(finMois[m] - 1) - avant(prec)), sous: true });
    const k2 = r.width / W;
    setSurvol(k);
    setTip({ x: xs(k + 1) * k2, y: (Math.min(ys(a), aPrec ? ys(p) : Infinity) - 8) * k2, lignes });
  }
  function quitte() {
    setTip(null);
    setSurvol(null);
  }

  return (
    <div className="tb-cadre-graphe">
      <div className="tb-graphe" ref={boite}>
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={libelleAria}>
          <defs>
            <Degrade id={`aire${id}`} couleur="var(--tb-s1)" o1={0.26} o2={0.01} />
          </defs>
          {/* Un mois sur deux légèrement teinté : on repère les mois d'un coup d'oeil. */}
          {Array.from({ length: 6 }, (_, j) => 2 * j + 1).map((i) => (
            <rect key={i} x={xs(debMois(i))} y={T} width={xs(finMois[i]) - xs(debMois(i))} height={H - T - B} fill="var(--tb-ink)" opacity={0.018} />
          ))}
          {/* Survol : le bloc du mois pointé ressort en gris. */}
          {survol !== null && (() => {
            const m = new Date(Date.UTC(annee, 0, 1 + survol)).getUTCMonth();
            return <rect x={xs(debMois(m)) + 1} y={T} width={xs(finMois[m]) - xs(debMois(m)) - 2} height={H - T - B} rx={6} fill="var(--tb-ink)" opacity={0.06} />;
          })()}
          {graduations.map((v, i) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={ys(v)} y2={ys(v)} stroke={v ? "var(--tb-grid)" : "var(--tb-line-2)"} />
              {(!etroit || i % 2 === 0) && (
                <text x={L - 8} y={ys(v) + 4} textAnchor="end">
                  {axeEuros(v)}
                </text>
              )}
            </g>
          ))}
          {MOIS_COURTS.map((m, i) => {
            if (etroit && i % 3) return null;
            const courant = i === moisCourant;
            return (
              <text
                key={m}
                x={xs(debMois(i) + (finMois[i] - debMois(i)) / 2)}
                y={H - 10}
                textAnchor="middle"
                className={courant ? "tb-fort" : undefined}
                style={courant ? { fill: "var(--tb-s1)" } : undefined}
              >
                {m.replace(".", "")}
              </text>
            );
          })}
          {/* Seuil : trait plein, nom en pastille à gauche. */}
          {seuil && (
            <>
              <line x1={L} x2={W - R} y1={ys(seuil.montant)} y2={ys(seuil.montant)} stroke="var(--tb-warn)" strokeWidth={1.25} opacity={0.75} />
              <Pastille x={L + 10} y={ys(seuil.montant) + 4} texte={`${seuil.libelle} · ${eurosEntiers(seuil.montant)}`} fond="var(--tb-warn-tint)" encre="var(--tb-warn-ink)" />
            </>
          )}
          {/* Année précédente : trait plein, pâle. */}
          {aPrec && <path d={lisse(p0)} fill="none" stroke="var(--tb-faint)" strokeWidth={1.75} opacity={0.55} strokeLinecap="round" className="tb-apparait" />}
          {/* Année en cours : aire en dégradé et courbe lissée. */}
          <path d={`${d1} L${xAuj},${ys(0)} L${xs(0)},${ys(0)} Z`} fill={`url(#aire${id})`} className="tb-apparait" />
          <path d={d1} pathLength={1} fill="none" stroke="var(--tb-s1)" strokeWidth={2.75} strokeLinejoin="round" strokeLinecap="round" className="tb-trace" />
          {/* Fin d'année prévue : prolongement en trait clair, valeur au bout. */}
          {prevision !== null && (
            <>
              <path d={`M${xAuj},${ys(total)} L${xs(nJ)},${ys(prevision)}`} fill="none" stroke="var(--tb-s1)" strokeWidth={2.5} strokeLinecap="round" opacity={0.3} className="tb-apparait" />
              <circle cx={xs(nJ)} cy={ys(prevision)} r={3.5} fill="var(--tb-surface)" stroke="var(--tb-s1)" strokeWidth={1.75} opacity={0.7} className="tb-apparait" />
              {!etroit && (
                <>
                  <text x={xs(nJ) + 12} y={ys(prevision) - 2} textAnchor="start" className="tb-fort tb-apparait" style={{ fill: "var(--tb-muted)", fontSize: "12.5px" }}>
                    {eurosEntiers(prevision)}
                  </text>
                  <text x={xs(nJ) + 12} y={ys(prevision) + 13} textAnchor="start" className="tb-lbl tb-apparait" style={{ fontSize: "11px" }}>
                    prévision
                  </text>
                </>
              )}
            </>
          )}
          {/* Aujourd'hui : fil vertical, point avec halo, valeur en pastille. */}
          <line x1={xAuj} x2={xAuj} y1={ys(total)} y2={ys(0)} stroke="var(--tb-s1)" strokeWidth={1.25} opacity={0.3} />
          <circle cx={xAuj} cy={ys(total)} r={11} fill="var(--tb-s1)" opacity={0.14} />
          <circle cx={xAuj} cy={ys(total)} r={5.5} fill="var(--tb-s1)" stroke="var(--tb-surface)" strokeWidth={2.5} />
          {!etroit && <Pastille x={xAuj - 20} y={ys(total) - 16} texte={`Aujourd'hui · ${eurosEntiers(total)}`} fond="var(--tb-s1)" encre="var(--tb-surface)" ancre="end" />}
          {/* Survol : réticule fin, un point sur chaque courbe, au jour près. */}
          {survol !== null && (
            <>
              <line x1={xs(survol + 1)} x2={xs(survol + 1)} y1={T} y2={H - B} stroke="var(--tb-ink)" strokeWidth={1} opacity={0.14} />
              {aPrec && <circle cx={xs(survol + 1)} cy={ys(prec(survol))} r={3.5} fill="var(--tb-faint)" stroke="var(--tb-surface)" strokeWidth={2} />}
              <circle cx={xs(survol + 1)} cy={ys(jours[survol])} r={5} fill="var(--tb-s1)" stroke="var(--tb-surface)" strokeWidth={2.5} />
            </>
          )}
          <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="transparent" style={{ touchAction: "pan-y" }} onPointerMove={surPointeur} onPointerDown={surPointeur} onPointerLeave={quitte} />
        </svg>
        <Infobulle tip={tip} />
      </div>
    </div>
  );
}
