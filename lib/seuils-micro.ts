/**
 * Seuils du regime micro, valeurs 2026.
 *
 * Verifies le 02/11/2026 (service-public, Urssaf). La loi du 3 novembre 2025 a
 * abandonne le projet de seuil unique de franchise a 25 000 EUR : ce sont bien
 * les seuils ci-dessous qui s'appliquent. Plafonds du regime revalorises pour
 * 2026-2028. A mettre a jour ici seulement : le tableau de bord et les guides
 * lisent ce module.
 */
export const FRANCHISE_TVA = {
  biens: { base: 85_000, majore: 93_500 },
  services: { base: 37_500, majore: 41_250 },
} as const;

export const PLAFOND_MICRO = { biens: 203_100, services: 83_600 } as const;

export type JaugeFranchise = {
  /** "biens" : contrainte sur le CA total (ventes) ; "services" : sur la part prestations. */
  categorie: "biens" | "services";
  atteint: number;
  seuil: number;
  /** 0 a 1+, part du seuil atteinte. */
  ratio: number;
  reste: number;
};

/**
 * La jauge de franchise la plus proche de son seuil, c'est-a-dire celle que le
 * micro-entrepreneur franchira en premier. Activite mixte : le CA total ne doit
 * pas depasser le seuil "biens" ET la part prestations le seuil "services".
 */
export function jaugeFranchise(ht: { biens: number; services: number }): JaugeFranchise {
  const total = Math.max(0, ht.biens + ht.services);
  const services = Math.max(0, ht.services);
  const jauge = (categorie: JaugeFranchise["categorie"], atteint: number, seuil: number): JaugeFranchise => ({
    categorie,
    atteint,
    seuil,
    ratio: atteint / seuil,
    reste: Math.max(0, seuil - atteint),
  });
  const candidates = [
    jauge("biens", total, FRANCHISE_TVA.biens.base),
    jauge("services", services, FRANCHISE_TVA.services.base),
  ];
  // Sans aucune prestation, seule la contrainte globale compte.
  if (services === 0) return candidates[0];
  return candidates[0].ratio > candidates[1].ratio ? candidates[0] : candidates[1];
}

/**
 * Etat de la franchise en base au regard des seuils (11/12/2026, audit
 * comptable). Regle de l'art. 293 B du CGI (redaction LF 2025) :
 *  - la franchise s'applique l'annee N si le CA de N-1 ne depasse pas le
 *    seuil de BASE ;
 *  - elle est perdue EN COURS d'annee des que le CA de N depasse le seuil
 *    MAJORE : la TVA est due des la facture qui fait depasser ;
 *  - un CA de N entre le seuil de base et le seuil majore garde la franchise
 *    pour N, mais la fait perdre au 1er janvier de N+1.
 * Activite mixte : CA total contre les seuils des ventes, part prestations
 * contre ceux des prestations.
 *
 * Avant, seule la jauge du seuil de base existait : au-dela du seuil majore,
 * les factures partaient toujours sans TVA, avec la mention 293 B.
 */
export type EtatFranchise =
  | { etat: "ok" }
  | { etat: "perdue_en_cours"; categorie: "biens" | "services"; seuil: number; atteint: number }
  | { etat: "perdue_depuis_janvier"; categorie: "biens" | "services"; seuil: number; atteintN1: number }
  | { etat: "perdue_au_1er_janvier"; categorie: "biens" | "services"; seuil: number; atteint: number };

export function etatFranchise(
  annee: { biens: number; services: number },
  precedente: { biens: number; services: number },
): EtatFranchise {
  const totaux = (c: { biens: number; services: number }) => ({
    biens: Math.max(0, c.biens + c.services),
    services: Math.max(0, c.services),
  });
  const n = totaux(annee);
  const n1 = totaux(precedente);
  for (const categorie of ["biens", "services"] as const) {
    if (n[categorie] > FRANCHISE_TVA[categorie].majore) {
      return { etat: "perdue_en_cours", categorie, seuil: FRANCHISE_TVA[categorie].majore, atteint: n[categorie] };
    }
  }
  for (const categorie of ["biens", "services"] as const) {
    if (n1[categorie] > FRANCHISE_TVA[categorie].base) {
      return { etat: "perdue_depuis_janvier", categorie, seuil: FRANCHISE_TVA[categorie].base, atteintN1: n1[categorie] };
    }
  }
  for (const categorie of ["biens", "services"] as const) {
    if (n[categorie] > FRANCHISE_TVA[categorie].base) {
      return { etat: "perdue_au_1er_janvier", categorie, seuil: FRANCHISE_TVA[categorie].base, atteint: n[categorie] };
    }
  }
  return { etat: "ok" };
}

const eurosSeuil = (n: number) => `${Math.round(n).toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ")} €`;

/** Phrase a montrer (tableau de bord du client, anomalies du cabinet), ou null. */
export function messageFranchise(e: EtatFranchise, annee: number): { niveau: "rouge" | "orange"; texte: string } | null {
  if (e.etat === "ok") return null;
  const quoi = e.categorie === "biens" ? "des ventes" : "des prestations";
  if (e.etat === "perdue_en_cours") {
    return {
      niveau: "rouge",
      texte: `Franchise de TVA perdue : le chiffre d'affaires ${annee} (${eurosSeuil(e.atteint)}) dépasse le seuil majoré ${quoi} (${eurosSeuil(e.seuil)}). La TVA est due dès la facture qui a fait dépasser ce seuil (art. 293 B du CGI) : vos factures ne peuvent plus porter la mention de franchise.`,
    };
  }
  if (e.etat === "perdue_depuis_janvier") {
    return {
      niveau: "rouge",
      texte: `Franchise de TVA perdue depuis le 1er janvier ${annee} : le chiffre d'affaires ${annee - 1} (${eurosSeuil(e.atteintN1)}) a dépassé le seuil ${quoi} (${eurosSeuil(e.seuil)}). Les factures de ${annee} doivent porter la TVA (art. 293 B du CGI).`,
    };
  }
  return {
    niveau: "orange",
    texte: `Seuil de franchise ${quoi} dépassé (${eurosSeuil(e.atteint)} pour ${eurosSeuil(e.seuil)}) : la franchise s'applique encore en ${annee}, mais plus à partir du 1er janvier ${annee + 1} (art. 293 B du CGI). Au-delà de ${eurosSeuil(FRANCHISE_TVA[e.categorie].majore)}, elle est perdue tout de suite.`,
  };
}
