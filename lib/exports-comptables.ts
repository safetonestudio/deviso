import { arrondi2, tvaSurBase } from "./montants";
import { ventilationTva, tauxLigne, type LigneMontant } from "./tva";
import { estNatureLigne } from "./nature-operation";
import { statutFacture } from "./statuts";
import { codePaiementFacture } from "./reference-paiement";
import { PLAN_PAR_DEFAUT, type PlanComptesFec } from "./plan-comptes-fec";

/**
 * Fabrication des exports comptables (FEC et CSV des factures).
 *
 * Source UNIQUE : l'export telecharge par le client depuis son espace et celui
 * que le cabinet recupere depuis son cockpit sortent de ces fonctions. Un
 * correctif ici vaut donc pour les deux, et le cabinet importe exactement le
 * fichier que son client verrait.
 *
 * Les fonctions sont pures : elles recoivent les factures deja lues, la
 * selection (annee, statuts, proprietaire) et le controle d'acces restent a la
 * charge de la route appelante.
 */

export interface FactureExport {
  invoice_number?: string | null;
  issue_date: string;
  due_date?: string | null;
  client_name?: string | null;
  client_company?: string | null;
  client_siren?: string | null;
  status: string;
  total_ht?: number | null;
  total_ttc?: number | null;
  tva_rate: number;
  items?: unknown;
  invoice_type?: string | null;
  type_code?: string | null;
  operation_category?: string | null;
  paid_at?: string | null;
  updated_at?: string | null;
  payment_link_url?: string | null;
  /** Option pour la TVA d'apres les debits (prestations de services). */
  payment_on_debit?: boolean | null;
  /**
   * Paiement par carte constate chez Stripe (table paiements_carte). Present :
   * le reglement passe par le compte d'attente des paiements par carte, les
   * frais Stripe sont une charge, et le versement en banque solde l'attente.
   */
  carte?: PaiementCarteExport | null;
  /**
   * Avoir regle « par carte » dont la facture d'origine a ete remboursee dans
   * Stripe : le remboursement sort du compte d'attente, pas de la banque.
   */
  rembourse_par_carte?: boolean | null;
}

export interface PaiementCarteExport {
  frais: number | null;
  net: number | null;
  payout_id: string | null;
  /** Date d'arrivee du versement en banque (ISO). */
  verse_le: string | null;
}

/**
 * Un versement de Stripe vers la banque (table versements_carte) : montant
 * EXACT du virement recu, qui peut regrouper des paiements d'autres periodes
 * ou faits hors Deviso. Exporte dans la periode de son ARRIVEE, pas de la
 * facture : c'est la ligne du releve bancaire.
 */
export interface VersementCarteExport {
  payout_id: string;
  montant: number;
  /** Date d'arrivee en banque (ISO). */
  arrive_le: string;
}

/**
 * Mouvement par carte qui n'est pas le reglement d'une facture (revue du
 * 10/12) : sans lui, l'argent entre ou sort du solde Stripe sans ecriture et
 * le compte d'attente ne se solde jamais au versement.
 *  - `paiement_non_affecte` : paiement recu qui n'a pas regle la facture
 *    (double paiement, montant different, facture annulee) ; le client a un
 *    credit chez l'utilisateur jusqu'au remboursement ;
 *  - `remboursement` : remboursement fait dans Stripe, sort du solde Stripe.
 */
export interface MouvementCarteExport {
  nature: "paiement_non_affecte" | "remboursement";
  /** Date du paiement ou du remboursement (ISO). */
  date: string;
  montant: number;
  /** Frais Stripe d'un paiement non affecte. */
  frais?: number | null;
  /** Numero de la facture concernee. */
  ref: string;
  client_company?: string | null;
  client_name?: string | null;
  client_siren?: string | null;
}

export type MouvementOuVersementCarte = VersementCarteExport | MouvementCarteExport;

function libelleClient(inv: { client_company?: string | null; client_name?: string | null }): string {
  return (inv.client_company || inv.client_name || "CLIENT")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, "").slice(0, 17);
}

/**
 * Un achat, normalise pour l'ecriture (20/11/2026). Deux sources, lues par
 * lib/achats-export.ts : les factures recues par la plateforme agreee
 * (fournisseurs francais) et les achats aupres de fournisseurs etrangers
 * (e-reporting). Montants en EUROS ; la devise d'origine est conservee pour
 * les colonnes Montantdevise / Idevise du FEC.
 */
export interface AchatExport {
  /** Numero de la facture du fournisseur. */
  ref: string;
  /** Date de la facture, AAAA-MM-JJ. */
  date: string;
  fournisseur: string;
  /** SIREN du fournisseur francais. */
  siren?: string | null;
  /** N° de TVA intracommunautaire du fournisseur etranger. */
  tvaIntra?: string | null;
  categorie?: "biens" | "services" | null;
  /** Montant hors taxe en euros. */
  ht: number;
  /** TVA par taux, en euros (deductible, ou autoliquidee si `autoliquidation`). */
  tvas: { taux: number; montant: number }[];
  /** Avoir recu : ecriture en sens inverse. */
  avoir?: boolean;
  /**
   * Achat a l'etranger : le fournisseur ne facture pas la TVA francaise,
   * l'acheteur la doit ET la deduit (4452 au credit, 44566x au debit), et le
   * fournisseur n'est du que du hors taxe.
   */
  autoliquidation?: boolean;
  /**
   * TVA ETRANGERE facturee par un fournisseur etranger : non deductible en
   * France, elle s'ajoute a la charge et au du fournisseur.
   */
  tvaEtrangere?: boolean;
  /** Dossier en franchise en base : aucune TVA deductible, elle va en charge. */
  nonDeductible?: boolean;
  /**
   * Facture d'ACOMPTE recue (type 386) : ce n'est pas encore une charge, c'est
   * une avance au fournisseur (4091). Sa TVA se deduit des maintenant.
   */
  acompte?: boolean;
  /**
   * Acomptes que cette facture de SOLDE reprend (montant deja verse, BT-113),
   * retrouves par lib/achats-export.ts. Le solde porte le total : on solde
   * l'avance et on ne deduit que la TVA qui ne l'a pas deja ete.
   */
  imputations?: {
    ref: string; ht: number; ttc: number; tvas: { taux: number; montant: number }[];
    /** TVA autoliquidee (AE) deja passee sur l'acompte. */
    autoliquidees?: { taux: number; montant: number }[];
  }[];
  /**
   * TVA AUTOLIQUIDEE sur une facture recue d'un fournisseur francais
   * (categorie AE : sous-traitance du batiment, art. 283-2 nonies du CGI) : la
   * facture ne porte pas de TVA, l'acheteur la doit (4452 au credit) et la
   * deduit (445662 au debit), ou la porte en charge en franchise. Le
   * fournisseur n'est du que de ce que dit la facture.
   */
  autoliquidees?: { taux: number; montant: number }[];
  /**
   * D'ou vient la TVA autoliquidee, pour la ventiler par sous-compte de 4452 :
   * fournisseur de l'UE (TVA due intracommunautaire), fournisseur hors UE, ou
   * autoliquidation interne francaise (categorie AE). Defaut : UE.
   */
  origineAutoliq?: "ue" | "hors_ue" | "france";
  /** Devise d'origine si autre que l'euro, et montant du fournisseur dans cette devise. */
  devise?: string | null;
  montantDevise?: number | null;
}

/**
 * Ecriture dont les debits ne valent pas les credits. Jamais exportee : la
 * route refuse le fichier en nommant la piece, plutot que de livrer au
 * cabinet une comptabilite fausse.
 */
export class EcritureDesequilibree extends Error {
  constructor(public piece: string, public ecart: number) {
    super(`Ecriture ${piece} desequilibree de ${ecart.toFixed(2)} EUR : export refuse`);
  }
}

/** Bornes d'un exercice, AAAAMMJJ incluses. */
export type PeriodeExercice = { debut: string; fin: string };

/** Exercice calendaire (le seul que Deviso sait sortir aujourd'hui). */
export function periodeAnnee(annee: string | number): PeriodeExercice {
  return { debut: `${annee}0101`, fin: `${annee}1231` };
}

/** Statuts qui entrent dans le FEC : une facture emise, payee ou non. */
export const STATUTS_FEC = ["sent", "paid"] as const;

/** Facture d'acompte EMISE (type 386, ou invoice_type « acompte »). */
export function estAcompteVente(inv: Pick<FactureExport, "invoice_type" | "type_code">): boolean {
  return inv.invoice_type === "acompte" || inv.type_code === "386";
}

export function estAvoir(inv: Pick<FactureExport, "invoice_type" | "type_code">): boolean {
  return inv.invoice_type === "avoir" || inv.type_code === "381";
}

function fecDate(dateStr: string): string {
  const d = new Date(dateStr);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("");
}

function amt(n: number): string {
  return n.toFixed(2).replace(".", ",");
}

/**
 * Code du compte auxiliaire client.
 *
 * Il etait derive de l'INDEX DE LA LIGNE dans l'export (code different a
 * chaque facture), puis du nom du client (stable, mais un client renomme
 * changeait de compte et le cabinet voyait apparaitre un doublon). Depuis le
 * 20/11/2026 : le SIREN quand on l'a, identifiant legal qui ne bouge pas ; a
 * defaut, une empreinte du nom normalise.
 */
function clientCode(siren: string | null | undefined, nomNormalise: string): string {
  const chiffres = (siren ?? "").replace(/\D/g, "");
  if (chiffres.length === 9 || chiffres.length === 14) return `C${chiffres.slice(0, 9)}`;
  // Empreinte complete sur 32 bits, en base 36 (7 caracteres, 8 avec le
  // « C », ce que Quadra accepte). Jusqu'au 11/12/2026 elle etait ramenee a
  // 5 chiffres : sur 500 noms de particuliers, 3 paires partageaient un
  // compte (« Paul Richard » et « Lea Richard »). Deux homonymes parfaits
  // restent sur le meme compte : sans SIREN, le nom est tout ce qu'on a.
  let h = 0;
  for (let i = 0; i < nomNormalise.length; i++) {
    h = (h * 31 + nomNormalise.charCodeAt(i)) >>> 0;
  }
  return `C${h.toString(36).toUpperCase().padStart(7, "0")}`;
}

/**
 * Code du compte auxiliaire fournisseur : « F » + SIREN pour un fournisseur
 * francais, « F » + n° de TVA pour un fournisseur etranger, a defaut une
 * empreinte du nom. Stable d'un export a l'autre.
 */
function fournisseurCode(siren: string | null | undefined, tvaIntra: string | null | undefined, nomNormalise: string): string {
  const chiffres = (siren ?? "").replace(/\D/g, "");
  if (chiffres.length === 9 || chiffres.length === 14) return `F${chiffres.slice(0, 9)}`;
  const tva = (tvaIntra ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (tva.length >= 4) return `F${tva}`.slice(0, 17);
  let h = 0;
  for (let i = 0; i < nomNormalise.length; i++) h = (h * 31 + nomNormalise.charCodeAt(i)) >>> 0;
  return `F${h.toString(36).toUpperCase()}`;
}

/** Texte venu d'un tiers (numero, nom) : sans tabulation ni retour a la ligne, qui casseraient les colonnes. */
const texteSur = (s: string) => s.replace(/[\t\r\n]+/g, " ").trim();

const libelleTiers = (nom: string) =>
  nom.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, "").slice(0, 17);

/** Code de lettrage : AAA, AAB, ... (trois lettres, 17 576 codes). */
function codeLettrage(n: number): string {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return a[Math.floor(n / 676) % 26] + a[Math.floor(n / 26) % 26] + a[n % 26];
}

/**
 * Rang de lettrage STABLE d'un document, tire de son numero (11/12/2026).
 * Avant, le rang suivait l'ordre dans le fichier : chaque export recommencait
 * a « AAA », et un cabinet qui importe mois par mois lettrait ensemble des
 * factures sans rapport. Facture AAAA-NNN : rang NNN ; avoir AC-AAAA-NNN :
 * 10 000 + NNN (sa serie a ses propres numeros). Les numeros recommencent
 * chaque annee, mais une facture et son reglement d'annees differentes ne sont
 * jamais lettres dans le meme fichier (ecrituresComptables). Numero illisible
 * ou trop grand : null, un code de repli sur quatre lettres est pris.
 */
function rangLettrageStable(ref: string, avoir: boolean): number | null {
  const m = ref.match(/(\d+)\s*$/);
  if (!m) return null;
  const n = Number(m[1]) + (avoir || /^AC-/i.test(ref) ? 10_000 : 0);
  return n < 17_576 ? n : null;
}

/**
 * TVA exigible a l'encaissement (prestations de services sans option pour
 * les debits) : a la facture, la TVA va au compte d'attente 44574 « TVA
 * collectee non exigible » ; au paiement, elle passe au 44571. Sans cette
 * separation, le cabinet devait reprendre a la main la TVA de chaque
 * prestation non encore payee avant de declarer. Livraisons de biens et
 * operations mixtes : TVA exigible a la facturation, directement en 44571.
 */
function tvaSurEncaissements(inv: FactureExport): boolean {
  // Acompte : biens et facture mixte a l'encaissement (CGI 269-2-a) ;
  // prestations, comme toujours, sauf option pour les debits.
  if (estAcompteVente(inv) && (inv.operation_category === "goods" || inv.operation_category === "mixed")) return true;
  const services = inv.operation_category !== "goods" && inv.operation_category !== "mixed";
  return services && !inv.payment_on_debit;
}

/**
 * Ventilation d'une facture entre ventes de biens et prestations, LIGNE PAR
 * LIGNE (23/11/2026). Avant, une facture mixte partait en entier en 706 avec
 * sa TVA exigible a la facturation ; desormais chaque ligne qui porte sa
 * nature (`items[].nature`, lib/nature-operation.ts) va a son compte (707 /
 * 706), et la TVA de ses prestations suit la regle des prestations
 * (exigible a l'encaissement, compte d'attente 44574, sauf option debits).
 *
 * Ligne SANS nature : lecture historique, inchangee. Elle prend la nature de
 * la facture ; sur une facture mixte, elle part en 706 avec TVA exigible a la
 * facturation, comme avant. On ne reclasse pas un passe qu'on ne connait pas.
 *
 * L'equilibre est garanti par construction : le HT des prestations est le HT
 * de la facture MOINS celui des biens, et pour chaque taux la TVA mise en
 * attente est la TVA du taux MOINS la part exigible. Les totaux de la facture
 * (client, TVA par taux) sont donc ceux d'avant, seule leur repartition change.
 */
export type VentilationNature = {
  biensHt: number;
  servicesHt: number;
  /** Par taux : TVA exigible a la facturation et TVA en attente d'encaissement. */
  tvas: { taux: number; exigible: number; attente: number }[];
};

export function ventilationParNature(inv: FactureExport): VentilationNature {
  const ht = arrondi2(inv.total_ht ?? 0);
  const lignes = ((inv.items ?? []) as (LigneMontant & { nature?: unknown })[]);
  const vent = ventilationTva(lignes, inv.tva_rate);
  const attenteFacture = tvaSurEncaissements(inv);
  const debits = !!inv.payment_on_debit;
  const cat = inv.operation_category;

  // Nature et exigibilite de chaque ligne.
  const acompte = estAcompteVente(inv);
  const parts = lignes.map((l) => {
    const total = arrondi2(Number(l.total) || 0);
    const taux = tauxLigne(l, inv.tva_rate);
    // Facture d'acompte : la TVA est exigible a l'encaissement de l'acompte,
    // pour des biens comme pour des prestations (CGI 269-2-a, depuis le
    // 01/01/2023), sauf option pour les debits sur des prestations.
    if (acompte) {
      const biens = estNatureLigne(l.nature) ? l.nature === "goods" : cat === "goods";
      return { total, taux, biens, attente: biens || !debits };
    }
    if (estNatureLigne(l.nature)) {
      const biens = l.nature === "goods";
      return { total, taux, biens, attente: !biens && !debits };
    }
    return { total, taux, biens: cat === "goods", attente: attenteFacture };
  });

  let biensHt: number;
  let servicesHt: number;
  if (parts.length === 0) {
    biensHt = cat === "goods" ? ht : 0;
    servicesHt = arrondi2(ht - biensHt);
  } else if (parts.every((p) => p.biens)) {
    biensHt = ht;
    servicesHt = 0;
  } else {
    biensHt = arrondi2(parts.filter((p) => p.biens).reduce((s, p) => s + p.total, 0));
    servicesHt = arrondi2(ht - biensHt);
  }

  const tvas = vent.groupes
    .filter((g) => g.montant_tva > 0)
    .map((g) => {
      const duTaux = parts.filter((p) => p.taux === g.taux);
      const total = arrondi2(g.montant_tva);
      // Pas de lignes lisibles (facture sans detail) : regle de la facture.
      if (duTaux.length === 0) return { taux: g.taux, exigible: attenteFacture ? 0 : total, attente: attenteFacture ? total : 0 };
      if (duTaux.every((p) => p.attente)) return { taux: g.taux, exigible: 0, attente: total };
      if (duTaux.every((p) => !p.attente)) return { taux: g.taux, exigible: total, attente: 0 };
      const baseExigible = arrondi2(duTaux.filter((p) => !p.attente).reduce((s, p) => s + p.total, 0));
      const exigible = tvaSurBase(baseExigible, g.taux);
      return { taux: g.taux, exigible, attente: arrondi2(total - exigible) };
    });

  return { biensHt, servicesHt, tvas };
}

export type LigneEcriture = {
  compte: string; compteLib: string; auxNum: string; auxLib: string; debit: number; credit: number;
  lettrage?: string; dateLet?: string;
  /** Rang du reglement lettre (0, 1, 2...) : chaque format en tire son propre code. */
  rangLettrage?: number;
  /** SIREN du tiers, sur les lignes client ou fournisseur (formats qui codent l'auxiliaire autrement). */
  siren?: string | null;
  /** Nature du tiers d'une ligne auxiliaire (Quadra : C ou F, collectif 411 ou 401). */
  tiers?: "client" | "fournisseur";
  /** Montant dans la devise d'origine, et cette devise (FEC : Montantdevise, Idevise). */
  montantDevise?: number;
  devise?: string;
};
type Ligne = LigneEcriture;
/** Ecriture triee et numerotee, commune au FEC et aux formats des logiciels. Dates AAAAMMJJ. */
export type EcritureComptable = {
  journal: string; journalLib: string; num: string; date: string; ref: string; lib: string;
  /** Vente (porte la piece : le PDF de la facture), reglement, achat, ou TVA rendue exigible (export sans la banque). */
  nature: "vente" | "reglement" | "achat" | "tva";
  lignes: LigneEcriture[];
};
type Ecriture = Omit<EcritureComptable, "num"> & { ordre: number };

/**
 * Contenu du FEC (separateur tabulation, fin de ligne CRLF), conforme a
 * l'article A47 A-1 du LPF et importable sans retouche (20/11/2026) :
 * ecritures triees par date de validation, numerotees en continu par journal,
 * lettrage entre la facture et son reglement sur le compte client, TVA sur
 * encaissements en compte d'attente.
 *
 * Choix assume, PAS de compte 4191 pour les acomptes : Deviso emet l'acompte
 * puis un solde qui ne facture que le reste. Chaque document est donc une
 * vente a part entiere ; passer l'acompte en 4191 laisserait ce compte non
 * solde, la facture de solde ne reprenant pas l'acompte.
 */
export function ecrituresComptables(
  invoices: FactureExport[],
  plan: PlanComptesFec = PLAN_PAR_DEFAUT,
  achats: AchatExport[] = [],
  periode?: PeriodeExercice,
  versementsCarte: MouvementOuVersementCarte[] = [],
): EcritureComptable[] {
  // Exercice (11/12/2026, audit comptable) : chaque ecriture est retenue sur
  // SA date. Avant, le FEC d'une annee prenait les factures emises dans
  // l'annee AVEC leur reglement, meme encaisse l'annee suivante (ecriture de
  // banque datee hors exercice), et perdait les encaissements de l'annee sur
  // des factures de l'annee precedente (et le virement 44574 -> 44571 de leur
  // TVA). Sans periode : toutes les ecritures, comme avant.
  const dans = (d: string) => !periode || (d >= periode.debut && d <= periode.fin);

  const ecritures: Ecriture[] = [];
  let nLettrage = 0;
  // Journal des mouvements Stripe (hors versement en banque) : celui de la
  // banque, ou les operations diverses quand la banque n'est pas exportee.
  const journalCarte = plan.sansBanque
    ? { journal: plan.journalOd, journalLib: "Operations diverses" }
    : { journal: plan.journalBanque, journalLib: "Banque" };

  invoices.forEach((inv, i) => {
    const date = fecDate(inv.issue_date);
    const ref = inv.invoice_number ?? "";
    const clientLib = (inv.client_company || inv.client_name || "CLIENT")
      .normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, "").slice(0, 17);

    /**
     * Un avoir s'enregistre en SENS INVERSE d'une facture.
     *
     * Les montants d'un avoir sont positifs (regle BR-27), le type du document
     * porte le sens. Le traiter comme une facture doublait le chiffre
     * d'affaires et la TVA collectee tout en gardant l'equilibre debit/credit,
     * donc sans que le controle de coherence du cabinet ne voie rien. On
     * inverse le sens des ecritures, ce qui laisse la trace de l'avoir.
     */
    const avoir = estAvoir(inv);
    const lib = `${avoir ? "Avoir" : "Facture"} ${ref}`;
    const cCode = clientCode(inv.client_siren, clientLib);
    const ht = arrondi2(inv.total_ht ?? 0);
    const ttc = arrondi2(inv.total_ttc ?? 0);
    const ventNat = ventilationParNature(inv);
    const payee = inv.status === "paid";
    // Reglement passe par Stripe (paiement, ou avoir rembourse dans Stripe) :
    // il n'est PAS sur le releve de banque, qui ne montre que le versement
    // global, net des frais. Il reste donc ecrit meme sans la banque, hors du
    // journal de banque.
    const carte = !avoir && inv.carte ? inv.carte : null;
    const parCarte = Boolean(carte) || (avoir && Boolean(inv.rembourse_par_carte));
    const payDate = payee ? fecDate(inv.paid_at || inv.updated_at || inv.issue_date) : "";
    const venteDans = dans(date);
    const reglementDans = payee && dans(payDate);
    // Lettrage seulement si la facture ET son reglement sont dans le fichier :
    // une facture encaissee apres la cloture reste ouverte au 411 de cet
    // exercice ; un reglement d'une facture d'un exercice precedent se lettre
    // chez le cabinet, avec l'ecriture qu'il a deja.
    // Sans la banque, le reglement n'est pas dans le fichier (sauf par carte) :
    // c'est le releve du cabinet qui soldera le client, et lui qui lettrera.
    const lettrer = venteDans && reglementDans && (!plan.sansBanque || parCarte);
    const stable = rangLettrageStable(ref, avoir);
    const rang = stable ?? undefined;
    const lettre = !lettrer ? undefined : stable !== null ? codeLettrage(stable) : `Z${codeLettrage(nLettrage++)}`;


    // Sens d'une ligne : `debitSurFacture` dit si elle est au debit sur une
    // facture ; un avoir inverse tout.
    const sens = (montant: number, debitSurFacture: boolean) =>
      debitSurFacture !== avoir ? { debit: montant, credit: 0 } : { debit: 0, credit: montant };
    // Montant signe : un negatif (ligne de remise dans une facture mixte,
    // donnee anterieure au refus des lignes negatives) passe de l'autre cote
    // en valeur absolue au lieu d'etre ignore ou ecrit negatif. Sans cela, la
    // TVA negative d'une part tombait sous le seuil `> 0`, l'autre part
    // portait tout, et l'ecriture etait desequilibree.
    const sensSigne = (montant: number, debitSurFacture: boolean) =>
      montant < 0 ? sens(arrondi2(-montant), !debitSurFacture) : sens(montant, debitSurFacture);

    // Produits : 707 « ventes de marchandises » et/ou 706 « prestations de
    // services », ventiles ligne par ligne (ventilationParNature). Credites sur
    // une facture, debites sur un avoir. Toujours au moins une ligne produit.
    const produits: Ligne[] = [];
    if (ventNat.biensHt !== 0) produits.push({ compte: plan.ventesBiens, compteLib: "Ventes de marchandises", auxNum: "", auxLib: "", ...sensSigne(ventNat.biensHt, false) });
    if (ventNat.servicesHt !== 0) produits.push({ compte: plan.ventesServices, compteLib: "Prestations de services", auxNum: "", auxLib: "", ...sensSigne(ventNat.servicesHt, false) });
    if (produits.length === 0) {
      const biens = inv.operation_category === "goods";
      produits.push({ compte: biens ? plan.ventesBiens : plan.ventesServices, compteLib: biens ? "Ventes de marchandises" : "Prestations de services", auxNum: "", auxLib: "", ...sens(ht, false) });
    }
    const tvasAttente = ventNat.tvas.filter((t) => t.attente !== 0);

    const lignesVente: Ligne[] = [
      // Client : debite sur une facture (il doit), credite sur un avoir.
      { compte: plan.clients, compteLib: "Clients", auxNum: cCode, auxLib: clientLib, ...sens(ttc, true), lettrage: lettre, dateLet: lettre ? payDate : undefined, rangLettrage: lettre ? rang : undefined, siren: inv.client_siren, tiers: "client" },
      ...produits,
      ...ventNat.tvas.flatMap((t) => [
        ...(t.exigible !== 0 ? [{ compte: plan.tvaCollectee, compteLib: `TVA collectee ${t.taux}%`, auxNum: "", auxLib: "", ...sensSigne(t.exigible, false) }] : []),
        ...(t.attente !== 0 ? [{ compte: plan.tvaNonExigible, compteLib: `TVA collectee non exigible ${t.taux}%`, auxNum: "", auxLib: "", ...sensSigne(t.attente, false) }] : []),
      ]),
    ];
    if (venteDans) ecritures.push({ journal: plan.journalVentes, journalLib: "Ventes", date, ref, lib, nature: "vente", lignes: lignesVente, ordre: i * 2 });

    if (reglementDans) {
      const payLib = `${avoir ? "Remboursement" : "Reglement"} ${ref}`;
      // Paye par carte : l'argent n'est pas encore en banque, il est chez
      // Stripe (compte d'attente) ; la banque ne le recoit qu'au versement,
      // net des frais. Ecrire 512 ici ferait une ligne de banque introuvable
      // sur le releve et oublierait les frais.
      // Le paiement rend la TVA exigible : du compte d'attente au 44571.
      const virementTva: Ligne[] = tvasAttente.flatMap((t) => [
        { compte: plan.tvaNonExigible, compteLib: `TVA collectee non exigible ${t.taux}%`, auxNum: "", auxLib: "", ...sensSigne(t.attente, true) },
        { compte: plan.tvaCollectee, compteLib: `TVA collectee ${t.taux}%`, auxNum: "", auxLib: "", ...sensSigne(t.attente, false) },
      ]);
      if (plan.sansBanque && !parCarte) {
        // Le cabinet a deja le mouvement bancaire. Reste le virement de la TVA,
        // que son releve ne peut pas deviner : en operations diverses.
        if (virementTva.length > 0) ecritures.push({ journal: plan.journalOd, journalLib: "Operations diverses", date: payDate, ref, lib: `TVA exigible ${ref}`, nature: "tva", lignes: virementTva, ordre: i * 2 + 1 });
        return;
      }
      const lignesBanque: Ligne[] = [
        // Un avoir rembourse sort de la banque (ou du solde Stripe), il n'y entre pas.
        parCarte
          ? { compte: plan.attenteCarte, compteLib: "Paiements carte a recevoir", auxNum: "", auxLib: "", ...sens(ttc, true) }
          : { compte: plan.banque, compteLib: "Banque", auxNum: "", auxLib: "", ...sens(ttc, true) },
        { compte: plan.clients, compteLib: "Clients", auxNum: cCode, auxLib: clientLib, ...sens(ttc, false), lettrage: lettre, dateLet: lettre ? payDate : undefined, rangLettrage: lettre ? rang : undefined, siren: inv.client_siren, tiers: "client" },
      ];
      lignesBanque.push(...virementTva);
      ecritures.push({ ...(parCarte ? journalCarte : { journal: plan.journalBanque, journalLib: "Banque" }), date: payDate, ref, lib: payLib, nature: "reglement", lignes: lignesBanque, ordre: i * 2 + 1 });

      if (carte) {
        const frais = arrondi2(carte.frais ?? 0);
        if (frais > 0) {
          ecritures.push({
            ...journalCarte, date: payDate, ref, lib: `Frais carte ${ref}`, nature: "reglement",
            lignes: [
              { compte: plan.fraisCarte, compteLib: "Frais paiements carte", auxNum: "", auxLib: "", debit: frais, credit: 0 },
              { compte: plan.attenteCarte, compteLib: "Paiements carte a recevoir", auxNum: "", auxLib: "", debit: 0, credit: frais },
            ],
            ordre: i * 2 + 1,
          });
        }
      }
    }
  });

  // Versements de Stripe en banque : UNE ecriture par versement, au montant
  // EXACT du virement recu et a sa date d'arrivee (revue du 09/12 : la somme
  // des paiements de l'export ne fait pas le virement quand il regroupe des
  // paiements d'une autre periode, des remboursements ou des ventes hors
  // Deviso). La ligne de banque se retrouve telle quelle sur le releve.
  let k = 0;
  for (const v of versementsCarte) {
    if ("nature" in v) {
      const montant = arrondi2(v.montant);
      if (montant <= 0) continue;
      const clientLib = libelleClient(v);
      const client = { compte: plan.clients, compteLib: "Clients", auxNum: clientCode(v.client_siren, clientLib), auxLib: clientLib, siren: v.client_siren, tiers: "client" as const };
      const attente = { compte: plan.attenteCarte, compteLib: "Paiements carte a recevoir", auxNum: "", auxLib: "" };
      const date = fecDate(v.date);
      if (!dans(date)) continue;
      if (v.nature === "paiement_non_affecte") {
        ecritures.push({
          ...journalCarte, date, ref: v.ref, lib: `Paiement carte non affecte ${v.ref}`, nature: "reglement",
          lignes: [{ ...attente, debit: montant, credit: 0 }, { ...client, debit: 0, credit: montant }],
          ordre: invoices.length * 2 + k++,
        });
        const frais = arrondi2(v.frais ?? 0);
        if (frais > 0) {
          ecritures.push({
            ...journalCarte, date, ref: v.ref, lib: `Frais carte ${v.ref}`, nature: "reglement",
            lignes: [
              { compte: plan.fraisCarte, compteLib: "Frais paiements carte", auxNum: "", auxLib: "", debit: frais, credit: 0 },
              { ...attente, debit: 0, credit: frais },
            ],
            ordre: invoices.length * 2 + k++,
          });
        }
      } else {
        ecritures.push({
          ...journalCarte, date, ref: v.ref, lib: `Remboursement carte ${v.ref}`, nature: "reglement",
          lignes: [{ ...client, debit: montant, credit: 0 }, { ...attente, debit: 0, credit: montant }],
          ordre: invoices.length * 2 + k++,
        });
      }
      continue;
    }
    // Le versement, lui, est au releve : sans la banque, c'est le cabinet qui
    // l'apporte, et qui solde le compte d'attente avec.
    if (plan.sansBanque || !dans(fecDate(v.arrive_le))) continue;
    const montant = arrondi2(v.montant);
    if (montant <= 0) continue;
    ecritures.push({
      journal: plan.journalBanque, journalLib: "Banque", date: fecDate(v.arrive_le), ref: v.payout_id.slice(-12), lib: "Versement Stripe", nature: "reglement",
      lignes: [
        { compte: plan.banque, compteLib: "Banque", auxNum: "", auxLib: "", debit: montant, credit: 0 },
        { compte: plan.attenteCarte, compteLib: "Paiements carte a recevoir", auxNum: "", auxLib: "", debit: 0, credit: montant },
      ],
      ordre: invoices.length * 2 + k++,
    });
  }

  // ── Achats : journal des achats ─────────────────────────────────────────
  //
  // Facture d'un fournisseur francais : charge et TVA deductible au debit,
  // fournisseur au credit pour le TTC. Achat a l'etranger (autoliquidation) :
  // le fournisseur n'est du que du hors taxe ; la TVA francaise est due par
  // l'acheteur (4452 au credit) et deductible dans le meme temps (44566x au
  // debit). Un avoir recu inverse le tout. Le fournisseur est credite de la
  // SOMME des autres lignes : l'ecriture est toujours equilibree.
  achats.forEach((a, j) => {
    if (!dans(fecDate(a.date))) return;
    const fLib = libelleTiers(a.fournisseur || "FOURNISSEUR");
    const fCode = fournisseurCode(a.siren, a.tvaIntra, fLib);
    const ref = texteSur(a.ref);
    const avoir = !!a.avoir;
    const sens = (montant: number, debitSurFacture: boolean) =>
      debitSurFacture !== avoir ? { debit: montant, credit: 0 } : { debit: 0, credit: montant };
    const ht = arrondi2(a.ht);
    const tvasTotales = a.tvas.map((t) => ({ taux: t.taux, montant: arrondi2(t.montant) })).filter((t) => t.montant > 0);
    // Solde d'acompte : la TVA deja deduite sur l'acompte ne se deduit pas une
    // seconde fois. On la retire du meme taux (a defaut, du premier).
    const imputations = !avoir && !a.autoliquidation ? a.imputations ?? [] : [];
    const compteTvaDue =
      a.origineAutoliq === "hors_ue" ? plan.tvaAutoliquideeHorsUe : a.origineAutoliq === "france" ? plan.tvaAutoliquideeFrance : plan.tvaAutoliquidee;
    const tvas = tvasTotales.map((t) => ({ ...t }));
    if (!a.nonDeductible && !a.tvaEtrangere) {
      for (const imp of imputations) {
        for (const ti of imp.tvas) {
          // Au meme taux seulement. Un taux de l'acompte absent du solde (solde
          // exonere, ou taux different) : sa TVA deja deduite est reprise
          // (ligne negative a ce taux), jamais deplacee sur un autre taux.
          const cible = tvas.find((t) => t.taux === ti.taux);
          if (cible) cible.montant = arrondi2(cible.montant - ti.montant);
          else tvas.push({ taux: ti.taux, montant: arrondi2(-ti.montant) });
        }
      }
    }
    const tvaRetiree = arrondi2(tvasTotales.reduce((s, t) => s + t.montant, 0) - tvas.reduce((s, t) => s + t.montant, 0));
    const biens = a.categorie === "biens";
    // La charge porte le HT, plus toute TVA qui ne se deduit pas : TVA
    // etrangere, ou TVA d'un dossier en franchise.
    let charge = ht;
    let duFournisseur = ht;
    const lignesTva: Ligne[] = [];
    for (const t of tvas) {
      if (a.autoliquidation) {
        // TVA due (4452) dans tous les cas ; deductible (44566x) sauf franchise,
        // ou elle est une charge.
        if (a.nonDeductible) charge += t.montant;
        else lignesTva.push({ compte: plan.tvaDeductibleAutoliq, compteLib: `TVA deductible autoliquidee ${t.taux}%`, auxNum: "", auxLib: "", ...sens(t.montant, true) });
        lignesTva.push({ compte: compteTvaDue, compteLib: `TVA due autoliquidee ${t.taux}%`, auxNum: "", auxLib: "", ...sens(t.montant, false) });
      } else if (a.tvaEtrangere || a.nonDeductible) {
        charge += t.montant;
        duFournisseur += t.montant;
      } else {
        if (t.montant !== 0) lignesTva.push({ compte: plan.tvaDeductible, compteLib: `TVA deductible ${t.taux}%`, auxNum: "", auxLib: "", ...sens(t.montant, true) });
        duFournisseur += t.montant;
      }
    }
    // Autoliquidation d'une facture francaise (AE) : due et deductible, sans
    // toucher au du fournisseur.
    // Solde d'un acompte AE : la TVA autoliquidee de l'acompte a deja ete
    // passee (due et deduite) ; on ne passe que le reste. En franchise, la
    // charge porte bien le total : la part de l'acompte, portee en 4091 avec
    // l'avance, en sort avec elle (voir l'imputation plus bas).
    const autoliqRestante = (a.autoliquidees ?? []).map((t) => ({ ...t }));
    let autoliqImputee = 0;
    for (const imp of imputations) {
      for (const ti of imp.autoliquidees ?? []) {
        // Meme taux d'abord ; a defaut, sur la part AE du solde quel que soit
        // son taux (le total du 4452 reste juste, le cabinet est prevenu par
        // lib/achats-export.ts que les taux different).
        const cible = autoliqRestante.find((t) => t.taux === ti.taux) ?? autoliqRestante[0];
        if (cible) cible.montant = arrondi2(cible.montant - ti.montant);
        // En franchise, l'avance soldee porte cette TVA (4091) : la charge la
        // recoit dans tous les cas, sinon l'ecriture serait desequilibree.
        autoliqImputee += ti.montant;
      }
    }
    if (a.nonDeductible) charge += autoliqImputee;
    for (const t of autoliqRestante) {
      const m = arrondi2(t.montant);
      if (m === 0) continue;
      if (a.nonDeductible) charge += m;
      else lignesTva.push({ compte: plan.tvaDeductibleAutoliq, compteLib: `TVA deductible autoliquidee ${t.taux}%`, auxNum: "", auxLib: "", ...sens(m, true) });
      lignesTva.push({ compte: compteTvaDue, compteLib: `TVA due autoliquidee ${t.taux}%`, auxNum: "", auxLib: "", ...sens(m, false) });
    }
    // Le fournisseur est du du TTC de la facture : la TVA retiree ci-dessus
    // reste due, elle a seulement deja ete deduite.
    duFournisseur += tvaRetiree;
    const lignes: Ligne[] = [
      // Un acompte n'est pas une charge : avance au fournisseur (4091).
      a.acompte
        ? { compte: plan.avancesFournisseurs, compteLib: "Acomptes verses aux fournisseurs", auxNum: "", auxLib: "", ...sens(arrondi2(charge), true) }
        : { compte: biens ? plan.achatsBiens : plan.achatsServices, compteLib: biens ? "Achats de marchandises" : "Achats de prestations", auxNum: "", auxLib: "", ...sens(arrondi2(charge), true) },
      ...lignesTva,
    ];
    // Solde : l'avance est soldee (HT, ou TTC si la TVA n'etait pas
    // deductible, comme elle a ete portee a l'acompte) ; le fournisseur n'est
    // plus du que du reste.
    for (const imp of imputations) {
      // En franchise, l'acompte AE a aussi porte sa TVA autoliquidee en 4091.
      const autoliqImp = a.nonDeductible ? (imp.autoliquidees ?? []).reduce((x, t) => x + t.montant, 0) : 0;
      const avance = a.nonDeductible || a.tvaEtrangere ? imp.ttc + autoliqImp : imp.ht;
      lignes.push({ compte: plan.avancesFournisseurs, compteLib: `Acompte ${texteSur(imp.ref)} impute`, auxNum: "", auxLib: "", ...sens(arrondi2(avance), false) });
      duFournisseur -= imp.ttc;
    }
    const devise = a.devise && a.devise !== "EUR" && a.montantDevise ? { montantDevise: arrondi2(a.montantDevise), devise: a.devise } : {};
    lignes.push({
      compte: plan.fournisseurs, compteLib: "Fournisseurs", auxNum: fCode, auxLib: fLib,
      ...sens(arrondi2(duFournisseur), false), siren: a.siren ?? null, tiers: "fournisseur", ...devise,
    });
    ecritures.push({
      journal: plan.journalAchats, journalLib: "Achats", date: fecDate(a.date), ref,
      lib: `${avoir ? "Avoir" : "Facture"} ${ref} ${fLib}`.trim(), nature: "achat", lignes,
      ordre: 1_000_000 + j,
    });
  });

  // Une ligne negative (reprise de TVA d'un acompte, fournisseur qui nous doit
  // apres un solde inferieur a l'acompte) s'ecrit dans l'autre colonne : un
  // debit de -100 est un credit de 100. Le FEC et Quadra ecrivent ainsi
  // exactement la meme chose, sans montant negatif.
  for (const e of ecritures) {
    e.lignes = e.lignes
      .map((l) => {
        const net = arrondi2(l.debit - l.credit);
        return { ...l, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
      });
    // Garde : une ecriture desequilibree ne sort jamais, meme d'un centime.
    const ecart = arrondi2(e.lignes.reduce((x, l) => x + l.debit - l.credit, 0));
    if (ecart !== 0) throw new EcritureDesequilibree(e.ref, ecart);
  }

  // L'article A47 A-1 veut les ecritures dans l'ordre chronologique de
  // validation ; la numerotation suit cet ordre, continue dans chaque journal.
  ecritures.sort((a, b) => (a.date === b.date ? a.ordre - b.ordre : a.date < b.date ? -1 : 1));
  const compteurs: Record<string, number> = {};
  return ecritures.map(({ ordre: _ordre, ...e }) => {
    compteurs[e.journal] = (compteurs[e.journal] ?? 0) + 1;
    return { ...e, num: `${e.journal}${String(compteurs[e.journal]).padStart(6, "0")}` };
  });
}

/**
 * Contenu du FEC (separateur tabulation, fin de ligne CRLF), conforme a
 * l'article A47 A-1 du LPF : voir ecrituresComptables pour le detail.
 */
export function genererFec(invoices: FactureExport[], plan: PlanComptesFec = PLAN_PAR_DEFAUT, achats: AchatExport[] = [], periode?: PeriodeExercice, versementsCarte: MouvementOuVersementCarte[] = []): string {
  const COLS = [
    "JournalCode", "JournalLib", "EcritureNum", "EcritureDate",
    "CompteNum", "CompteLib", "CompAuxNum", "CompAuxLib",
    "PieceRef", "PieceDate", "EcritureLib",
    "Debit", "Credit", "EcritureLet", "DateLet", "ValidDate",
    "Montantdevise", "Idevise",
  ];
  const rows: string[][] = [COLS];
  for (const e of ecrituresComptables(invoices, plan, achats, periode, versementsCarte)) {
    for (const l of e.lignes) {
      rows.push([
        e.journal, e.journalLib, e.num, e.date,
        l.compte, l.compteLib, l.auxNum, l.auxLib,
        e.ref, e.date, e.lib,
        amt(l.debit), amt(l.credit), l.lettrage ?? "", l.dateLet ?? "", e.date,
        l.montantDevise !== undefined ? amt(l.montantDevise) : "", l.devise ?? "",
      ]);
    }
  }
  return rows.map((r) => r.join("\t")).join("\r\n");
}

/**
 * Nom de fichier du FEC prevu par l'article A47 A-1 : SIREN, « FEC », date de
 * cloture AAAAMMJJ. Les logiciels des cabinets le reconnaissent tel quel.
 * Sans SIREN connu, un nom lisible.
 */
export function nomFichierFec(siren: string | null | undefined, annee: string, repli: string): string {
  const chiffres = (siren ?? "").replace(/\D/g, "");
  return chiffres.length >= 9 ? `${chiffres.slice(0, 9)}FEC${annee}1231.txt` : `FEC_${annee}_${repli}.txt`;
}

/** Valeur d'une colonne CSV, entre guillemets si elle contient un separateur. */
function esc(val: string | null | undefined): string {
  if (!val) return "";
  const str = String(val).replace(/"/g, '""');
  return /[;,"\n\r]/.test(str) ? `"${str}"` : str;
}

/**
 * Liste des factures encaissees de l'exercice, jointe a l'export sans la
 * banque : le cabinet y lit a quelle facture correspond chaque mouvement de
 * son releve. Le montant est signe comme sur le releve (un avoir rembourse
 * sort de la banque). Meme date que celle de l'ecriture de TVA du fichier.
 */
export function genererCsvReglements(invoices: FactureExport[], periode?: PeriodeExercice): string {
  const jour = (d: string) => `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}`;
  const entetes = ["Date de paiement", "Numéro", "Date d'émission", "Client", "SIREN client", "Montant TTC (€)", "Code de paiement", "Remarque"];
  const rangs = invoices
    .filter((inv) => inv.status === "paid")
    .map((inv) => ({ inv, date: fecDate(inv.paid_at || inv.updated_at || inv.issue_date) }))
    .filter(({ date }) => !periode || (date >= periode.debut && date <= periode.fin))
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1))
    .map(({ inv, date }) => {
      const avoir = estAvoir(inv);
      // Par carte : pas de ligne à ce montant au relevé, et le règlement est
      // déjà dans les écritures. Sans ce mot, le cabinet le saisirait deux fois.
      const parCarte = avoir ? inv.rembourse_par_carte : inv.carte;
      const remarque = [avoir ? "Avoir remboursé" : "", parCarte ? "Par carte (Stripe) : déjà dans les écritures, le relevé ne montre que le versement global" : "", inv.paid_at ? "" : "Date non saisie par le client, à vérifier"].filter(Boolean).join(" ; ");
      return [
        jour(date), esc(inv.invoice_number), jour(fecDate(inv.issue_date)), esc(inv.client_company || inv.client_name), esc(inv.client_siren),
        amt(arrondi2((avoir ? -1 : 1) * (inv.total_ttc ?? 0))), codePaiementFacture(inv) ?? "", remarque,
      ];
    });
  return "\uFEFF" + [entetes, ...rangs].map((r) => r.join(";")).join("\r\n");
}

/** Contenu du CSV des factures (point-virgule, BOM UTF-8 pour Excel). */
export function genererCsvFactures(invoices: FactureExport[]): string {
  function fmtDate(d: string | null | undefined): string {
    if (!d) return "";
    return new Date(d).toLocaleDateString("fr-FR");
  }
  function fmtAmt(n: number | null | undefined): string {
    if (n == null) return "0,00";
    return n.toFixed(2).replace(".", ",");
  }

  const headers = [
    "Numéro", "Date d'émission", "Date d'échéance", "Client", "Entreprise client",
    "SIREN client", "Statut", "Montant HT (€)", "TVA %", "Montant TVA (€)",
    "Montant TTC (€)", "Lien de paiement",
  ];

  const rows = invoices.map((inv) => {
    const tva = (inv.total_ttc ?? 0) - (inv.total_ht ?? 0);
    return [
      esc(inv.invoice_number), esc(fmtDate(inv.issue_date)), esc(fmtDate(inv.due_date)),
      esc(inv.client_name), esc(inv.client_company), esc(inv.client_siren),
      esc(statutFacture(inv.status).libelle), fmtAmt(inv.total_ht), fmtAmt(inv.tva_rate),
      fmtAmt(tva), fmtAmt(inv.total_ttc), esc(inv.payment_link_url),
    ];
  });

  // Point-virgule : il va avec la virgule decimale (une virgule eclatait
  // chaque montant en deux colonnes), et c'est ce qu'Excel attend en francais.
  const BOM = "﻿";
  const SEP = ";";
  return BOM + [headers.join(SEP), ...rows.map((r) => r.join(SEP))].join("\r\n");
}

/** Nom de fichier sur, a partir d'un nom de dossier libre. */
export function segmentFichier(nom: string): string {
  return (
    nom
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "dossier"
  );
}
