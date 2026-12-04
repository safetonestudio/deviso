"use client";

import { useState, useEffect, useCallback, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";

const TOUR_KEY = "deviso_tour_v6";
const TOUR_KEY_MEMBER = "deviso_tour_member_v1";

// Tour complet, propriétaires
const STEPS_OWNER = [
  {
    target: "dashboard",
    title: "Ton tableau de bord",
    body: "L'essentiel en un coup d'œil : chiffre d'affaires, seuil de TVA, échéance URSSAF et messages de ton comptable. Les relances sont dans Notifications.",
  },
  {
    target: "proposals",
    title: "Devis générés par IA",
    body: "Décris ta mission, l'IA génère le devis. Ton client signe depuis un lien, sans compte.",
  },
  {
    target: "invoices",
    title: "Factures électroniques conformes 2026",
    body: "Convertis un devis signé en facture conforme, en un clic.",
  },
  {
    target: "factures-recues",
    title: "Factures reçues",
    body: "Les factures de tes fournisseurs arrivent ici via la plateforme agréée. Tu n'agis qu'en cas de problème.",
  },
  {
    target: "declarations",
    title: "Déclarations au fisc",
    body: "L'état de tes déclarations. Seuls les refus demandent une action de ta part.",
  },
  {
    target: "achats-internationaux",
    title: "Achats à l'étranger",
    body: "Un achat auprès d'un fournisseur hors de France se déclare ici : sa facture ne passe pas par la Plateforme.",
  },
  {
    target: "paiements",
    title: "Paiements clients · à configurer en priorité",
    body: "Comment tes clients te paient (lien ou IBAN). Sans ça, la facturation est bloquée.",
  },
  {
    target: "crm",
    title: "Tes clients & leur historique",
    body: "Tous tes clients, avec leurs devis, factures et coordonnées, au même endroit.",
  },
  {
    target: "stats",
    title: "Activité & exports comptables",
    body: "Ton activité en graphiques, et les exports pour ton comptable (FEC, CSV).",
  },
  {
    target: "livre-recettes",
    title: "Livre des recettes",
    body: "Ton registre obligatoire de micro-entrepreneur, tenu tout seul à partir de tes factures payées.",
  },
  {
    target: "catalogue",
    title: "Catalogue & IA",
    body: "Enregistre tes prestations : l'IA s'appuie dessus pour des devis plus justes.",
  },
  {
    target: "team",
    title: "✦ Pro : Équipe & collaboration",
    body: "Invite ton équipe, partage des modèles, et valide les devis avant envoi.",
    pro: true,
  },
  {
    target: "profil",
    title: "Paramètres & personnalisation",
    body: "Tes informations pro (logo, SIRET, TVA) sur tous tes documents.",
  },
];

// Tour simplifié, membres invités (sans paiements, crm, stats, profil)
const STEPS_MEMBER = [
  {
    target: "dashboard",
    title: "Ton tableau de bord",
    body: "Tes devis en attente, tes factures récentes et ton taux de conversion. Tout ce qui s'affiche ici est à toi.",
  },
  {
    target: "proposals",
    title: "Devis générés par IA",
    body: "Décris ta mission, l'IA génère le devis. Ton client signe depuis un lien. Selon les réglages, un manager valide avant envoi.",
  },
  {
    target: "invoices",
    title: "Factures électroniques conformes 2026",
    body: "Convertis un devis signé en facture conforme, en un clic.",
  },
  {
    target: "catalogue",
    title: "✦ Catalogue partagé",
    body: "Les prestations de l'équipe, à insérer en un clic dans un devis ou une facture.",
  },
  {
    target: "team",
    title: "✦ Vue équipe",
    body: "Les membres, les modèles partagés, et le suivi de l'activité collective.",
    pro: true,
  },
];

export function ProductTour({ isMember = false }: { isMember?: boolean }) {
  const STEPS = isMember ? STEPS_MEMBER : STEPS_OWNER;
  const storageKey = isMember ? TOUR_KEY_MEMBER : TOUR_KEY;

  const [active, setActive] = useState(false);
  const [step, setStep] = useState(0);
  const [tooltipTop, setTooltipTop] = useState(0);
  const [highlightStyle, setHighlightStyle] = useState<React.CSSProperties>({});

  useEffect(() => {
    if (window.innerWidth < 1024) return; // sidebar hidden on mobile
    // Démo : forcer le reset si tour_reset=1 (comptes demo isolés)
    const params = new URLSearchParams(window.location.search);
    if (params.get("tour_reset") === "1") {
      localStorage.removeItem(storageKey);
    }
    const seen = localStorage.getItem(storageKey);
    if (!seen) {
      setTimeout(() => setActive(true), 400);
    }
  }, [storageKey]);

  // `null` = aucune cible visible (téléphone) → carte centrée, sans flèche.
  const [ancre, setAncre] = useState<"laterale" | null>("laterale");
  const [tooltipLeft, setTooltipLeft] = useState(264);
  const [arrowTop, setArrowTop] = useState(0);
  const carteRef = useRef<HTMLDivElement>(null);

  /**
   * Place la bulle et l'encadré à côté de l'entrée visée.
   *
   * Sur un écran bas (1366×768, 1280×720), la barre latérale défile : Paiements,
   * Activité, Livre des recettes, Équipe et Paramètres sont sous le pli. L'ancien
   * calcul ne faisait pas défiler la barre et prenait la position de l'entrée
   * telle quelle : l'encadré tombait sur la carte du compte en bas de la barre,
   * ou hors de l'écran, et la flèche pointait dans le vide (vu par un ami de
   * Selim, 04/12/2026). On fait donc défiler la barre jusqu'à l'entrée avant de
   * mesurer, et si elle reste invisible malgré tout, on centre la carte sans
   * flèche plutôt que de pointer à côté.
   */
  const placer = useCallback((stepIndex: number, defiler: boolean) => {
    const el = document.querySelector<HTMLElement>(`[data-tour="${STEPS[stepIndex].target}"]`);
    const centrer = () => {
      setAncre(null);
      setHighlightStyle({ display: "none" });
    };
    if (!el) return centrer();
    let rect = el.getBoundingClientRect();

    // La visite pointe les entrées de la barre latérale, masquée sous 1024 px.
    // L'élément reste dans le DOM mais sans dimensions : rien à désigner du
    // doigt, on centre la carte et on masque l'encadré et la flèche.
    if (rect.width === 0 && rect.height === 0) return centrer();

    // Le conteneur qui défile (la liste de la barre latérale).
    let boite: HTMLElement | null = el.parentElement;
    while (boite && boite !== document.body) {
      const oy = getComputedStyle(boite).overflowY;
      if ((oy === "auto" || oy === "scroll") && boite.scrollHeight > boite.clientHeight) break;
      boite = boite.parentElement;
    }
    if (boite === document.body) boite = null;

    const MARGE = 12;
    if (boite && defiler) {
      const b = boite.getBoundingClientRect();
      if (rect.top < b.top + MARGE || rect.bottom > b.bottom - MARGE) {
        // Entrée amenée au milieu de la zone visible de la barre.
        boite.scrollTop += rect.top + rect.height / 2 - (b.top + b.height / 2);
        rect = el.getBoundingClientRect();
      }
    }

    const zone = boite ? boite.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const hautVisible = Math.max(zone.top, 0);
    const basVisible = Math.min(zone.bottom, window.innerHeight);
    if (rect.top < hautVisible - 1 || rect.bottom > basVisible + 1) return centrer();

    setAncre("laterale");
    setHighlightStyle({
      top: rect.top - 3,
      left: rect.left - 4,
      width: rect.width + 8,
      height: rect.height + 6,
    });

    // La carte, mesurée telle qu'elle est rendue, reste entière dans l'écran ;
    // la flèche suit l'entrée, même quand la carte est calée contre un bord.
    const hauteur = carteRef.current?.offsetHeight ?? 160;
    const centreY = rect.top + rect.height / 2;
    const maxTop = Math.max(MARGE, window.innerHeight - hauteur - MARGE);
    const top = Math.min(Math.max(centreY - hauteur / 2, MARGE), maxTop);
    setTooltipTop(top);
    setArrowTop(Math.min(Math.max(centreY - top - 8, 12), Math.max(12, hauteur - 28)));
    const panneau = el.closest("aside");
    setTooltipLeft((panneau ? panneau.getBoundingClientRect().right : rect.right + 12) + 8);
  }, [STEPS]);

  // Avant peinture : la carte de l'étape est déjà rendue, sa hauteur est juste.
  useLayoutEffect(() => {
    if (active) placer(step, true);
  }, [active, step, placer]);

  // Redimensionnement de la fenêtre, défilement de la barre à la main, carte
  // qui change de taille (passage centré ↔ ancré) : on replace.
  useEffect(() => {
    if (!active) return;
    const replacer = () => placer(step, false);
    const redimensionner = () => placer(step, true);
    window.addEventListener("resize", redimensionner);
    window.addEventListener("scroll", replacer, true);
    const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(replacer) : null;
    if (obs && carteRef.current) obs.observe(carteRef.current);
    return () => {
      window.removeEventListener("resize", redimensionner);
      window.removeEventListener("scroll", replacer, true);
      obs?.disconnect();
    };
  }, [active, step, placer]);

  function dismiss() {
    setActive(false);
    localStorage.setItem(storageKey, "1");
  }

  function next() {
    if (step < STEPS.length - 1) setStep((s) => s + 1);
    else dismiss();
  }

  function prev() {
    if (step > 0) setStep((s) => s - 1);
  }

  if (!active) return null;

  const isLast = step === STEPS.length - 1;
  const current = STEPS[step];

  return (
    <>
      {/* Highlight ring on target nav item */}
      <div
        className="fixed z-40 pointer-events-none rounded-xl transition-all duration-300"
        style={{
          ...highlightStyle,
          border: "2px solid rgba(99,102,241,0.7)",
          boxShadow: "0 0 0 4px rgba(99,102,241,0.12)",
        }}
      />

      {/* Tooltip card */}
      <div
        className={
          ancre
            ? "fixed z-50 flex items-start pointer-events-none transition-all duration-300"
            : "fixed z-50 inset-x-4 bottom-6 flex justify-center pointer-events-none"
        }
        style={
          ancre
            ? { left: tooltipLeft, top: tooltipTop }
            : undefined
        }
      >
        {/* Arrow pointing left toward sidebar */}
        {ancre && <div
          className="shrink-0 transition-all duration-300"
          style={{
            marginTop: arrowTop,
            width: 0,
            height: 0,
            borderTop: "8px solid transparent",
            borderBottom: "8px solid transparent",
            borderRight: "8px solid #1F2937",
          }}
        />}

        {/* Card, dark theme matching Deviso */}
        <div ref={carteRef} className={`pointer-events-auto max-h-[calc(100vh-24px)] overflow-y-auto bg-ds-elevated border border-ds-border rounded-xl shadow-2xl p-5 ${ancre ? "min-w-[260px] max-w-[340px]" : "w-full max-w-[420px]"}`}>
          <div className="flex items-start justify-between gap-2 mb-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-semibold text-ink text-sm leading-snug">{current.title}</h3>
              {(current as { pro?: boolean }).pro && (
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 shrink-0">PRO</span>
              )}
            </div>
            <button
              onClick={dismiss}
              className="text-gray-500 hover:text-gray-300 shrink-0 transition-colors mt-0.5"
            >
              <X size={13} />
            </button>
          </div>

          <p className="text-xs text-gray-400 leading-relaxed mb-4">{current.body}</p>

          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-600">{step + 1} / {STEPS.length}</span>
            <div className="flex gap-2">
              {step > 0 && (
                <button
                  onClick={prev}
                  className="text-xs text-gray-400 hover:text-ink px-3 py-1.5 rounded-lg border border-ds-border hover:border-gray-500 transition-colors font-medium"
                >
                  Précédent
                </button>
              )}
              <button
                onClick={next}
                className="text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-ink px-3 py-1.5 rounded-lg transition-colors"
              >
                {isLast ? "C'est tout vu ✓" : "Suivant →"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
