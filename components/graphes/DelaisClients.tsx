"use client";

import { useRef, useState, type CSSProperties } from "react";
import type { DelaiClient } from "@/lib/tableau-de-bord";
import { couleurClient, Infobulle, Repere, useDefilement, type LigneTip, type TipEtat } from "./outils";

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

/**
 * En combien de jours chaque client vous paie, face à votre délai.
 * En HTML (et non en SVG) pour que les lignes défilent sous l'axe et la pastille,
 * qui restent en place : au-delà de 8 clients, la liste se fait défiler.
 */
export function DelaisClients({ clients, delaiCourant, ordreClients = [] }: DelaisClientsProps) {
  const boite = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<TipEtat | null>(null);
  const { ref: defile, repere, handlers } = useDefilement<HTMLDivElement>([clients.length]);

  if (!clients.length) return <div className="tb-graphe" ref={boite} />;

  // L'échelle s'arrête un cran au-dessus du plus long délai (ou du vôtre) : les barres occupent la largeur.
  const plusGrand = Math.max(0, ...clients.map((c) => c.jours), delaiCourant ?? 0);
  const xMax = Math.max(30, Math.ceil((plusGrand * 1.2) / 15) * 15);
  let pas = 15;
  while (xMax / pas > 6) pas *= 2;
  const reperes: number[] = [];
  for (let d = 0; d <= xMax; d += pas) reperes.push(d);
  if (reperes[reperes.length - 1] !== xMax) reperes.push(xMax);
  const pct = (d: number) => `${(d / xMax) * 100}%`;

  const couleur = (nom: string, i: number) => {
    const rang = ordreClients.indexOf(nom);
    return couleurClient(rang >= 0 ? rang : ordreClients.length + i);
  };

  function survole(i: number, ligne: HTMLElement) {
    const c = clients[i];
    const b = boite.current;
    const barreEl = ligne.querySelector<HTMLElement>(".tb-delais-barre");
    if (!b || !barreEl) return;
    const rb = b.getBoundingClientRect();
    const r = barreEl.getBoundingClientRect();
    const retard = c.retardMoyen !== null && c.retardMoyen > 0;
    const lignes: LigneTip[] = [
      { texte: c.client },
      { texte: `en moyenne, sur ${c.factures} facture${c.factures > 1 ? "s" : ""}`, couleur: couleur(c.client, i), valeur: jours(c.jours) },
    ];
    if (c.retardMoyen !== null) lignes.push({ texte: retard ? `${jours(Math.round(c.retardMoyen))} après l'échéance` : "dans les délais" });
    // À droite du bout de la barre : la bulle ne recouvre pas les autres barres.
    setTip({ x: r.right - rb.left, y: r.top + r.height / 2 - rb.top, lignes, droite: true });
  }

  return (
    <div className="tb-graphe tb-delais" ref={boite} role="img" aria-label={`Délai moyen de paiement par client${delaiCourant !== null ? `, face à votre délai de ${jours(delaiCourant)}` : ""}`}>
      {/* Pastille du délai accordé, au-dessus du cadre */}
      <div className="tb-delais-ligne tb-delais-tete">
        <span />
        <div className="tb-delais-zone">
          {delaiCourant !== null && (
            <span className="tb-delais-pastille" style={{ left: pct(delaiCourant) }}>
              Votre délai : {jours(delaiCourant)}
            </span>
          )}
        </div>
        <span />
      </div>

      <div className="tb-delais-corps">
        {/* Cadre du graphique : fond, bande « dans votre délai », graduations. Il reste en place. */}
        <div className="tb-delais-ligne tb-delais-fond" aria-hidden>
          <span />
          <div className="tb-delais-zone tb-delais-cadre">
            {delaiCourant !== null && <span className="tb-delais-bande" style={{ width: pct(delaiCourant) }} />}
            {reperes.slice(1, -1).map((d) => <span key={d} className="tb-delais-grille" style={{ left: pct(d) }} />)}
            {delaiCourant !== null && <span className="tb-delais-limite" style={{ left: pct(delaiCourant) }} />}
          </div>
          <span />
        </div>

        <div ref={defile} className={repere ? "tb-delais-defile tb-defile" : "tb-delais-defile"} {...handlers}>
          <div>
            {clients.map((c, i) => {
              const retard = c.retardMoyen !== null && c.retardMoyen > 0;
              const style = { "--c": couleur(c.client, i), width: `max(${pct(c.jours)}, 6px)`, animationDelay: `${i * 60}ms` } as CSSProperties;
              return (
                <div
                  key={c.client}
                  className="tb-delais-ligne tb-delais-client"
                  onPointerEnter={(e) => survole(i, e.currentTarget)}
                  onPointerLeave={() => setTip(null)}
                >
                  <span className="tb-delais-nom" title={c.client}>{c.client}</span>
                  <div className="tb-delais-zone">
                    <span className="tb-delais-barre tb-etire-x" style={style} />
                  </div>
                  <span className={retard ? "tb-delais-val tb-encre-retard" : "tb-delais-val"}>{jours(c.jours)}</span>
                </div>
              );
            })}
          </div>
        </div>
        <Repere repere={repere} />
      </div>

      {/* Axe des jours, sous le cadre */}
      <div className="tb-delais-ligne tb-delais-pied" aria-hidden>
        <span />
        <div className="tb-delais-zone">
          {reperes.map((d) => (
            <span key={d} style={{ left: pct(d) }} className={d === delaiCourant ? "tb-fort" : undefined}>
              {d === xMax ? `${d} j` : d}
            </span>
          ))}
        </div>
        <span />
      </div>
      <Infobulle tip={tip} />
    </div>
  );
}
