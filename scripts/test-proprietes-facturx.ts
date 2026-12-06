/**
 * Tests de propriétés : des milliers de factures tirées au hasard, et sur
 * chacune les règles de calcul de la norme EN 16931 que le validateur officiel
 * applique au Factur-X.
 *
 * Pourquoi (revue du 01/12/2026). Les tests de montants existants vérifient
 * des cas choisis à la main. Les écarts trouvés ensuite (taux de ligne mal
 * reporté, catégorie fausse) vivaient dans des combinaisons que personne
 * n'avait pensé à écrire : une facture à un seul taux dont la ligne porte son
 * propre taux, une ligne à 0 % au milieu de lignes à 20 %. Ici, on ne choisit
 * pas les cas : on les tire, et on vérifie des RÈGLES qui doivent tenir pour
 * tous. Le tirage est déterministe (graine fixe) : un échec se rejoue.
 *
 * Les factures sont construites comme le serveur les construit (mêmes lignes,
 * même ventilation), puis passées au vrai générateur `generateFacturXml`.
 *
 * Règles vérifiées sur le XML produit :
 *   BR-CO-10  Σ montants nets des lignes = LineTotalAmount
 *   BR-CO-13  TaxBasisTotalAmount = LineTotalAmount (pas de remise globale)
 *   BR-CO-14  TaxTotalAmount = Σ CalculatedAmount des ventilations
 *   BR-CO-15  GrandTotalAmount = TaxBasisTotalAmount + TaxTotalAmount
 *   BR-CO-17  CalculatedAmount = BasisAmount × taux, arrondi au centime
 *   BR-S-08   pour chaque taux : BasisAmount = Σ lignes à ce taux et catégorie
 *   BR-S-05   catégorie S ⇒ taux > 0 ; BR-E-05 catégorie E ⇒ taux 0
 *   BR-E-10   catégorie E ⇒ motif d'exonération présent
 *   forme     aucun montant NaN, Infinity, ou en notation exponentielle
 *
 * Usage : npx tsx scripts/test-proprietes-facturx.ts [nombre]   (défaut 4000)
 */
import { generateFacturXml } from "@/lib/invoice-xml";
import { contenuFacture } from "@/lib/facture-contenu";
import { ventilationTva } from "@/lib/tva";
import { referenceValide, DEBUT_CODE_PAIEMENT } from "@/lib/reference-paiement";
import { produitArrondi, tvaSurBase } from "@/lib/montants";
import type { Invoice } from "@/types";

const N = Number(process.argv[2]) || 6000;

// Générateur pseudo-aléatoire déterministe (mulberry32).
let graine = 20261201;
const alea = () => {
  graine |= 0; graine = (graine + 0x6d2b79f5) | 0;
  let t = Math.imul(graine ^ (graine >>> 15), 1 | graine);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const choix = <T,>(xs: T[]): T => xs[Math.floor(alea() * xs.length)];

const TAUX = [20, 10, 5.5, 2.1, 8.5, 0];
const QTE = [1, 2, 3, 0.5, 1.5, 0.25, 7, 12, 0.75, 2.5, 10, 1.25];

type Scenario = { nom: string; faire: () => Partial<Invoice> };
const ligne = (taux: number | undefined) => {
  const q = choix(QTE);
  const pu = Math.round(alea() * 150000) / 100; // 0,00 € à 1 500,00 €
  return { id: String(alea()), description: "Prestation", quantity: q, unit: "u", unit_price: pu, total: produitArrondi(q, pu), ...(taux === undefined ? {} : { tva_rate: taux }), nature: "services" as const };
};
const SCENARIOS: Scenario[] = [
  { nom: "un taux, lignes sans taux propre", faire: () => { const t = choix(TAUX.filter((x) => x > 0)); return { tva_rate: t, items: Array.from({ length: 1 + Math.floor(alea() * 5) }, () => ligne(undefined)) }; } },
  { nom: "un taux, lignes au même taux", faire: () => { const t = choix(TAUX.filter((x) => x > 0)); return { tva_rate: t, items: Array.from({ length: 1 + Math.floor(alea() * 5) }, () => ligne(t)) }; } },
  { nom: "un taux de ligne différent du taux de facture", faire: () => { const t = choix([20, 10]); const l = choix([5.5, 2.1, 8.5]); return { tva_rate: t, items: Array.from({ length: 1 + Math.floor(alea() * 3) }, () => ligne(l)) }; } },
  { nom: "plusieurs taux positifs", faire: () => ({ tva_rate: 20, items: Array.from({ length: 2 + Math.floor(alea() * 5) }, () => ligne(choix([20, 10, 5.5, 2.1]))) }) },
  { nom: "plusieurs taux dont 0 %", faire: () => ({ tva_rate: 20, items: [ligne(20), ligne(0), ...Array.from({ length: Math.floor(alea() * 3) }, () => ligne(choix([20, 0, 10])))] }) },
  { nom: "client intracommunautaire, une ligne à 0 %", faire: () => ({ tva_rate: 20, client_country: "DE", client_vat_number: "DE123456789", items: [ligne(20), ligne(0)] }) },
  { nom: "client hors UE, une ligne à 0 %", faire: () => ({ tva_rate: 20, client_country: "US", client_company: "Acme Inc", items: [ligne(20), ligne(0), ligne(10)] }) },
  { nom: "franchise en base (vendeur non assujetti)", faire: () => ({ tva_rate: 0, seller_tva_number: null, items: Array.from({ length: 1 + Math.floor(alea() * 4) }, () => ligne(undefined)) }) },
];

function facture(p: Partial<Invoice>): Invoice {
  const items = p.items ?? [];
  const v = ventilationTva(items, p.tva_rate ?? 0);
  return {
    id: "x", user_id: "u", proposal_id: null, invoice_number: "F-2026-001",
    client_name: "Client", client_email: null, client_company: "Client SAS", client_siren: "552100554",
    client_directory_address: null, client_address: "1 rue A, 75001 Paris", client_street: "1 rue A", client_postcode: "75001", client_city: "Paris", client_country: "FR",
    delivery_address: null, seller_name: "Vendeur", seller_company: "Vendeur SARL", seller_siren: "732829320",
    seller_address: "2 rue B, 69001 Lyon", seller_street: "2 rue B", seller_postcode: "69001", seller_city: "Lyon", seller_country: "FR",
    seller_tva_number: "FR44732829320",
    total_ht: v.total_ht, total_ttc: v.total_ttc, type_code: "380", operation_category: "services", payment_on_debit: false,
    issue_date: "2026-12-01", due_date: "2026-12-31", payment_terms: null, notes: null, language: "fr", payment_mode: null,
    status: "sent", payment_link_url: null, stripe_payment_link_id: null, facturx_pdf_path: null, last_reminder_sent_at: null,
    reminder_count: 0, invoice_type: "standard", linked_invoice_id: null, deposit_percentage: null, created_at: "", updated_at: "",
    ...p, items,
  } as unknown as Invoice;
}

// ── Lecture du XML (expressions ciblées, le format est le nôtre) ────────────
const nombre = (s: string) => Number(s);
const tous = (xml: string, re: RegExp) => [...xml.matchAll(re)];
function lire(xml: string) {
  const lignes = tous(xml, /<ram:IncludedSupplyChainTradeLineItem>([\s\S]*?)<\/ram:IncludedSupplyChainTradeLineItem>/g).map((m) => {
    const b = m[1];
    return {
      net: nombre(b.match(/<ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>([^<]+)</)?.[1] ?? "NaN"),
      cat: b.match(/<ram:ApplicableTradeTax>[\s\S]*?<ram:CategoryCode>([^<]+)</)?.[1] ?? "?",
      taux: nombre(b.match(/<ram:ApplicableTradeTax>[\s\S]*?<ram:RateApplicablePercent>([^<]+)</)?.[1] ?? "NaN"),
    };
  });
  const entete = xml.match(/<ram:ApplicableHeaderTradeSettlement>([\s\S]*)<\/ram:ApplicableHeaderTradeSettlement>/)?.[1] ?? "";
  const ventil = tous(entete, /<ram:ApplicableTradeTax>([\s\S]*?)<\/ram:ApplicableTradeTax>/g).map((m) => ({
    calc: nombre(m[1].match(/<ram:CalculatedAmount>([^<]+)</)?.[1] ?? "NaN"),
    base: nombre(m[1].match(/<ram:BasisAmount>([^<]+)</)?.[1] ?? "NaN"),
    cat: m[1].match(/<ram:CategoryCode>([^<]+)</)?.[1] ?? "?",
    taux: nombre(m[1].match(/<ram:RateApplicablePercent>([^<]+)</)?.[1] ?? "NaN"),
    motif: /<ram:ExemptionReason>/.test(m[1]),
  }));
  const s = (tag: string) => nombre(entete.match(new RegExp(`<ram:${tag}[^>]*>([^<]+)<`))?.[1] ?? "NaN");
  return { lignes, ventil, lineTotal: s("LineTotalAmount"), basis: s("TaxBasisTotalAmount"), tax: s("TaxTotalAmount"), grand: s("GrandTotalAmount") };
}

// ── Les règles ───────────────────────────────────────────────────────────────
const egal = (a: number, b: number) => Math.abs(a - b) < 0.005;
const somme = (xs: number[]) => Math.round(xs.reduce((s, x) => s + Math.round(x * 100), 0)) / 100;
const REGLES: [string, (x: ReturnType<typeof lire>, xml: string, inv: Invoice) => boolean][] = [
  ["forme : aucun montant NaN/Infinity/exponentiel", (_x, xml) => !/>(NaN|Infinity|-?\d+(\.\d+)?e[+-]?\d+)</i.test(xml)],
  ["BR-CO-10 Σ lignes = LineTotalAmount", (x) => egal(somme(x.lignes.map((l) => l.net)), x.lineTotal)],
  ["BR-CO-13 TaxBasisTotal = LineTotal", (x) => egal(x.basis, x.lineTotal)],
  ["BR-CO-14 TaxTotal = Σ ventilations", (x) => egal(x.tax, somme(x.ventil.map((v) => v.calc)))],
  ["BR-CO-15 Grand = Basis + Tax", (x) => egal(x.grand, somme([x.basis, x.tax]))],
  ["BR-CO-17 TVA = base × taux", (x) => x.ventil.every((v) => egal(v.calc, tvaSurBase(v.base, v.taux)))],
  ["BR-S-08 base d'un taux = Σ lignes à ce taux", (x) => x.ventil.every((v) => egal(v.base, somme(x.lignes.filter((l) => l.cat === v.cat && l.taux === v.taux).map((l) => l.net))))],
  ["BR-S-05 catégorie S ⇒ taux > 0", (x) => [...x.ventil, ...x.lignes].every((v) => v.cat !== "S" || v.taux > 0)],
  ["BR-E-05 catégorie E ⇒ taux 0", (x) => [...x.ventil, ...x.lignes].every((v) => v.cat !== "E" || v.taux === 0)],
  ["BR-E-10 catégorie E ⇒ motif d'exonération", (x) => x.ventil.every((v) => v.cat !== "E" || v.motif)],
  // Le PDF et le XML disent le même taux : chaque taux imprimé sur le PDF est
  // un taux déclaré dans le XML (le PDF imprimait le taux de la facture, D3).
  ["PDF = XML : les taux imprimés sont ceux déclarés", (x, _xml, inv) => contenuFacture(inv).tva.every((t) => {
    const m = t.libelle.match(/([\d.,]+)\s*%/);
    return !m || x.ventil.some((v) => v.taux === Number(m[1].replace(",", ".")));
  })],
  ["ventilation : chaque couple catégorie/taux des lignes a sa ventilation", (x) => x.lignes.every((l) => x.ventil.some((v) => v.cat === l.cat && v.taux === l.taux))],
];

// ── Tirage ───────────────────────────────────────────────────────────────────
const echecs = new Map<string, { n: number; exemple: string }>();
let total = 0;
for (let i = 0; i < N; i++) {
  const sc = choix(SCENARIOS);
  const inv = facture(sc.faire());
  let xml: string;
  try { xml = generateFacturXml(inv); }
  catch (e) { const k = `${sc.nom} | génération`; echecs.set(k, { n: (echecs.get(k)?.n ?? 0) + 1, exemple: String(e) }); continue; }
  const x = lire(xml);
  for (const [nom, regle] of REGLES) {
    total++;
    if (!regle(x, xml, inv)) {
      const k = `${sc.nom} | ${nom}`;
      const e = echecs.get(k);
      echecs.set(k, { n: (e?.n ?? 0) + 1, exemple: e?.exemple ?? JSON.stringify({ tva_rate: inv.tva_rate, lignes: inv.items.map((l) => [l.quantity, l.unit_price, l.tva_rate ?? "-"]), xml: { lignes: x.lignes, ventil: x.ventil, tax: x.tax, grand: x.grand } }).slice(0, 500) });
    }
  }
}

// Contre-épreuve : une règle qui ne voit jamais rien est indiscernable d'une
// règle cassée. Un XML falsifié (TVA décalée d'un centime) doit être pris.
{
  const inv = facture({ tva_rate: 20, items: [ligne(20), ligne(20)] });
  const faux = generateFacturXml(inv).replace(/(<ram:TaxTotalAmount[^>]*>)([^<]+)</, (_m, a, v) => `${a}${(Number(v) + 0.01).toFixed(2)}<`);
  const pris = !REGLES.find(([n]) => n.startsWith("BR-CO-15"))![1](lire(faux), faux, inv);
  console.log(`${pris ? "  ok  " : "ÉCHEC "} contre-épreuve : un total de TVA falsifié d'un centime est détecté`);
  if (!pris) echecs.set("contre-épreuve", { n: 1, exemple: "la règle BR-CO-15 ne voit pas la falsification" });
}

// Code de paiement (BT-83) : PaymentReference présent si et seulement si le
// virement est proposé, la facture est émise à partir du début et n'est pas un
// avoir ; sa valeur est une référence ISO 11649 valide, placée en premier enfant
// du bloc de règlement (ordre du schéma CII : avant InvoiceCurrencyCode).
{
  const banque = { method: "bank", bankIban: "FR7630006000011234567890189" };
  const cas: { nom: string; p: Partial<Invoice>; info?: typeof banque | { method: string }; attendu: boolean }[] = [
    { nom: "virement, émise au début", p: { issue_date: DEBUT_CODE_PAIEMENT }, info: banque, attendu: true },
    { nom: "virement, émise après le début", p: { issue_date: "2027-03-15", invoice_number: "AC-2027-012" }, info: banque, attendu: true },
    { nom: "virement, émise avant le début", p: { issue_date: "2026-12-07" }, info: banque, attendu: false },
    { nom: "sans virement (lien seul)", p: { issue_date: DEBUT_CODE_PAIEMENT }, info: { method: "link" }, attendu: false },
    { nom: "sans moyen de paiement", p: { issue_date: DEBUT_CODE_PAIEMENT }, attendu: false },
    { nom: "avoir", p: { issue_date: DEBUT_CODE_PAIEMENT, type_code: "381", invoice_type: "avoir" }, info: banque, attendu: false },
  ];
  for (const c of cas) {
    const inv = facture({ tva_rate: 20, items: [ligne(20)], ...c.p });
    const xml = generateFacturXml(inv, null, c.info);
    const ref = xml.match(/<ram:PaymentReference>([^<]*)<\/ram:PaymentReference>/)?.[1];
    total++;
    let ok = c.attendu ? !!ref && referenceValide(ref) && /^RF\d{2}[A-Z0-9]+$/.test(ref) : ref === undefined;
    if (c.attendu && ok) ok = /<ram:ApplicableHeaderTradeSettlement>\s*<ram:PaymentReference>[^<]+<\/ram:PaymentReference>\s*<ram:InvoiceCurrencyCode>/.test(xml);
    if (!ok) echecs.set(`code de paiement | ${c.nom}`, { n: 1, exemple: String(ref) });
  }
}

// Écarts connus (docs/qualite/revue-code-2026-12.md) : rappelés, non bloquants.
// Un écart connu qui disparaît bloque, pour qu'on le retire de la liste.
// D3 et F3 résolus le 01/12/2026 (taux et catégorie effectifs par groupe).
const CONNUS: Record<string, string> = {};
console.log(`\n${N} factures tirées, ${total} vérifications de règles`);
let bloquants = 0;
for (const [k, e] of echecs) {
  if (CONNUS[k]) console.log(`CONNU ${k} : ${e.n} facture(s) [${CONNUS[k]}]`);
  else { bloquants++; console.log(`ÉCHEC ${k} : ${e.n} facture(s)\n       exemple ${e.exemple}`); }
}
for (const k of Object.keys(CONNUS)) {
  if (!echecs.has(k)) { bloquants++; console.log(`ÉCHEC écart connu résolu, retirez-le de la liste : ${k}`); }
}
if (bloquants === 0) console.log("Aucun écart nouveau.");
process.exit(bloquants ? 1 : 0);
