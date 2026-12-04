"use client";

import type { ReactNode } from "react";
import { Repere, useDefilement } from "./outils";

/**
 * Liste qui occupe la hauteur restante de sa carte et défile au-delà, à la molette
 * ou en cliquant-glissant, avec le même repère sombre que les autres listes.
 * `nombre` : nombre d'éléments, pour remesurer quand il change.
 */
export function ListeDefilante({ children, nombre, hauteurMin = 280 }: { children: ReactNode; nombre: number; hauteurMin?: number }) {
  const { ref, repere, handlers } = useDefilement<HTMLDivElement>([nombre]);
  return (
    <div className={repere ? "tb-liste-boite tb-defile" : "tb-liste-boite"} style={{ minHeight: hauteurMin }}>
      <div ref={ref} className="tb-liste-defile" {...handlers}>
        <div>{children}</div>
      </div>
      <Repere repere={repere} />
    </div>
  );
}
