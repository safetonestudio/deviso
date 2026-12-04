"use client";

import { eurosEntiers } from "@/lib/format";

export type BarreAncienneteProps = {
  /** Montant TTC encore dans les délais. */
  aVenir: number;
  /** Montant TTC dont l'échéance est dépassée. */
  enRetard: number;
};

/** Ce que les clients doivent : une barre à deux segments proportionnels. Un segment nul n'est pas dessiné. */
export function BarreAnciennete({ aVenir, enRetard }: BarreAncienneteProps) {
  const parts = [
    { n: "À venir", v: aVenir, c: "var(--tb-s1)" },
    { n: "En retard", v: enRetard, c: "var(--tb-warn)" },
  ].filter((p) => p.v > 0);

  if (!parts.length) return <div className="tb-barre-age tb-vide">Rien à encaisser pour le moment.</div>;

  return (
    <div className="tb-barre-age" role="img" aria-label={parts.map((p) => `${eurosEntiers(p.v)} ${p.n.toLowerCase()}`).join(", ")}>
      {parts.map((p, i) => (
        <span
          key={p.n}
          className="tb-etire-x text-on-accent"
          title={`${p.n} : ${eurosEntiers(p.v)}`}
          style={{ flex: `${p.v} 1 0`, background: `linear-gradient(180deg, ${p.c}, color-mix(in srgb, ${p.c} 82%, var(--tb-surface)))`, animationDelay: `${i * 90}ms` }}
        >
          <em>{p.n}</em>
          <b>{eurosEntiers(p.v)}</b>
        </span>
      ))}
    </div>
  );
}
