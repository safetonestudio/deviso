import { arrondi2, tvaSurBase } from "@/lib/montants";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AchatExport } from "@/lib/exports-comptables";
import { enFranchise } from "@/lib/statut-entreprise";
import { natureTva, estTauxFrancais, estImportation, PAYS_UE, TAUX_AUTOLIQUIDATION_DEFAUT } from "@/lib/achats-tva";

/**
 * Les achats d'un dossier pour une année, prêts pour le FEC et Quadra
 * (20/11/2026). Un FEC sans achats n'est pas une comptabilité : le cabinet
 * devait les ressaisir à la main.
 *
 * Deux sources, toutes deux déjà en base :
 *  - les factures REÇUES par la plateforme agréée (fournisseurs français),
 *    hors factures refusées (fr:210) ou rejetées (fr:213), qui n'existent pas
 *    comptablement ;
 *  - les achats auprès de fournisseurs ÉTRANGERS (e-reporting), quel que soit
 *    l'état de leur transmission : l'achat a eu lieu, déclaré ou non.
 *
 * Achats à l'étranger, trois cas (revue du 20/11) :
 *  - TVA facturée par le fournisseur (montant_tva > 0) : TVA étrangère, non
 *    déductible en France, elle est une charge ;
 *  - aucune TVA facturée, fournisseur de l'UE ou service hors UE :
 *    autoliquidation, la TVA française (20 %) est due et, sauf franchise,
 *    déductible. Le formulaire de saisie demande 0 dans ce cas : la TVA
 *    autoliquidée se CALCULE ici, elle n'est jamais saisie ;
 *  - biens achetés hors UE : importation, la TVA se liquide sur la valeur en
 *    douane (déclaration d'importation), pas sur la facture : aucune ligne de
 *    TVA ici, le cabinet la passe depuis le document douanier.
 *
 * Dossier en franchise en base : aucune TVA n'est déductible, elle va en charge.
 *
 * Les achats en devise sont convertis au cours de référence BCE du jour de la
 * facture (ou du dernier jour publié avant), fixé à la première lecture puis
 * conservé. Une devise que la BCE ne publie pas ne fait pas échouer l'export
 * en silence : l'achat est listé dans `nonRepris`, et l'appelant le dit.
 */

const STATUTS_EXCLUS = ["fr:210", "fr:213"];
/** Codes de document d'avoir (UNTDID 1001) admis par la norme française. */
const CODES_AVOIR = ["381", "261", "262", "396", "502", "503"];
const TAUX_FRANCAIS = [20, 10, 8.5, 5.5, 2.1, 1.05, 0.9];
/** Taux français appliqué à une autoliquidation (taux normal). */
export const TAUX_AUTOLIQUIDATION = TAUX_AUTOLIQUIDATION_DEFAUT;
const PAGE = 1000;

const nombre = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
// Exact au centime (lib/montants.ts), demi-centime vers l'extérieur.
const arrondi = (n: number) => arrondi2(n);

/** Taux déduit des totaux, ramené au taux français le plus proche s'il est à moins de 0,2 point. */
export function tauxDeduit(ht: number, tva: number): number {
  if (!(ht > 0) || !(tva > 0)) return 0;
  const brut = (tva / ht) * 100;
  const proche = TAUX_FRANCAIS.find((t) => Math.abs(t - brut) < 0.2);
  return proche ?? Math.round(brut * 100) / 100;
}

export const estAvoirRecu = (typeCode: unknown) => CODES_AVOIR.includes(String(typeCode ?? "").trim());

/** Ventilation par taux lue dans la facture structurée, si elle y figure. */
function ventilation(en: unknown): { taux: number; montant: number }[] | null {
  const vb = (en as { vat_break_down?: unknown } | null)?.vat_break_down;
  if (!Array.isArray(vb) || vb.length === 0) return null;
  const lignes = vb
    .map((g: Record<string, unknown>) => {
      const cle = (motif: RegExp) => Object.keys(g).find((k) => motif.test(k));
      const kTaux = cle(/rate/i);
      const kMontant = cle(/tax_amount|vat_amount/i);
      return kTaux && kMontant ? { taux: nombre(g[kTaux]), montant: nombre(g[kMontant]) } : null;
    })
    .filter((x): x is { taux: number; montant: number } => !!x);
  return lignes.length > 0 ? lignes : null;
}

/**
 * Base des groupes « AE » (autoliquidation) de la ventilation de TVA d'une
 * facture reçue, par exemple d'un sous-traitant du bâtiment. La norme impose
 * un taux nul à cette catégorie (BR-AE-05) : le taux français dû n'est pas sur
 * la facture.
 */
export function baseAutoliquidee(en: unknown): number {
  const vb = (en as { vat_break_down?: unknown } | null)?.vat_break_down;
  if (!Array.isArray(vb) || vb.length === 0) {
    // Sans ventilation : les lignes portent la catégorie (BT-151) et le net (BT-131).
    const lignes = (en as { lines?: unknown } | null)?.lines;
    if (!Array.isArray(lignes)) return 0;
    return arrondi(
      lignes
        .filter((l: Record<string, unknown>) => String((l.vat_information as Record<string, unknown> | undefined)?.invoiced_item_vat_category_code ?? "").trim().toUpperCase() === "AE")
        .reduce((x: number, l: Record<string, unknown>) => x + nombre(l.net_amount), 0)
    );
  }
  return arrondi(
    vb
      .filter((g: Record<string, unknown>) => String(g.vat_category_code ?? "").trim().toUpperCase() === "AE")
      .reduce((s: number, g: Record<string, unknown>) => s + nombre(g.vat_category_taxable_amount), 0)
  );
}

/**
 * TVA autoliquidée d'une facture reçue en catégorie AE : au taux choisi par le
 * titulaire sur la facture, à défaut au taux normal (présumé, et signalé).
 */
function tauxAe(f: { taux_autoliquidation?: unknown }): number {
  return estTauxFrancais(f.taux_autoliquidation) ? nombre(f.taux_autoliquidation) : TAUX_AUTOLIQUIDATION;
}
function autoliquideesDe(f: { en_invoice: unknown; taux_autoliquidation?: unknown }): { taux: number; montant: number }[] {
  const base = baseAutoliquidee(f.en_invoice);
  const taux = tauxAe(f);
  return base > 0 ? [{ taux, montant: tvaSurBase(base, taux) }] : [];
}

/**
 * Cours déjà lus, par devise et jour. Un cours BCE publié ne change plus : le
 * garder évite de redemander la BCE à chaque export (01/12/2026, voir plus bas).
 * Seuls les jours passés sont gardés, le cours du jour peut encore paraître.
 */
const COURS_CONNUS = new Map<string, { taux: number; date: string }>();

/**
 * Cours BCE (unités de `devise` pour 1 euro) au `jour`, ou au dernier jour publié avant.
 *
 * Nouvelles tentatives (01/12/2026). Le cours était demandé une seule fois, en
 * direct, à chaque export : un incident passager côté BCE (délai dépassé,
 * erreur 5xx, 429) faisait refuser l'export d'un fichier seul (422, achat
 * « impossible à convertir »). La traversée test:scenarios l'a montré en
 * production : le FEC du cabinet passait, le Quadra demandé l'instant d'après
 * non, pour la même facture. Trois essais espacés ; un 404 (devise que la BCE
 * ne publie pas) n'est pas retenté, il ne changera pas.
 */
export async function coursBce(devise: string, jour: string): Promise<{ taux: number; date: string }> {
  const cle = `${devise}|${jour}`;
  const connu = COURS_CONNUS.get(cle);
  if (connu) return connu;
  let derniere: unknown;
  for (let essai = 0; essai < 3; essai++) {
    if (essai > 0) await new Promise((ok) => setTimeout(ok, 400 * 3 ** (essai - 1)));
    try {
      const c = await coursBceUneFois(devise, jour);
      if (jour < new Date().toISOString().slice(0, 10)) COURS_CONNUS.set(cle, c);
      return c;
    } catch (e) {
      derniere = e;
      if (e instanceof Error && /ne publie pas|aucun cours/.test(e.message)) throw e;
    }
  }
  throw derniere instanceof Error ? derniere : new Error(String(derniere));
}

async function coursBceUneFois(devise: string, jour: string): Promise<{ taux: number; date: string }> {
  const fin = new Date(`${jour}T12:00:00Z`);
  const debut = new Date(fin.getTime() - 14 * 24 * 60 * 60 * 1000);
  const url =
    `https://data-api.ecb.europa.eu/service/data/EXR/D.${encodeURIComponent(devise)}.EUR.SP00.A` +
    `?startPeriod=${debut.toISOString().slice(0, 10)}&endPeriod=${jour}&format=csvdata`;
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(r.status === 404 ? `la BCE ne publie pas de cours pour ${devise}` : `BCE HTTP ${r.status}`);
  const lignes = (await r.text()).trim().split(/\r?\n/);
  const entete = lignes[0]?.split(",") ?? [];
  const iDate = entete.indexOf("TIME_PERIOD");
  const iValeur = entete.indexOf("OBS_VALUE");
  const obs = lignes
    .slice(1)
    .map((l) => l.split(","))
    .map((c) => ({ date: c[iDate], taux: Number(c[iValeur]) }))
    .filter((o) => o.date && o.date <= jour && o.taux > 0)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const dernier = obs[obs.length - 1];
  if (!dernier) throw new Error(`aucun cours ${devise} publié avant le ${jour}`);
  return dernier;
}

const jourParis = (d: Date) =>
  new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** Lit toutes les lignes, page par page : au-delà de 1 000, PostgREST tronque sans prévenir. */
export async function toutLire<T>(page: (de: number, a: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const tout: T[] = [];
  for (let de = 0; ; de += PAGE) {
    const { data, error } = await page(de, de + PAGE - 1);
    if (error) throw new Error(error.message);
    tout.push(...(data ?? []));
    if (!data || data.length < PAGE) return tout;
  }
}

/**
 * Cumuls d'acquisitions de biens dans l'UE sans TVA (avoirs déduits) : année
 * en cours jusqu'à la date de l'achat incluse (c'est l'achat qui franchit le
 * seuil qui devient taxable), et toute l'année précédente.
 */
async function cumulsBiensUe(userId: string, annee: number, jusquau: string): Promise<string> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("superpdp_achats_int")
    .select("date_facture, fournisseur_pays, categorie, tva_facturee, montant_ht, montant_ht_eur, devise, est_avoir")
    .eq("user_id", userId)
    .eq("categorie", "biens")
    .eq("tva_facturee", "aucune")
    .gte("date_facture", `${annee - 1}-01-01`)
    .lte("date_facture", jusquau);
  const par = new Map<number, number>([[annee - 1, 0], [annee, 0]]);
  let incomplet = false;
  for (const r of data ?? []) {
    if (!PAYS_UE.includes(String(r.fournisseur_pays ?? "").toUpperCase())) continue;
    const enEuros = (r.devise || "EUR").toUpperCase() === "EUR" ? nombre(r.montant_ht) : r.montant_ht_eur != null ? nombre(r.montant_ht_eur) : null;
    if (enEuros === null) { incomplet = true; continue; }
    const an = Number(String(r.date_facture).slice(0, 4));
    par.set(an, (par.get(an) ?? 0) + (r.est_avoir ? -enEuros : enEuros));
  }
  const fmt = (n: number) => `${n.toFixed(2)} €`;
  return `${fmt(par.get(annee) ?? 0)} en ${annee} jusqu'au ${jusquau.split("-").reverse().join("/")} inclus, ${fmt(par.get(annee - 1) ?? 0)} sur toute l'année ${annee - 1}${incomplet ? " (hors achats en devise non encore convertis)" : ""}`;
}

export type AchatsDuDossier = {
  achats: AchatExport[];
  /** Achats qu'on n'a pas pu convertir en euros, décrits pour l'utilisateur. */
  nonRepris: string[];
  /** Points que le cabinet doit vérifier (solde dont l'acompte n'est pas retrouvé, achat à l'étranger en échec de transmission). */
  aVerifier: string[];
};

export type Recue = {
  id: number;
  number: string | null;
  issue_date: string;
  seller_name: string | null;
  total_without_vat: unknown;
  total_vat: unknown;
  total_with_vat: unknown;
  last_status_code: string | null;
  en_invoice: unknown;
  /** Taux français choisi pour une facture en autoliquidation (AE) ; null = 20 % présumé. */
  taux_autoliquidation?: unknown;
  /** Devise de la facture (BT-5) ; absente = euro. */
  currency_code?: string | null;
  /** Après conversion : devise d'origine et TTC dans cette devise (FEC : Montantdevise, Idevise). */
  devise?: string | null;
  montantDevise?: number | null;
};

/**
 * Une facture reçue en devise, ramenée en euros (21/11/2026). Le HT au cours BCE
 * du jour de la facture ; la TVA en euros portée par la facture (BT-111,
 * obligatoire quand la TVA est due en euros) si elle y figure, sinon convertie.
 * La ventilation, le déjà-versé et les lignes sont convertis aussi, la TVA par
 * taux étant ajustée pour que sa somme soit exactement BT-111.
 */
export function convertirRecue(f: Recue, taux: number): Recue {
  const en = (f.en_invoice ?? {}) as Record<string, unknown>;
  const conv = (v: unknown) => arrondi(nombre(v) / taux);
  const totaux = { ...((en.totals as Record<string, unknown>) ?? {}) };
  const tvaEuros = (totaux.total_vat_amount_accounting_currency as { value?: unknown } | undefined)?.value;
  const bt111 = String(en.vat_accounting_currency_code ?? "").toUpperCase() === "EUR" && tvaEuros !== undefined ? arrondi(nombre(tvaEuros)) : null;
  const vb = Array.isArray(en.vat_break_down)
    ? (en.vat_break_down as Record<string, unknown>[]).map((g) => {
        const c: Record<string, unknown> = { ...g };
        for (const k of Object.keys(c)) if (/amount/i.test(k)) c[k] = conv(c[k]).toFixed(2);
        return c;
      })
    : en.vat_break_down;
  // TVA totale en euros : BT-111 quand la facture le donne, sinon la TVA
  // totale convertie. La ventilation par taux est TOUJOURS ramenée à ce total
  // (écart porté par le plus gros taux). Sans BT-111, l'ajustement manquait :
  // chaque taux converti et arrondi à part, leur somme s'écartait d'un centime
  // de la TVA totale (429 cas sur 3 000 dans scripts/test-proprietes-comptables.ts),
  // et le fournisseur était crédité d'un centime de plus ou de moins que le TTC.
  const tvaTotaleEuros = bt111 ?? conv(f.total_vat);
  if (Array.isArray(vb) && vb.length > 0) {
    const cle = (g: Record<string, unknown>) => Object.keys(g).find((k) => /tax_amount|vat_amount/i.test(k));
    const somme = vb.reduce((x, g) => x + nombre(g[cle(g) ?? ""]), 0);
    const plusGros = vb.reduce((m, g) => (nombre(g[cle(g) ?? ""]) > nombre(m[cle(m) ?? ""]) ? g : m), vb[0]);
    const k = cle(plusGros);
    if (k) plusGros[k] = arrondi(nombre(plusGros[k]) + tvaTotaleEuros - somme).toFixed(2);
  }
  if (totaux.paid_amount !== undefined) totaux.paid_amount = conv(totaux.paid_amount).toFixed(2);
  const lignes = Array.isArray(en.lines)
    ? (en.lines as Record<string, unknown>[]).map((l) => ({ ...l, net_amount: conv(l.net_amount).toFixed(2) }))
    : en.lines;
  const ht = conv(f.total_without_vat);
  const tva = tvaTotaleEuros;
  return {
    ...f,
    total_without_vat: ht,
    total_vat: tva,
    total_with_vat: arrondi(ht + tva),
    en_invoice: { ...en, totals: totaux, vat_break_down: vb, lines: lignes },
    devise: String(f.currency_code ?? en.currency_code ?? "EUR").toUpperCase(),
    montantDevise: nombre(f.total_with_vat),
  };
}

const deviseDe = (f: Recue) => String(f.currency_code || (f.en_invoice as Record<string, unknown> | null)?.currency_code || "EUR").toUpperCase();

const ACOMPTE = "386";
const typeDe = (en: Record<string, unknown> | null) => String(en?.type_code ?? "").trim();
const sirenDe = (en: Record<string, unknown> | null) =>
  ((en?.seller as Record<string, unknown> | undefined)?.legal_registration_identifier as { value?: string } | undefined)?.value ?? null;
const tvasDe = (f: Recue): { taux: number; montant: number }[] => {
  const ht = nombre(f.total_without_vat);
  const tva = nombre(f.total_vat);
  return ventilation(f.en_invoice) ?? (tva > 0 ? [{ taux: tauxDeduit(ht, tva), montant: tva }] : []);
};
const memeFournisseur = (a: Recue, b: Recue) => {
  const sa = sirenDe(a.en_invoice as Record<string, unknown> | null);
  const sb = sirenDe(b.en_invoice as Record<string, unknown> | null);
  if (sa && sb) return sa.replace(/\D/g, "").slice(0, 9) === sb.replace(/\D/g, "").slice(0, 9);
  return (a.seller_name ?? "").trim().toLowerCase() === (b.seller_name ?? "").trim().toLowerCase();
};

/**
 * Les acomptes qu'un SOLDE reprend (20/11/2026).
 *
 * Le solde annonce le montant déjà versé (BT-113, `totals.paid_amount`) et, en
 * principe, la facture d'acompte qu'il suit (BT-25, `preceding_invoice_references`).
 * On cherche, chez le même fournisseur et parmi ses factures d'acompte (386)
 * antérieures, d'abord celles que le solde nomme, sinon UNE seule facture
 * d'acompte du montant versé. On n'impute que si les montants concordent : au
 * moindre doute on ne devine pas, l'écriture reste la facture telle quelle et
 * le point est signalé au cabinet.
 */
export function acomptesDuSolde(solde: Recue, acomptes: Recue[], dejaImputes: Set<number>): Recue[] | null {
  const en = solde.en_invoice as Record<string, unknown> | null;
  const verse = nombre((en?.totals as Record<string, unknown> | undefined)?.paid_amount);
  if (!(verse > 0)) return null;
  const candidats = acomptes.filter(
    (a) => !dejaImputes.has(a.id) && a.id !== solde.id && a.issue_date <= solde.issue_date && memeFournisseur(a, solde)
  );
  const refs = ((en?.preceding_invoice_references as { reference?: string }[] | undefined) ?? [])
    .map((r) => (r.reference ?? "").trim())
    .filter(Boolean);
  const somme = (l: Recue[]) => l.reduce((s, a) => s + nombre(a.total_with_vat), 0);
  if (refs.length > 0) {
    const nommes = candidats.filter((a) => a.number && refs.includes(a.number.trim()));
    if (nommes.length > 0 && Math.abs(somme(nommes) - verse) < 0.015) return nommes;
  }
  const memeMontant = candidats.filter((a) => Math.abs(nombre(a.total_with_vat) - verse) < 0.015);
  return memeMontant.length === 1 ? memeMontant : null;
}

export async function chargerAchats(
  userId: string,
  annee: string,
  /** convertir: false : aucun appel à la BCE (alertes du tableau de bord) ; un achat en devise non encore converti est alors ignoré. */
  options: { convertir?: boolean } = {},
): Promise<AchatsDuDossier> {
  const admin = createAdminClient();
  const achats: AchatExport[] = [];
  const nonRepris: string[] = [];
  const aVerifier: string[] = [];

  const { data: profil } = await admin.from("profiles").select("tva_regime").eq("id", userId).maybeSingle();
  // Même règle que le tableau de bord : régime absent = franchise.
  const franchise = enFranchise(profil?.tva_regime);

  // ── Factures reçues (fournisseurs français) ─────────────────────────────
  const recues = await toutLire<Recue>((de, a) =>
    admin
      .from("superpdp_invoices")
      .select("id, number, issue_date, seller_name, total_without_vat, total_vat, total_with_vat, last_status_code, en_invoice, taux_autoliquidation, currency_code")
      .eq("user_id", userId)
      .eq("direction", "in")
      .gte("issue_date", `${annee}-01-01`)
      .lte("issue_date", `${annee}-12-31`)
      .order("issue_date", { ascending: true })
      .order("id", { ascending: true })
      .range(de, a)
  );
  // Toutes les factures d'acompte reçues du dossier, toutes années : un acompte
  // de décembre se solde en janvier.
  const acomptes = (
    await toutLire<Recue>((de, a) =>
      admin
        .from("superpdp_invoices")
        .select("id, number, issue_date, seller_name, total_without_vat, total_vat, total_with_vat, last_status_code, en_invoice, taux_autoliquidation, currency_code")
        .eq("user_id", userId)
        .eq("direction", "in")
        .eq("en_invoice->>type_code", ACOMPTE)
        .order("issue_date", { ascending: true })
        .order("id", { ascending: true })
        .range(de, a)
    )
  ).filter((f) => !STATUTS_EXCLUS.includes(f.last_status_code ?? ""));
  const dejaImputes = new Set<number>();
  const cache = new Map<string, { taux: number; date: string }>();
  const cours = async (devise: string, jour: string) => {
    const cle = `${devise}|${jour}`;
    let c = cache.get(cle);
    if (!c) {
      c = await coursBce(devise, jour);
      cache.set(cle, c);
    }
    return c;
  };
  // Factures en devise ramenées en euros. Sans cours BCE : non reprises, et
  // dites (nonRepris) ; en lecture sans conversion (tableau de bord), ignorées.
  const enEuros = async (f: Recue, signaler: boolean): Promise<Recue | null> => {
    const devise = deviseDe(f);
    if (devise === "EUR") return f;
    if (options.convertir === false) return null;
    try {
      return convertirRecue(f, (await cours(devise, f.issue_date)).taux);
    } catch (e) {
      if (signaler) nonRepris.push(`${f.number ?? "Facture reçue"} (${f.seller_name ?? "fournisseur"}, ${nombre(f.total_with_vat)} ${devise}) : ${(e as Error).message}`);
      return null;
    }
  };
  for (let k = 0; k < acomptes.length; k++) {
    const c = await enEuros(acomptes[k], false);
    if (c) acomptes[k] = c;
    else acomptes.splice(k--, 1);
  }

  for (const brute of recues) {
    const f = await enEuros(brute, !STATUTS_EXCLUS.includes(brute.last_status_code ?? ""));
    if (!f) continue;
    if (STATUTS_EXCLUS.includes(f.last_status_code ?? "")) continue;
    const en = f.en_invoice as Record<string, unknown> | null;
    const estAcompte = typeDe(en) === ACOMPTE;
    let imputations: AchatExport["imputations"];
    if (!estAcompte && !estAvoirRecu(en?.type_code)) {
      const trouves = acomptesDuSolde(f, acomptes, dejaImputes);
      const verse = nombre((en?.totals as Record<string, unknown> | undefined)?.paid_amount);
      if (trouves) {
        trouves.forEach((a) => dejaImputes.add(a.id));
        imputations = trouves.map((a) => ({
          ref: a.number ?? "",
          ht: nombre(a.total_without_vat),
          ttc: nombre(a.total_with_vat),
          tvas: tvasDe(a),
          // TVA autoliquidée déjà passée sur l'acompte : à ne pas repasser au solde.
          autoliquidees: autoliquideesDe(a),
        }));
        // Un taux de TVA de l'acompte absent du solde : la TVA déduite sur
        // l'acompte est reprise (lib/exports-comptables.ts). Le cabinet le voit.
        // Acompte autoliquidé (AE) dont le solde n'a pas de part AE, ou pas au
        // même taux : le total de TVA due reste celui du solde, mais le cabinet
        // doit vérifier les taux.
        const aeSolde = autoliquideesDe(f);
        for (const a of trouves) {
          const aeAcompte = autoliquideesDe(a);
          if (aeAcompte.length === 0) continue;
          if (aeSolde.length === 0) {
            aVerifier.push(`${f.number ?? "Facture"} (${f.seller_name ?? "fournisseur"}) : l'acompte ${a.number ?? ""} était en autoliquidation (catégorie AE), le solde ne l'est pas ; TVA autoliquidée de l'acompte à confirmer`);
          } else if (aeAcompte[0].taux !== aeSolde[0].taux) {
            aVerifier.push(`${f.number ?? "Facture"} (${f.seller_name ?? "fournisseur"}) : autoliquidation à ${aeSolde[0].taux} % sur le solde, ${aeAcompte[0].taux} % sur l'acompte ${a.number ?? ""} ; choisir le même taux sur les deux factures reçues`);
          }
        }
        const tauxSolde = new Set(tvasDe(f).map((t) => t.taux));
        for (const a of trouves) {
          for (const t of tvasDe(a).filter((t) => !tauxSolde.has(t.taux))) {
            aVerifier.push(`${f.number ?? "Facture"} (${f.seller_name ?? "fournisseur"}) : TVA de l'acompte ${a.number ?? ""} à ${t.taux} % absente du solde, ${t.montant.toFixed(2)} € de TVA déduite reprise`);
          }
        }
      } else if (verse > 0 && acomptes.some((a) => a.id !== f.id && memeFournisseur(a, f))) {
        // Un déjà-versé sans acompte retrouvé chez un fournisseur qui en a
        // émis : on ne devine pas, on le signale.
        aVerifier.push(
          `${f.number ?? "Facture"} (${f.seller_name ?? "fournisseur"}) : ${verse.toFixed(2)} € déjà versés, acompte correspondant non retrouvé, TVA de l'acompte peut-être déduite deux fois`
        );
      }
    }
    // Sous-traitance autoliquidée (AE) : la TVA française est due par le
    // dossier, au taux normal faute de mieux, et le cabinet le confirme.
    const baseAe = baseAutoliquidee(en);
    const autoliquidees = baseAe > 0 ? autoliquideesDe(f) : undefined;
    // Taux non choisi sur la facture : 20 % présumé, à confirmer. Choisi : rien à signaler.
    if (autoliquidees && !estTauxFrancais(f.taux_autoliquidation)) {
      aVerifier.push(`${f.number ?? "Facture"} (${f.seller_name ?? "fournisseur"}) : autoliquidation (catégorie AE, sous-traitance ou autre) calculée à ${TAUX_AUTOLIQUIDATION} % sur ${baseAe.toFixed(2)} €, taux à confirmer sur la facture reçue`);
    }
    achats.push({
      ref: f.number ?? "",
      date: f.issue_date,
      fournisseur: f.seller_name ?? "Fournisseur",
      siren: sirenDe(en),
      categorie: null,
      ht: nombre(f.total_without_vat),
      tvas: tvasDe(f),
      avoir: estAvoirRecu(en?.type_code),
      acompte: estAcompte,
      imputations,
      autoliquidees,
      origineAutoliq: "france",
      nonDeductible: franchise,
      devise: f.devise && f.devise !== "EUR" ? f.devise : null,
      montantDevise: f.devise && f.devise !== "EUR" ? f.montantDevise ?? null : null,
    });
  }

  // ── Achats auprès de fournisseurs étrangers ────────────────────────────
  const etrangers = await toutLire((de, a) =>
    admin
      .from("superpdp_achats_int")
      .select("id, fournisseur_nom, fournisseur_pays, fournisseur_tva, numero, date_facture, categorie, devise, montant_ht, taux_tva, montant_tva, taux_change, montant_ht_eur, montant_tva_eur, transmission_status, tva_facturee, taux_autoliquidation, est_avoir")
      .eq("user_id", userId)
      .gte("date_facture", `${annee}-01-01`)
      .lte("date_facture", `${annee}-12-31`)
      .order("date_facture", { ascending: true })
      .order("id", { ascending: true })
      .range(de, a)
  );
  const aujourdhui = jourParis(new Date());
  for (const a of etrangers) {
    const devise = (a.devise || "EUR").toUpperCase();
    const ref = a.numero?.trim() || `ACHAT-${String(a.id).slice(0, 8)}`;
    // L'achat a eu lieu, il reste en comptabilité ; mais sa déclaration n'est
    // pas partie : le cabinet doit le savoir (20/11/2026).
    if (a.transmission_status === "echec" || a.transmission_status === "action_requise") {
      aVerifier.push(`${ref} (${a.fournisseur_nom}) : achat à l'étranger non déclaré, transmission en échec ; compté en comptabilité, déclaration à régulariser`);
    }
    // TVA française facturée par un fournisseur étranger : déductible si elle
    // était due. Un fournisseur non établi en France ne doit pas la facturer à
    // un assujetti (CGI art. 283-1) ; s'il y est établi, sa facture arrive
    // peut-être aussi par la plateforme. Le cabinet tranche.
    if (natureTva(a) === "francaise") {
      aVerifier.push(`${ref} (${a.fournisseur_nom}) : TVA française facturée par un fournisseur étranger, déduite ; à confirmer (CGI art. 283-1) et à rapprocher des factures reçues`);
    }
    // Nature et alertes avant la conversion : elles ne dépendent pas du cours,
    // et le tableau de bord (sans conversion) doit les voir aussi.
    const pays = String(a.fournisseur_pays ?? "").toUpperCase();
    const biens = a.categorie === "biens";
    const importation = estImportation(a.categorie, pays);
    // Ce que porte la facture, choisi à la saisie (lib/achats-tva.ts) ; pour
    // un achat saisi avant ce choix, déduit du montant comme alors.
    const nature = natureTva(a);
    const tvaEtrangere = nature === "etrangere";
    const tvaFrancaise = nature === "francaise";
    const autoliquidation = nature === "aucune" && !importation;
    const tauxAutoliq = estTauxFrancais(a.taux_autoliquidation) ? nombre(a.taux_autoliquidation) : TAUX_AUTOLIQUIDATION;
    const ue = PAYS_UE.includes(pays);
    // Dossier en franchise qui acquiert des biens dans l'UE sans TVA : la TVA
    // n'est due qu'au-delà de 10 000 € d'acquisitions sur l'année en cours ou
    // la précédente, ou sur option (CGI art. 256 bis, I-2°). On donne au
    // cabinet les cumuls qui le décident.
    if (franchise && autoliquidation && biens && ue) {
      const cumuls = await cumulsBiensUe(userId, Number(annee), a.date_facture);
      aVerifier.push(`${ref} (${a.fournisseur_nom}) : dossier en franchise, acquisition de biens dans l'UE autoliquidée ; TVA due seulement au-delà de 10 000 € d'acquisitions (CGI art. 256 bis) ou sur option : ${cumuls}`);
    }
    let ht = nombre(a.montant_ht);
    let tvaFacturee = nombre(a.montant_tva);
    if (devise !== "EUR") {
      if (a.montant_ht_eur !== null && a.montant_ht_eur !== undefined) {
        ht = nombre(a.montant_ht_eur);
        tvaFacturee = nombre(a.montant_tva_eur);
      } else {
        // Lecture pour les alertes du cabinet : pas d'appel à la BCE, l'achat
        // sera converti au prochain export.
        if (options.convertir === false) continue;
        const cle = `${devise}|${a.date_facture}`;
        let cours = cache.get(cle);
        if (!cours) {
          try {
            cours = await coursBce(devise, a.date_facture);
            cache.set(cle, cours);
          } catch (e) {
            nonRepris.push(`${ref} (${a.fournisseur_nom}, ${a.montant_ht} ${devise}) : ${(e as Error).message}`);
            continue;
          }
        }
        ht = arrondi(ht / cours.taux);
        tvaFacturee = arrondi(tvaFacturee / cours.taux);
        // Fixé une fois, et seulement pour une facture d'un jour passé : le
        // cours du jour n'est publié que l'après-midi.
        if (a.date_facture < aujourdhui) {
          await admin
            .from("superpdp_achats_int")
            .update({ taux_change: cours.taux, date_taux_change: cours.date, montant_ht_eur: ht, montant_tva_eur: tvaFacturee })
            .eq("id", a.id)
            .is("montant_ht_eur", null);
        }
      }
    }
    achats.push({
      ref,
      date: a.date_facture,
      fournisseur: a.fournisseur_nom,
      tvaIntra: a.fournisseur_tva,
      categorie: biens ? "biens" : "services",
      ht,
      // TVA française : déductible (445660), comme chez un fournisseur
      // français ; étrangère : en charge ; aucune : autoliquidée au taux
      // français saisi.
      tvas: autoliquidation
        ? [{ taux: tauxAutoliq, montant: tvaSurBase(ht, tauxAutoliq) }]
        : tvaEtrangere || tvaFrancaise
          ? [{ taux: nombre(a.taux_tva), montant: tvaFacturee }]
          : [],
      autoliquidation,
      origineAutoliq: ue ? "ue" : "hors_ue",
      avoir: a.est_avoir === true,
      tvaEtrangere,
      nonDeductible: franchise,
      devise: devise !== "EUR" ? devise : null,
      montantDevise: devise !== "EUR" ? nombre(a.montant_ht) + nombre(a.montant_tva) : null,
    });
  }

  return { achats, nonRepris, aVerifier };
}
