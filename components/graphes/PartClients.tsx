"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { eurosEntiers } from "@/lib/format";
import type { Apport } from "@/lib/tableau-de-bord";
import { couleurClient, useLargeur } from "./outils";

export type PartClientsProps = {
  clients: Apport[];
};

const D = 176;
const RAYON = 68;
const EPAISSEUR = 24;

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

  // Défilement de la liste : à la molette (natif) ou en cliquant-glissant dessus.
  // La barre à droite n'est qu'un repère : elle montre qu'il y a d'autres clients plus bas.
  const listeRef = useRef<HTMLUListElement>(null);
  const [repere, setRepere] = useState<{ haut: number; taille: number } | null>(null);
  const glisse = useRef<{ y: number; depart: number; bouge: boolean } | null>(null);

  const majRepere = useCallback(() => {
    const ul = listeRef.current;
    if (!ul) return;
    const { scrollHeight: total, clientHeight: vue, scrollTop } = ul;
    if (total <= vue + 1) return setRepere(null);
    const taille = Math.max((vue / total) * 100, 12);
    setRepere({ haut: (scrollTop / (total - vue)) * (100 - taille), taille });
  }, []);

  useEffect(() => {
    majRepere();
    const ul = listeRef.current;
    if (!ul || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(majRepere);
    ro.observe(ul);
    return () => ro.disconnect();
  }, [majRepere, liste.length]);

  function appuie(e: React.PointerEvent<HTMLUListElement>) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    glisse.current = { y: e.clientY, depart: e.currentTarget.scrollTop, bouge: false };
  }
  function deplace(e: React.PointerEvent<HTMLUListElement>) {
    const g = glisse.current;
    if (!g) return;
    const dy = e.clientY - g.y;
    if (!g.bouge && Math.abs(dy) < 3) return;
    if (!g.bouge) {
      g.bouge = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    e.currentTarget.scrollTop = g.depart - dy;
  }
  function relache(e: React.PointerEvent<HTMLUListElement>) {
    if (glisse.current?.bouge && e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    glisse.current = null;
  }

  const nom = (n: string) => (n.length > 18 ? `${n.slice(0, 17)}…` : n);
  const centreGrand = liste.length ? pourcent(actif === null ? liste[0].montant / total : arcs[actif].part) : "0 %";
  const centrePetit = liste.length ? (actif === null ? "1er client" : nom(liste[actif].client)) : "aucun client";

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
          <text x={D / 2} y={D / 2 + 4} textAnchor="middle" style={{ fontSize: "26px", fontWeight: 650, fill: "var(--tb-ink)", letterSpacing: "-.02em" }}>
            {centreGrand}
          </text>
          <text x={D / 2} y={D / 2 + 22} textAnchor="middle" style={{ fontSize: "11.5px", fill: "var(--tb-muted)" }}>
            {centrePetit}
          </text>
        </svg>
        {liste.length > 0 && (
          // La liste prend toute la hauteur de la carte et défile au-delà.
          <div className={repere ? "tb-legende-boite tb-defile" : "tb-legende-boite"}>
            <ul
              ref={listeRef}
              className="tb-legende"
              onScroll={majRepere}
              onPointerDown={appuie}
              onPointerMove={deplace}
              onPointerUp={relache}
              onPointerCancel={relache}
            >
              {arcs.map((a) => (
                <li key={a.i} className={actif === a.i ? "tb-vu" : undefined} onPointerEnter={() => setActif(a.i)} onPointerLeave={() => setActif(null)}>
                  <i style={{ background: a.couleur }} />
                  <span title={a.client}>{a.client}</span>
                  <b>{pourcent(a.part)}</b>
                </li>
              ))}
            </ul>
            {repere && (
              <span className="tb-repere" aria-hidden>
                <i style={{ top: `${repere.haut}%`, height: `${repere.taille}%` }} />
              </span>
            )}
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
