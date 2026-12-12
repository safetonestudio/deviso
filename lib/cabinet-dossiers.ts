import type { createAdminClient } from "@/lib/supabase/admin";
import { ventilationTva, type LigneMontant } from "./tva";
import { estAvoir, ventilationParNature, type FactureExport } from "./exports-comptables";
import { accord, pluriel } from "./pluriel";
import { natureOperation } from "./superpdp-nature";
import { libelleStatut } from "./superpdp-statuts";
import { siretValide, toSiren } from "./facturx-helpers";
import { sansReponse } from "./pointage-paiement";
import { chargerAchats, toutLire } from "./achats-export";
import { lignesRecettes, totauxParCategorie, type FactureRecette } from "./recettes";
import { etatFranchise, messageFranchise } from "./seuils-micro";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Synthese des dossiers clients pour le cockpit cabinet.
 *
 * Repond aux questions que le comptable se pose deja : quels dossiers
 * demandent mon attention et pourquoi, combien ont-ils facture, quelle TVA ont-
 * ils collectee. Lecture seule, par la cle de service : l'appelant doit avoir
 * verifie l'acces (lib/cabinet-acces.ts) AVANT de passer des identifiants ici.
 */

export type Niveau = "rouge" | "orange" | "vert";
/**
 * `code` et `nb` (12/12/2026) : la même détection sert au titulaire, qui voit
 * ces points dans son « À faire » avec ses propres mots (lib/points-titulaire.ts).
 * Seuls les points qu'un titulaire peut corriger portent un code.
 */
export type CodeAnomalie =
  | "non_raccorde" | "non_joignable" | "echec_plateforme" | "tva_en_franchise" | "sans_periodicite"
  | "regime_simplifie" | "siret_manquant" | "siret_invalide" | "tva_numero";
export type Anomalie = { niveau: "rouge" | "orange"; libelle: string; code?: CodeAnomalie; nb?: number };

/** Etat de conformite d'un dossier a la reforme de la facturation electronique. */
export type Conformite = {
  raccordePA: boolean; // raccorde a une Plateforme Agreee
  joignableAnnuaire: boolean; // une ligne d'annuaire existe : peut recevoir
  siretValide: boolean; // SIRET present et cle de Luhn correcte
  tvaConforme: boolean; // regime TVA et n° de TVA coherents
  pret: boolean; // tout vert : recoit et aucune donnee de reference fausse
  /**
   * Emission electronique, obligatoire au plus tard le 1er septembre 2027 pour
   * les PME, TPE et micro-entreprises : ce qui manque au dossier pour emettre.
   * Liste vide = pret. Rien a voir avec la reception, deja obligatoire.
   */
  manquesEmission: string[];
};

export type FactureCabinet = {
  id: string;
  user_id: string;
  invoice_number: string | null;
  issue_date: string;
  due_date: string | null;
  status: string;
  total_ht: number | null;
  total_ttc: number | null;
  tva_rate: number;
  items: unknown;
  invoice_type: string | null;
  linked_invoice_id?: string | null;
  type_code: string | null;
  client_name: string | null;
  client_company: string | null;
  client_siren: string | null;
  client_country: string | null;
  superpdp_status: string | null;
  superpdp_error: string | null;
  paid_at: string | null;
  /** Date de repli d'un reglement sans date de paiement, comme le FEC. */
  updated_at?: string | null;
  superpdp_invoice_id: string | null;
  superpdp_encaisse_at: string | null;
  operation_category: string | null;
  payment_on_debit?: boolean | null;
  pointage_demande_at?: string | null;
  pointage_demande_nb?: number | null;
  pointage_pas_encore_at?: string | null;
};

export type SyntheseDossier = {
  id: string;
  nom: string;
  siret: string | null;
  tvaRegime: string | null;
  tvaPeriodicite: string | null;
  raccorde: boolean;
  conformite: Conformite;
  nbFacturesAnnee: number;
  nbFacturesMois: number;
  caHtMois: number;
  caHtAnnee: number;
  tvaAnnee: number;
  derniereFacture: string | null;
  impayes: { nb: number; montant: number };
  anomalies: Anomalie[];
  niveau: Niveau;
};

const COLONNES_FACTURES =
  "id, user_id, invoice_number, issue_date, due_date, status, total_ht, total_ttc, tva_rate, items, invoice_type, linked_invoice_id, type_code, client_name, client_company, client_siren, client_country, superpdp_status, superpdp_error, paid_at, updated_at, superpdp_invoice_id, superpdp_encaisse_at, operation_category, payment_on_debit, pointage_demande_at, pointage_demande_nb, pointage_pas_encore_at";

/** Seuil au-dela duquel un dossier sans facture est signale comme inactif. */
export const JOURS_INACTIVITE = 45;
/** Points d'achat listés un par un dans les anomalies d'un dossier ; au-delà, un résumé. */
const MAX_ACHATS_A_VERIFIER = 5;

const arrondi = (n: number) => Math.round(n * 100) / 100;

/** Une facture emise compte dans le chiffre d'affaires et la TVA ; un brouillon ou une annulation, non. */
export const estEmise = (f: Pick<FactureCabinet, "status">) => f.status === "sent" || f.status === "paid";

/** Un avoir vient en deduction : ses montants sont positifs, son type porte le sens. */
export const signe = (f: Pick<FactureCabinet, "invoice_type" | "type_code">) => (estAvoir(f) ? -1 : 1);

/**
 * Une facture porte-t-elle de la TVA ? Vrai des qu'un taux positif est
 * reellement facture (au moins un groupe de ventilation a un taux > 0 et un
 * montant de TVA non nul). Sert a reperer une TVA facturee par un dossier en
 * franchise en base, qui ne doit pas en collecter (art. 293 B CGI).
 */
export function factureAvecTva(f: FactureCabinet): boolean {
  const v = ventilationTva((f.items ?? []) as LigneMontant[], f.tva_rate);
  return v.groupes.some((g) => g.taux > 0 && g.montant_tva > 0.005);
}

export async function lireFacturesDossiers(admin: Admin, ownerIds: string[], depuis: string): Promise<FactureCabinet[]> {
  if (ownerIds.length === 0) return [];
  // Page par page (11/12/2026) : au-delà de 1 000 lignes, PostgREST tronque
  // sans prévenir, et ce sont les plus anciennes qui disparaissaient (CA de
  // N-1 pour la franchise, prestations payées dans la période). Plus récentes
  // d'abord, comme avant.
  const data = await toutLire<FactureCabinet>((de, a) =>
    admin
      .from("invoices")
      .select(COLONNES_FACTURES)
      .in("user_id", ownerIds)
      .gte("issue_date", depuis)
      .order("issue_date", { ascending: false })
      .order("id", { ascending: true })
      .range(de, a) as never,
  );
  return data;
}

/** TVA collectee par taux sur un ensemble de factures (avoirs deduits). */
export function tvaParTaux(factures: FactureCabinet[]): { taux: number; base_ht: number; tva: number }[] {
  const parTaux = new Map<number, { base_ht: number; tva: number }>();
  for (const f of factures) {
    if (!estEmise(f)) continue;
    const s = signe(f);
    const v = ventilationTva((f.items ?? []) as LigneMontant[], f.tva_rate);
    for (const g of v.groupes) {
      const cur = parTaux.get(g.taux) ?? { base_ht: 0, tva: 0 };
      cur.base_ht += s * g.base_ht;
      cur.tva += s * g.montant_tva;
      parTaux.set(g.taux, cur);
    }
  }
  return [...parTaux.entries()]
    .map(([taux, v]) => ({ taux, base_ht: arrondi(v.base_ht), tva: arrondi(v.tva) }))
    .sort((a, b) => b.taux - a.taux);
}

/**
 * TVA EXIGIBLE par taux sur une fenetre de dates, AAAA-MM-JJ incluses
 * (11/12/2026, audit comptable) : c'est celle de la declaration, pas celle
 * facturee.
 *
 * Meme regle que le FEC (ventilationParNature) : la TVA des livraisons de
 * biens, et des prestations avec option pour les debits, est exigible a la
 * date de la facture ; celle des prestations, a la date du paiement (CGI
 * 269-2-c). Une prestation facturee en novembre et impayee ne compte donc
 * pas en novembre ; une facture d'octobre payee en novembre compte en
 * novembre. La base suit la TVA (au prorata, a un taux donne).
 */
export function tvaExigibleParTaux(
  factures: FactureCabinet[],
  debut: string,
  fin: string,
): { taux: number; base_ht: number; tva: number }[] {
  const dans = (d: string | null | undefined) => !!d && d >= debut && d <= fin;
  const parTaux = new Map<number, { base_ht: number; tva: number }>();
  const ajouter = (taux: number, base: number, tva: number) => {
    const cur = parTaux.get(taux) ?? { base_ht: 0, tva: 0 };
    cur.base_ht += base;
    cur.tva += tva;
    parTaux.set(taux, cur);
  };
  for (const f of factures) {
    if (!estEmise(f)) continue;
    const s = signe(f);
    const emiseDans = dans(f.issue_date);
    // Meme date que l'ecriture de banque du FEC : paiement, a defaut derniere
    // modification, a defaut emission (exports-comptables.ts).
    const payeeLe = f.status === "paid" ? (f.paid_at || f.updated_at || f.issue_date).slice(0, 10) : null;
    const payeeDans = dans(payeeLe);
    if (!emiseDans && !payeeDans) continue;
    const v = ventilationTva((f.items ?? []) as LigneMontant[], f.tva_rate);
    const nat = ventilationParNature(f as unknown as FactureExport);
    for (const g of v.groupes) {
      const t = nat.tvas.find((x) => x.taux === g.taux);
      const total = g.montant_tva;
      // Taux sans TVA (0 %) : base exigible a la facture.
      const exigible = t ? t.exigible : total;
      const attente = t ? t.attente : 0;
      const part = (m: number) => (total ? (g.base_ht * m) / total : g.base_ht);
      if (emiseDans) ajouter(g.taux, s * (attente === 0 && exigible === 0 ? g.base_ht : part(exigible)), s * exigible);
      if (payeeDans && attente !== 0) ajouter(g.taux, s * part(attente), s * attente);
    }
  }
  return [...parTaux.entries()]
    .map(([taux, v]) => ({ taux, base_ht: arrondi(v.base_ht), tva: arrondi(v.tva) }))
    .sort((a, b) => b.taux - a.taux);
}

/** Statut plateforme qui clot la facture sur un echec (refusee, rejetee, irrecevable). */
export function estEchecPlateforme(code: string | null | undefined): boolean {
  const st = libelleStatut(code);
  return !!st && st.ton === "attention" && !!st.cloture;
}

/** Statut plateforme qui demande un suivi sans etre un echec (litige, suspension). */
export function estASuivrePlateforme(code: string | null | undefined): boolean {
  const st = libelleStatut(code);
  return !!st && st.ton === "attention" && !st.cloture;
}

const RANG: Record<Niveau, number> = { rouge: 0, orange: 1, vert: 2 };

// Numero de facture Deviso : « AAAA-NNN », une seule serie par an partagee par
// les factures et les avoirs (lib/*numerotation*). Les numeros hors format
// (tests, imports) sont ignores.
const RE_NUMERO = /^(\d{4})-(\d+)$/;

/**
 * Trous de numerotation : numeros manquants A L'INTERIEUR de la serie d'une
 * annee (entre le plus petit et le plus grand emis). La continuite de la
 * numerotation est une obligation legale, et un trou est la premiere chose
 * qu'un comptable cherche. On ne signale que les trous interieurs : une serie
 * qui commence a 003 n'est pas un trou (report d'un autre outil, numero de
 * depart choisi), un numero manquant au milieu en est un.
 */
export function trousNumerotation(factures: FactureCabinet[]): { annee: number; manquants: number[] }[] {
  const parAn = new Map<number, Set<number>>();
  for (const f of factures) {
    // Tout document NUMÉROTÉ occupe son numéro, quel que soit son statut
    // (01/12/2026) : depuis que le numéro est attribué à l'émission, un
    // brouillon numéroté (envoi interrompu) ou annulé reste dans la série. Ne
    // compter que les factures émises le ferait passer pour un trou.
    if (!f.invoice_number) continue;
    const m = f.invoice_number.match(RE_NUMERO);
    if (!m) continue;
    const an = Number(m[1]);
    if (!parAn.has(an)) parAn.set(an, new Set());
    parAn.get(an)!.add(Number(m[2]));
  }
  const out: { annee: number; manquants: number[] }[] = [];
  for (const [annee, set] of parAn) {
    const nums = [...set];
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const manquants: number[] = [];
    for (let i = min; i <= max; i++) if (!set.has(i)) manquants.push(i);
    if (manquants.length) out.push({ annee, manquants });
  }
  return out.sort((a, b) => b.annee - a.annee);
}

/**
 * Prestation payée depuis plus de sept jours, transmise à la plateforme, dont
 * l'encaissement n'est jamais parti. Partagé par la fiche du dossier et la
 * veille (lib/veille/ecarts.ts).
 */
export function encaissementNonTransmis(
  f: Pick<FactureCabinet, "status" | "superpdp_invoice_id" | "superpdp_encaisse_at" | "operation_category" | "payment_on_debit" | "paid_at">,
  reference: Date,
): boolean {
  const septJours = new Date(reference.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  return (
    f.status === "paid" &&
    !!f.superpdp_invoice_id &&
    !f.superpdp_encaisse_at &&
    f.operation_category !== "goods" &&
    // TVA sur les débits : rien à déclarer, donc rien de manquant.
    !f.payment_on_debit &&
    !!f.paid_at &&
    f.paid_at.slice(0, 10) < septJours
  );
}

export async function syntheseDossiers(
  admin: Admin,
  ownerIds: string[],
  reference: Date = new Date(),
  /** `achats: false` : sans la relecture des achats, pour l'Accueil du titulaire. */
  options: { achats?: boolean } = {},
): Promise<SyntheseDossier[]> {
  if (ownerIds.length === 0) return [];

  const annee = reference.getFullYear();
  const ym = reference.toISOString().slice(0, 7);
  const aujourdhui = reference.toISOString().slice(0, 10);

  const [{ data: profils }, { data: connexions }, factures] = await Promise.all([
    admin.from("profiles").select("id, company_name, full_name, siret, tva_regime, tva_periodicite, tva_number").in("id", ownerIds),
    // Table sans politique RLS (elle porte un jeton) : on ne lit que le statut
    // et l'adresse d'annuaire (jamais le jeton).
    admin.from("superpdp_connections").select("user_id, session_status, directory_address").in("user_id", ownerIds),
    lireFacturesDossiers(admin, ownerIds, `${annee - 1}-01-01`),
  ]);

  // Points d'achat que l'export signale « à vérifier » (acompte non retrouvé,
  // achat à l'étranger en échec, autoliquidation à confirmer) : ils doivent se
  // voir AVANT l'export, pas seulement dans la note de l'archive (21/11/2026).
  // Exercice en cours et précédent (clôture), sans appel à la BCE.
  const achatsAVerifier = new Map(
    await Promise.all(
      (options.achats === false ? [] : ownerIds).map(async (id): Promise<[string, string[]]> => {
        const lignes: string[] = [];
        for (const an of [annee, annee - 1]) {
          try {
            const { aVerifier } = await chargerAchats(id, String(an), { convertir: false });
            for (const t of aVerifier) lignes.push(`Achats ${an} à vérifier : ${t}`);
          } catch {
            // Lecture impossible : le tableau de bord reste lisible, l'export le dira.
          }
        }
        return [id, lignes];
      }),
    ),
  );

  const dossiers = ownerIds.map((id): SyntheseDossier => {
    const p = (profils ?? []).find((x) => x.id === id);
    const conn = (connexions ?? []).find((c) => c.user_id === id);
    const raccorde = conn?.session_status === "verified";
    // Joignable = raccorde ET une ligne d'annuaire existe. Raccorde sans ligne,
    // c'est le piege « se croit joignable et ne l'est pas » : ne recoit rien.
    const joignable = raccorde && !!conn?.directory_address;
    const toutes = factures.filter((f) => f.user_id === id);
    const emises = toutes.filter(estEmise);
    const annee_ = emises.filter((f) => f.issue_date.startsWith(String(annee)));
    const mois = annee_.filter((f) => f.issue_date.startsWith(ym));
    const ht = (fs: FactureCabinet[]) => arrondi(fs.reduce((s, f) => s + signe(f) * Number(f.total_ht ?? 0), 0));
    const tvaAnnee = arrondi(tvaParTaux(annee_).reduce((s, t) => s + t.tva, 0));
    const derniere = emises[0]?.issue_date ?? null;

    const echues = emises.filter((f) => f.status === "sent" && !estAvoir(f) && f.due_date && f.due_date < aujourdhui);
    const impayes = {
      nb: echues.length,
      montant: arrondi(echues.reduce((s, f) => s + Number(f.total_ttc ?? 0), 0)),
    };

    const anomalies: Anomalie[] = [];
    // `nb` destiné au titulaire : ses factures récentes, pas encore corrigées.
    // Une facture émise est figée, un avoir la corrige : sans ces bornes, le
    // point resterait dans son « À faire » une fois le travail fait.
    const limiteRecente = new Date(reference.getTime() - 60 * 86400000).toISOString().slice(0, 10);
    const corrigees = new Set(emises.filter(estAvoir).map((f) => f.linked_invoice_id).filter(Boolean));
    const aCorriger = (f: FactureCabinet) => f.issue_date >= limiteRecente && !corrigees.has(f.id);
    if (!raccorde) {
      anomalies.push({ niveau: "rouge", code: "non_raccorde", libelle: "Non raccordé à une plateforme agréée (réception obligatoire depuis le 1er septembre 2026)" });
    }
    // Le statut officiel fait foi (lib/superpdp-statuts.ts, tableau 8 DGFiP) :
    // une facture refusee (fr:210), rejetee (fr:213) ou irrecevable est un
    // echec, au meme titre qu'une erreur technique de transmission.
    const enEchec = emises.filter((f) => f.superpdp_error || estEchecPlateforme(f.superpdp_status));
    if (enEchec.length > 0) {
      anomalies.push({ niveau: "rouge", code: "echec_plateforme", nb: enEchec.filter(aCorriger).length, libelle: `${pluriel(enEchec.length, "facture")} ${accord(enEchec.length, "refusée")}, ${accord(enEchec.length, "rejetée")} ou en erreur à la plateforme` });
    }
    const aSuivre = emises.filter((f) => !f.superpdp_error && estASuivrePlateforme(f.superpdp_status));
    if (aSuivre.length > 0) {
      anomalies.push({ niveau: "orange", libelle: `${pluriel(aSuivre.length, "facture")} en litige ou ${accord(aSuivre.length, "suspendue")}` });
    }
    const sansSiren = annee_.filter((f) => natureOperation(f) === "B2B" && !f.client_siren?.trim());
    if (sansSiren.length > 0) {
      anomalies.push({ niveau: "orange", libelle: `${pluriel(sansSiren.length, "facture")} à une entreprise française sans SIREN client` });
    }
    // Conformite TVA au regime declare dans le profil du client.
    const franchise = (p?.tva_regime ?? "franchise") === "franchise";
    let tvaRegimeOk = true;
    if (franchise) {
      // Seuils (art. 293 B, LF 2025) : seuil majore depasse cette annee, ou
      // seuil de base depasse l'an dernier, la franchise est perdue ; seuil de
      // base depasse cette annee, elle le sera au 1er janvier. Recettes
      // encaissees, comme le tableau de bord du client (sur les factures emises
      // depuis le 1er janvier N-1 : une facture plus ancienne encaissee en N-1
      // n'y entre pas).
      const tot = (an: number) => totauxParCategorie(lignesRecettes(toutes as unknown as FactureRecette[], an));
      const n = tot(annee);
      const n1 = tot(annee - 1);
      const alerte = messageFranchise(etatFranchise({ biens: n.biens.ht, services: n.services.ht }, { biens: n1.biens.ht, services: n1.services.ht }), annee);
      if (alerte) {
        if (alerte.niveau === "rouge") tvaRegimeOk = false;
        anomalies.push({ niveau: alerte.niveau, libelle: alerte.texte });
      }
      // En franchise en base, le client ne doit pas collecter de TVA : une
      // facture avec TVA est une erreur a corriger (art. 293 B CGI).
      const avecTva = annee_.filter((f) => !estAvoir(f) && factureAvecTva(f));
      if (avecTva.length > 0) {
        tvaRegimeOk = false;
        anomalies.push({ niveau: "rouge", code: "tva_en_franchise", nb: avecTva.filter(aCorriger).length, libelle: `${pluriel(avecTva.length, "facture")} avec TVA alors que le dossier est en franchise en base (art. 293 B CGI)` });
      }
    } else if (!p?.tva_periodicite) {
      // Assujetti sans periodicite : impossible de savoir quand il declare.
      tvaRegimeOk = false;
      anomalies.push({ niveau: "orange", code: "sans_periodicite", libelle: "Assujetti à la TVA sans périodicité de déclaration renseignée" });
    }
    // Régime simplifié de TVA supprimé au 1er janvier 2027 (art. 38 LF 2025) :
    // le dossier passe d'office au trimestriel. Signalé dès novembre 2026 pour
    // que la périodicité soit mise à jour (le calendrier, lib/cabinet-tva-
    // calendrier.ts, applique déjà le trimestriel à partir de 2027).
    if (p?.tva_regime !== "franchise" && p?.tva_periodicite === "simplified" && aujourdhui >= "2026-11-01") {
      anomalies.push({ niveau: "orange", code: "regime_simplifie", libelle: "Régime simplifié de TVA supprimé au 1er janvier 2027 : passer en déclaration trimestrielle" });
    }

    // Donnees de reference : un SIRET faux, un n° de TVA incoherent, ou une
    // entreprise raccordee mais pas joignable font rejeter les factures a la
    // plateforme. C'est la premiere chose que craint un cabinet avant la reforme.
    const siretOk = siretValide(p?.siret);
    if (!p?.siret) {
      anomalies.push({ niveau: "orange", code: "siret_manquant", libelle: "SIRET manquant" });
    } else if (!siretOk) {
      anomalies.push({ niveau: "orange", code: "siret_invalide", libelle: "SIRET invalide (clé de contrôle) : risque de rejet des factures" });
    }
    if (raccorde && !joignable) {
      anomalies.push({ niveau: "rouge", code: "non_joignable", libelle: "Raccordé mais pas joignable à l'annuaire : l'entreprise ne peut pas recevoir de factures" });
    }
    const sirenP = toSiren(p?.siret);
    const tvaNum = (p?.tva_number ?? "").replace(/\s/g, "").toUpperCase();
    let tvaNumIncoherent = false;
    if (!franchise && tvaNum) {
      if (!/^FR[0-9A-Z]{2}\d{9}$/.test(tvaNum)) tvaNumIncoherent = true;
      else if (sirenP && tvaNum.slice(-9) !== sirenP) tvaNumIncoherent = true;
    }
    if (tvaNumIncoherent) {
      anomalies.push({ niveau: "orange", code: "tva_numero", libelle: "N° de TVA incohérent avec le SIREN" });
    }

    // Ce qui manque pour EMETTRE. Clients comptes une fois chacun : une facture
    // emise est figee, c'est la fiche du client qu'il faut completer.
    const clientsSansSiren = new Set(sansSiren.map((f) => (f.client_company || f.client_name || f.id).trim().toLowerCase())).size;
    const manquesEmission = [
      ...(raccorde ? [] : ["raccordement à une plateforme"]),
      ...(p?.siret && siretOk ? [] : ["SIRET"]),
      ...(tvaRegimeOk && !tvaNumIncoherent ? [] : ["régime ou n° de TVA"]),
      ...(clientsSansSiren > 0 ? [`SIREN de ${pluriel(clientsSansSiren, "client")}`] : []),
    ];
    // Etat de conformite reforme, pour le tableau de bord du cabinet.
    const conformite = {
      raccordePA: raccorde,
      joignableAnnuaire: joignable,
      siretValide: !!p?.siret && siretOk,
      tvaConforme: tvaRegimeOk && !tvaNumIncoherent,
      pret: joignable && !!p?.siret && siretOk && tvaRegimeOk && !tvaNumIncoherent,
      manquesEmission,
    };
    if (impayes.nb > 0) {
      anomalies.push({ niveau: "orange", libelle: `${pluriel(impayes.nb, "facture")} ${accord(impayes.nb, "échue")} non ${accord(impayes.nb, "payée")}` });
    }
    // Payee sans date de paiement : le FEC et le calendrier TVA datent alors
    // le reglement de la derniere modification de la facture, ce qui peut
    // deplacer sa TVA d'un mois a l'autre. A faire completer par le client.
    const sansDate = toutes.filter((f) => f.status === "paid" && !f.paid_at);
    if (sansDate.length > 0) {
      anomalies.push({ niveau: "orange", libelle: `${pluriel(sansDate.length, "facture")} ${accord(sansDate.length, "payée")} sans date de paiement : le règlement est daté de la dernière modification de la facture` });
    }
    // Relance de pointage restée sans réponse (au moins deux questions) : le
    // client n'a dit ni « payée » ni « pas encore ». Le paiement a peut-être
    // été reçu sans être déclaré, c'est ce que le cabinet doit vérifier.
    const muettes = echues.filter((f) => sansReponse(f, new Date()));
    if (muettes.length > 0) {
      anomalies.push({
        niveau: "orange",
        libelle: `${pluriel(muettes.length, "facture")} ${accord(muettes.length, "échue")} sans réponse du client à la question « payée ? » : paiement peut-être reçu sans être déclaré`,
      });
    }
    // Prestation payée, transmise à la plateforme, mais dont l'encaissement
    // (statut « Encaissée ») n'est jamais parti : pour une prestation de
    // services, c'est lui qui rend la TVA exigible côté administration. La
    // synchronisation le retente pendant sept jours (lib/superpdp-sync.ts) ;
    // au-delà, il faut une intervention, d'où l'alerte au cabinet (20/11/2026).
    const encaissementManquant = emises.filter((f) => encaissementNonTransmis(f, reference));
    if (encaissementManquant.length > 0) {
      anomalies.push({
        niveau: "orange",
        libelle: `${pluriel(encaissementManquant.length, "facture")} ${accord(encaissementManquant.length, "payée")} sans statut « encaissée » transmis à la plateforme`,
      });
    }
    const trous = trousNumerotation(toutes);
    const totalTrous = trous.reduce((n, t) => n + t.manquants.length, 0);
    if (totalTrous > 0) {
      const fmt = (t: { annee: number; manquants: number[] }) =>
        t.manquants.slice(0, 3).map((n) => `${t.annee}-${String(n).padStart(3, "0")}`).join(", ");
      const exemples = trous.map(fmt).join(", ");
      const reste = totalTrous - trous.reduce((n, t) => n + Math.min(t.manquants.length, 3), 0);
      anomalies.push({
        niveau: "orange",
        libelle: `Trou de numérotation : ${pluriel(totalTrous, "numéro")} ${accord(totalTrous, "manquant")} (${exemples}${reste > 0 ? `, +${reste}` : ""})`,
      });
    }
    if (!derniere) {
      anomalies.push({ niveau: "orange", libelle: "Aucune facture émise" });
    } else {
      const jours = Math.floor((reference.getTime() - new Date(derniere).getTime()) / 86_400_000);
      if (jours > JOURS_INACTIVITE) {
        anomalies.push({ niveau: "orange", libelle: `Aucune facture émise depuis ${jours} jours` });
      }
    }

    const aVerifier = achatsAVerifier.get(id) ?? [];
    for (const libelle of aVerifier.slice(0, MAX_ACHATS_A_VERIFIER)) anomalies.push({ niveau: "orange", libelle });
    if (aVerifier.length > MAX_ACHATS_A_VERIFIER) {
      const reste = aVerifier.length - MAX_ACHATS_A_VERIFIER;
      anomalies.push({ niveau: "orange", libelle: `Achats à vérifier : ${reste} autre${reste > 1 ? "s" : ""} point${reste > 1 ? "s" : ""} (liste complète dans la fenêtre d'export)` });
    }

    const niveau: Niveau = anomalies.some((a) => a.niveau === "rouge")
      ? "rouge"
      : anomalies.length > 0
        ? "orange"
        : "vert";

    return {
      id,
      nom: p?.company_name || p?.full_name || "Client sans nom",
      siret: p?.siret ?? null,
      tvaRegime: p?.tva_regime ?? null,
      tvaPeriodicite: p?.tva_periodicite ?? null,
      raccorde,
      conformite,
      // Un avoir est deduit du CA et de la TVA, mais ce n'est pas une facture.
      nbFacturesAnnee: annee_.filter((f) => !estAvoir(f)).length,
      nbFacturesMois: mois.filter((f) => !estAvoir(f)).length,
      caHtMois: ht(mois),
      caHtAnnee: ht(annee_),
      tvaAnnee,
      derniereFacture: derniere,
      impayes,
      anomalies,
      niveau,
    };
  });

  // L'exception d'abord : les dossiers qui demandent une action en tete.
  return dossiers.sort(
    (a, b) => RANG[a.niveau] - RANG[b.niveau] || b.anomalies.length - a.anomalies.length || a.nom.localeCompare(b.nom),
  );
}
