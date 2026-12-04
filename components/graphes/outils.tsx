"use client";

/**
 * Outils communs des graphiques de l'Accueil et de l'Activité.
 * Portés de la maquette approuvée ; les couleurs viennent des jetons --tb-*
 * (app/globals.css), donc elles suivent le thème clair ou sombre.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent as PointerEventReact, type ReactNode, type RefObject } from "react";
import { eurosEntiers } from "@/lib/format";

// ── Dessin ──────────────────────────────────────────────────────────────────

/** Barre aux coins du haut arrondis, posée sur la ligne de base. */
export function barre(x: number, y: number, w: number, h: number, r: number): string {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** Barre horizontale partant de l'axe à gauche, bout droit arrondi. */
export function barreH(x: number, y: number, w: number, h: number, r: number): string {
  r = Math.min(r, w, h / 2);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
}

/** Courbe lissée qui reste monotone (Fritsch-Carlson) : pas de bosse qui invente une baisse. */
export function lisse(P: [number, number][]): string {
  if (P.length < 3) return "M" + P.map((p) => p.join(",")).join("L");
  const n = P.length;
  const dx: number[] = [];
  const dy: number[] = [];
  const m: number[] = [];
  const t: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = P[i + 1][0] - P[i][0];
    dy[i] = P[i + 1][1] - P[i][1];
    m[i] = dy[i] / dx[i];
  }
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  let d = `M${P[0][0]},${P[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${P[i][0] + h},${P[i][1] + h * t[i]} ${P[i + 1][0] - h},${P[i + 1][1] - h * t[i + 1]} ${P[i + 1][0]},${P[i + 1][1]}`;
  }
  return d;
}

/**
 * Une couleur par client, sans limite : les 8 premières viennent de la palette
 * validée, les suivantes tournent sur le cercle des teintes (angle d'or) en
 * alternant la clarté.
 */
export function couleurClient(i: number): string {
  if (i < 8) return `var(--tb-s${i + 1})`;
  const h = (i * 137.508 + 20) % 360;
  const l = [0.66, 0.56, 0.74][i % 3];
  return `oklch(${l} .15 ${h.toFixed(1)})`;
}

/** Axe des euros, format court : « 10 k€ », « 2,5 k€ », « 0 ». */
export function axeEuros(v: number): string {
  if (v === 0) return "0";
  if (Math.abs(v) < 1000) return `${v} €`;
  return `${(v / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} k€`;
}

/** Axe des euros, montant entier : « 2 500 € ». */
export function axeEurosPlein(v: number): string {
  return eurosEntiers(v);
}

/**
 * Échelle ronde : le plus petit pas « rond » (1, 2, 2,5 ou 5 fois une puissance
 * de dix) qui couvre `max * marge` en au plus `maxIntervalles` intervalles.
 */
export function echelle(max: number, maxIntervalles: number, marge = 1): { pas: number; n: number; haut: number } {
  const m = Math.max(max * marge, 1);
  for (let k = 0; k < 15; k++) {
    for (const b of [1, 2, 2.5, 5]) {
      const pas = b * 10 ** k;
      const n = Math.ceil(m / pas);
      if (n <= maxIntervalles) return { pas, n, haut: n * pas };
    }
  }
  return { pas: m, n: 1, haut: m };
}

export const MOIS_COURTS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

/** « 12 oct. » à partir d'un jour « AAAA-MM-JJ ». */
export function jourCourt(j: string): string {
  return new Date(`${j}T00:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
}

// ── Mesure ──────────────────────────────────────────────────────────────────

/** Largeur du conteneur, suivie à chaque redimensionnement. */
export function useLargeur(ref: RefObject<HTMLElement | null>, initiale = 700): number {
  const [w, setW] = useState(initiale);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mesure = () => {
      const c = el.clientWidth;
      if (c > 0) setW(Math.round(c));
    };
    mesure();
    const ro = new ResizeObserver(mesure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/**
 * Liste qui défile à la molette (natif) ou en cliquant-glissant, avec un repère
 * purement visuel à droite. `deps` : ce qui change la hauteur du contenu.
 */
export function useDefilement<T extends HTMLElement>(deps: unknown[] = []) {
  const ref = useRef<T>(null);
  const [repere, setRepere] = useState<{ haut: number; taille: number } | null>(null);
  const glisse = useRef<{ y: number; depart: number; bouge: boolean } | null>(null);
  const vientDeGlisser = useRef(false);

  const maj = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const { scrollHeight: total, clientHeight: vue, scrollTop } = el;
    if (total <= vue + 1) return setRepere(null);
    const taille = Math.max((vue / total) * 100, 12);
    setRepere({ haut: (scrollTop / (total - vue)) * (100 - taille), taille });
  }, []);

  useEffect(() => {
    maj();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(maj);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maj, ...deps]);

  const handlers = {
    onScroll: maj,
    onPointerDown(e: PointerEventReact<T>) {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      glisse.current = { y: e.clientY, depart: e.currentTarget.scrollTop, bouge: false };
    },
    onPointerMove(e: PointerEventReact<T>) {
      const g = glisse.current;
      if (!g) return;
      const dy = e.clientY - g.y;
      if (!g.bouge && Math.abs(dy) < 3) return;
      if (!g.bouge) {
        g.bouge = true;
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      e.currentTarget.scrollTop = g.depart - dy;
    },
    onPointerUp(e: PointerEventReact<T>) {
      const bouge = !!glisse.current?.bouge;
      if (bouge && e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      glisse.current = null;
      // Après un glisser, le clic qui suit n'ouvre pas le lien sous la souris.
      vientDeGlisser.current = bouge;
      if (bouge) setTimeout(() => (vientDeGlisser.current = false), 0);
    },
    onClickCapture(e: MouseEvent) {
      if (!vientDeGlisser.current) return;
      e.preventDefault();
      e.stopPropagation();
      vientDeGlisser.current = false;
    },
    onPointerCancel() {
      glisse.current = null;
    },
  };
  return { ref, repere, handlers };
}

/** Repère de défilement : rail discret, curseur sombre ; aucune interaction. */
export function Repere({ repere }: { repere: { haut: number; taille: number } | null }) {
  if (!repere) return null;
  return (
    <span className="tb-repere" aria-hidden>
      <i style={{ top: `${repere.haut}%`, height: `${repere.taille}%` }} />
    </span>
  );
}

/** Identifiant sûr pour un attribut SVG (url(#...)). */
export function idSvg(brut: string): string {
  return brut.replace(/[^a-zA-Z0-9]/g, "");
}

// ── Composants ──────────────────────────────────────────────────────────────

/** Dégradé linéaire vertical (ou horizontal) d'une couleur, à poser dans <defs>. */
export function Degrade({ id, couleur, o1, o2, horiz }: { id: string; couleur: string; o1: number; o2: number; horiz?: boolean }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2={horiz ? 1 : 0} y2={horiz ? 0 : 1}>
      <stop offset="0" style={{ stopColor: couleur, stopOpacity: o1 }} />
      <stop offset="1" style={{ stopColor: couleur, stopOpacity: o2 }} />
    </linearGradient>
  );
}

export type LigneTip = {
  texte: string;
  /** Pastille de couleur devant la ligne. */
  couleur?: string;
  /** Valeur alignée à droite. Sans valeur, la ligne est un simple texte. */
  valeur?: string;
  /** Ligne de détail, plus discrète. */
  sous?: boolean;
};
/** `droite` : bulle posée à droite du point, centrée en hauteur, au lieu d'au-dessus. */
export type TipEtat = { x: number; y: number; lignes: LigneTip[]; droite?: boolean };

/**
 * Info-bulle : div absolue dans le conteneur `.tb-graphe` (position relative).
 * `x` et `y` sont en pixels dans ce conteneur ; la bulle reste dans ses bords.
 * La première ligne est le titre.
 */
export function Infobulle({ tip }: { tip: TipEtat | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [dernier, setDernier] = useState<TipEtat | null>(null);
  useEffect(() => {
    if (tip) setDernier(tip);
  }, [tip]);
  const t = tip ?? dernier;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    const max = el.parentElement?.clientWidth ?? 0;
    if (tip.droite) {
      // À droite du point ; s'il n'y a pas la place, à gauche.
      const w = el.offsetWidth;
      el.style.left = `${tip.x + 14 + w <= max ? tip.x + 14 : Math.max(0, tip.x - 14 - w)}px`;
      return;
    }
    const demi = el.offsetWidth / 2;
    el.style.left = `${Math.max(demi, Math.min(max - demi, tip.x))}px`;
  }, [tip]);
  return (
    <div
      ref={ref}
      className={t?.droite ? "tb-tip tb-tip-droite" : "tb-tip"}
      aria-hidden="true"
      style={{ top: t?.y ?? 0, opacity: tip ? 1 : 0 }}
    >
      {t?.lignes.map((l, i) =>
        l.valeur !== undefined ? (
          <div key={i} className={l.sous ? "tb-r tb-sous" : "tb-r"}>
            <i style={{ background: l.couleur ?? "transparent" }} />
            <span>{l.texte}</span>
            <b>{l.valeur}</b>
          </div>
        ) : (
          <div key={i} className="tb-r">
            <span className="tb-x">{l.texte}</span>
          </div>
        )
      )}
    </div>
  );
}

type Mesure = { x: number; y: number; w: number; h: number };

/** Étiquette en pastille dans un graphique : texte et rectangle arrondi mesuré. */
export function Pastille({
  x,
  y,
  texte,
  fond,
  encre,
  ancre = "start",
}: {
  x: number;
  y: number;
  texte: string;
  fond: string;
  encre: string;
  ancre?: "start" | "middle" | "end";
}) {
  const ref = useRef<SVGTextElement>(null);
  const [m, setM] = useState<Mesure | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mesure = () => {
      try {
        const b = el.getBBox();
        setM((p) => (p && p.x === b.x && p.y === b.y && p.w === b.width && p.h === b.height ? p : { x: b.x, y: b.y, w: b.width, h: b.height }));
      } catch {
        /* getBBox indisponible : l'estimation reste en place */
      }
    };
    mesure();
    // Une police qui finit de charger change la largeur du texte : on remesure.
    let vivant = true;
    document.fonts?.ready.then(() => vivant && mesure());
    return () => {
      vivant = false;
    };
  }, [x, y, texte, ancre]);
  // Estimation avant mesure : 6,6 px par caractère à 11,5 px.
  const w = m ? m.w : texte.length * 6.6;
  const h = m ? m.h : 14;
  const bx = m ? m.x : ancre === "start" ? x : ancre === "middle" ? x - w / 2 : x - w;
  const by = m ? m.y : y - 11;
  return (
    <g>
      <rect x={bx - 7} y={by - 3} width={w + 14} height={h + 6} rx={(h + 6) / 2} style={{ fill: fond }} />
      <text ref={ref} x={x} y={y} textAnchor={ancre} style={{ fill: encre, fontWeight: 600, fontSize: "11.5px" }}>
        {texte}
      </text>
    </g>
  );
}

export type ElementCle = { texte: string; couleur: string; forme?: "case" | "ligne" | "point"; opacite?: number };

/** Légende sous un graphique (classe tb-cle de la maquette). */
export function CleGraphe({ elements, className }: { elements: ElementCle[]; className?: string }): ReactNode {
  return (
    <div className={`tb-cle ${className ?? ""}`.trim()} aria-hidden="true">
      {elements.map((e) => (
        <span key={e.texte}>
          <i className={e.forme === "ligne" ? "tb-ligne" : e.forme === "point" ? "tb-point" : undefined} style={{ background: e.couleur, opacity: e.opacite }} />
          {e.texte}
        </span>
      ))}
    </div>
  );
}
