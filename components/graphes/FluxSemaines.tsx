"use client";

import { useId, useRef, useState } from "react";
import { eurosEntiers } from "@/lib/format";
import type { Apport, Semaine } from "@/lib/tableau-de-bord";
import { axeEurosPlein, barre, Degrade, echelle, idSvg, Infobulle, jourCourt, useLargeur, type LigneTip, type TipEtat } from "./outils";

export type FluxSemainesProps = {
  /** 16 semaines : 8 passées (la semaine en cours comprise), puis 8 à venir. */
  semaines: Semaine[];
};

/** Détail par client : trois au plus, puis « et N autres ». */
function detail(titre: string, couleur: string, total: number, apports: Apport[]): LigneTip[] {
  const lignes: LigneTip[] = [{ texte: titre, couleur, valeur: eurosEntiers(total) }];
  apports.slice(0, 3).forEach((a) => lignes.push({ texte: a.client, valeur: eurosEntiers(a.montant), sous: true }));
  if (apports.length > 3) {
    const reste = apports.slice(3);
    lignes.push({ texte: `et ${reste.length} autre${reste.length > 1 ? "s" : ""}`, valeur: eurosEntiers(reste.reduce((s, a) => s + a.montant, 0)), sous: true });
  }
  return lignes;
}

/** L'argent qui entre, semaine par semaine : encaissé, en retard, attendu. */
export function FluxSemaines({ semaines }: FluxSemainesProps) {
  const boite = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const largeur = useLargeur(boite);
  const id = idSvg(useId());
  const [tip, setTip] = useState<TipEtat | null>(null);
  const [actif, setActif] = useState<number | null>(null);

  const W = Math.max(300, largeur);
  const etroit = W < 560;
  const H = etroit ? 250 : 300;
  const L = etroit ? 54 : 62;
  const R = 8;
  const T = 46;
  const B = 28;
  const n = Math.max(semaines.length, 1);
  const nPassees = semaines.filter((s) => s.passee).length;
  const bw = (W - L - R) / n;
  const base = H - B;
  const mid = L + nPassees * bw;

  const totaux = semaines.map((s) => s.encaisse + s.enRetard + s.attendu);
  // Le haut de l'axe suit la plus grosse semaine au plus près (pas de 1, 2, 2,5 ou 5),
  // pour que les barres occupent la hauteur quelle que soit l'activité.
  const ech = echelle(Math.max(100, ...totaux), 4, 1.04);
  const y = (v: number) => ((H - T - B) * v) / ech.haut;
  /** Hauteur dessinée : une semaine qui a rapporté quelque chose reste visible. */
  const hBarre = (v: number) => Math.max(y(v), 4);
  const graduations = Array.from({ length: ech.n + 1 }, (_, i) => i * ech.pas);

  const encaisse = semaines.reduce((s, x) => s + x.encaisse, 0);
  const arecevoir = semaines.reduce((s, x) => s + x.enRetard + x.attendu, 0);
  const enRetardTotal = semaines.reduce((s, x) => s + x.enRetard, 0);
  const derniere = semaines[semaines.length - 1];
  const dateFin = derniere
    ? new Date(Date.parse(`${derniere.debut}T00:00:00Z`) + 6 * 86_400_000).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" }).replace(/^1 /, "1er ")
    : "";

  const gEnc = `enc${id}`;
  const gRet = `ret${id}`;
  const gAtt = `att${id}`;

  function survole(i: number) {
    const s = semaines[i];
    const svg = svgRef.current;
    const k = svg ? svg.getBoundingClientRect().width / W : 1;
    const lignes: LigneTip[] = [{ texte: `Semaine du ${jourCourt(s.debut)}` }];
    if (s.encaisse) lignes.push(...detail("Encaissé", "var(--tb-s1)", s.encaisse, s.detail.encaisse));
    if (s.enRetard) lignes.push(...detail("En retard", "var(--tb-warn)", s.enRetard, s.detail.enRetard));
    if (s.attendu) lignes.push(...detail("Attendu", "var(--tb-s7)", s.attendu, s.detail.attendu));
    if (lignes.length === 1) lignes.push({ texte: s.passee ? "Aucun paiement reçu" : "Aucun paiement attendu" });
    setActif(i);
    setTip({ x: (L + i * bw + bw / 2) * k, y: Math.max(52, base - y(totaux[i]) - 4) * k, lignes });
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
        aria-label={`${eurosEntiers(encaisse)} encaissés ces ${nPassees} dernières semaines ; ${eurosEntiers(arecevoir)} à recevoir${enRetardTotal ? `, dont ${eurosEntiers(enRetardTotal)} en retard` : ""}.`}
      >
        <defs>
          <Degrade id={gEnc} couleur="var(--tb-s1)" o1={1} o2={0.72} />
          <Degrade id={gRet} couleur="var(--tb-warn)" o1={1} o2={0.75} />
          <Degrade id={gAtt} couleur="var(--tb-s7)" o1={1} o2={0.72} />
        </defs>
        {graduations.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={base - y(v)} y2={base - y(v)} stroke={v ? "var(--tb-grid)" : "var(--tb-line-2)"} />
            <text x={L - 10} y={base - y(v) + 4} textAnchor="end">
              {axeEurosPlein(v)}
            </text>
          </g>
        ))}
        {/* Séparation entre le passé et l'à-venir. */}
        <line x1={mid} x2={mid} y1={6} y2={base} stroke="var(--tb-line-2)" strokeWidth={1} />
        <text x={mid - 12} y={20} textAnchor="end" className="tb-lbl">
          {etroit ? "Encaissé" : `Encaissé ces ${nPassees} semaines`}
        </text>
        <text x={mid - 12} y={38} textAnchor="end" className="tb-fort" style={{ fontSize: "15px" }}>
          {eurosEntiers(encaisse)}
        </text>
        <text x={mid + 12} y={20} textAnchor="start" className="tb-lbl">
          {etroit ? "À recevoir" : `À recevoir d'ici le ${dateFin}`}
        </text>
        <text x={mid + 12} y={38} textAnchor="start" className="tb-fort" style={{ fontSize: "15px" }}>
          {eurosEntiers(arecevoir)}
        </text>
        {actif !== null && <rect x={L + actif * bw + 2} y={6} width={bw - 4} height={base - 6} rx={8} fill="var(--tb-ink)" opacity={0.05} />}
        {semaines.map((s, i) => {
          const cx = L + i * bw + bw / 2;
          const w = Math.min(30, bw * 0.62);
          const x0 = cx - w / 2;
          let haut = base;
          const segments: { v: number; fill: string }[] = [
            { v: s.encaisse, fill: `url(#${gEnc})` },
            { v: s.enRetard, fill: `url(#${gRet})` },
            { v: s.attendu, fill: `url(#${gAtt})` },
          ];
          return (
            <g key={s.debut}>
              {segments.map((seg, j) => {
                if (!seg.v) return null;
                const h = hBarre(seg.v);
                haut -= h;
                return <path key={j} d={barre(x0, haut + 1, w, Math.max(h - 1, 1), 6)} fill={seg.fill} className="tb-pousse" style={{ animationDelay: `${i * 35}ms` }} />;
              })}
              {(s.enRetard > 0 || s.attendu > 0) && (
                <text x={cx} y={haut - 8} textAnchor="middle" className="tb-fort">
                  {eurosEntiers(s.enRetard + s.attendu)}
                </text>
              )}
              {i % (etroit ? 4 : 2) === 0 && (
                <text x={cx} y={H - 8} textAnchor="middle">
                  {jourCourt(s.debut)}
                </text>
              )}
              <rect x={L + i * bw} y={6} width={bw} height={base - 6} fill="transparent" onPointerEnter={() => survole(i)} onPointerLeave={quitte} />
            </g>
          );
        })}
      </svg>
      <Infobulle tip={tip} />
    </div>
  );
}
