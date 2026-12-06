/**
 * Traversée du code de paiement (référence ISO 11649 sous l'IBAN, BT-83).
 *
 * De bout en bout, sur un compte de démonstration (jamais chez un tiers réel) :
 * profil avec virement, facture émise, puis ce que reçoit le client : le PDF
 * téléchargé et le XML Factur-X qu'il embarque. Le texte du PDF est compressé
 * et encodé par police : le PDF est donc conservé dans
 * scripts/e2e/.code-paiement.pdf pour être regardé (la ligne « Référence à
 * indiquer dans le motif » doit y porter le même code que le XML). L'aperçu à
 * l'écran est calculé par la même fonction que le PDF (contenuFacture).
 * Contre-cas : facture payable par lien seul (pas de code), avoir (pas de code).
 *
 * La présence attendue dépend de la date du jour (heure de Paris) comparée à
 * DEBUT_CODE_PAIEMENT : avant cette date, le script vérifie l'absence.
 *
 * Usage : E2E_BASE_URL=http://localhost:3000 node scripts/e2e/code-paiement.mjs
 */

import { readFileSync, writeFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { openSession, verifier, bilan, BASE } from "./lib.mjs";

const doc = (o) => JSON.stringify(o);
const debut = readFileSync("lib/reference-paiement.ts", "utf8").match(/DEBUT_CODE_PAIEMENT = "(\d{4}-\d{2}-\d{2})"/)?.[1];
const aujourdhui = new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris" }).format(new Date());
const attendu = !!debut && aujourdhui >= debut;
console.log(`Début du code : ${debut}, aujourd'hui (Paris) : ${aujourdhui}, code attendu : ${attendu ? "oui" : "non"}\n`);

// Clé ISO 11649 recalculée ici, indépendamment de lib/reference-paiement.ts.
function cleValide(ref) {
  const r = ref.slice(4) + ref.slice(0, 4);
  const n = [...r].map((c) => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c)).join("");
  let reste = 0;
  for (const ch of n) reste = (reste * 10 + Number(ch)) % 97;
  return reste === 1;
}

async function xmlEmbarque(octets) {
  const pdf = await PDFDocument.load(octets, { updateMetadata: false });
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Type"))?.toString() === "/EmbeddedFile") {
      const filtre = obj.dict.get(PDFName.of("Filter"))?.toString();
      const brut = Buffer.from(obj.contents);
      return (filtre === "/FlateDecode" ? inflateSync(brut) : brut).toString("utf8");
    }
  }
  return null;
}

const s = await openSession("code-paiement");

const profil = await s.call("/api/profile", {
  method: "PATCH",
  body: doc({
    company_name: "Atelier Traversee", siret: "10334085700012",
    address_street: "1 rue du Test", address_postcode: "33000", address_city: "Bordeaux",
    tva_regime: "franchise",
    payment_method: "bank", bank_iban: "FR7630006000011234567890189", bank_bic: "AGRIFRPP", bank_account_name: "Atelier Traversee",
  }),
});
verifier("le profil propose le virement", profil.status === 200, `HTTP ${profil.status}`);

async function factureEmise(libelle) {
  const f = await s.call("/api/invoices", {
    method: "POST",
    body: doc({
      client_name: "Client Traversee", client_email: "c@example.fr",
      client_company: "Client SARL", client_siren: "552100554",
      client_street: "5 rue Bossuet", client_postcode: "33140", client_city: "Villenave-d'Ornon",
      seller_company: "Atelier Traversee", seller_siren: "103340857",
      seller_street: "1 rue du Test", seller_postcode: "33000", seller_city: "Bordeaux",
      items: [{ description: libelle, quantity: 1, unit: "forfait", unit_price: 900, total: 900, nature: "services" }],
      total_ht: 900, tva_rate: 0, total_ttc: 900,
      issue_date: aujourdhui, due_date: aujourdhui,
      operation_category: "services", type_code: "380", invoice_type: "standard",
    }),
  });
  const id = f.body?.invoice?.id;
  const e = await s.call(`/api/invoices/${id}`, { method: "PATCH", body: doc({ status: "sent" }) });
  verifier(`facture « ${libelle} » émise et numérotée`, e.status === 200 && !!e.body?.invoice?.invoice_number, `HTTP ${f.status}/${e.status}`);
  return { id, numero: e.body?.invoice?.invoice_number };
}

async function rendus(id, fichier) {
  const feuille = await s.call(`/api/invoices/${id}/feuille`);
  const res = await fetch(`${BASE}/api/invoices/${id}/download`, { headers: { cookie: s.cookie } });
  const octets = Buffer.from(await res.arrayBuffer());
  if (fichier && res.ok) writeFileSync(fichier, octets);
  const xml = res.ok ? await xmlEmbarque(octets) : null;
  const refXml = xml?.match(/<ram:PaymentReference>([^<]*)<\/ram:PaymentReference>/)?.[1] ?? null;
  return { ok: feuille.status === 200 && res.ok && !!xml, refXml, xml };
}

// 1. Facture payable par virement
const a = await factureEmise("Prestation virement");
const r = await rendus(a.id, "scripts/e2e/.code-paiement.pdf");
verifier("aperçu, PDF et XML se lisent", r.ok);
if (attendu) {
  const corps = (a.numero ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  verifier("le XML porte le code (BT-83)", !!r.refXml, "PaymentReference absent");
  verifier("le code contient le numéro de la facture", !!r.refXml && r.refXml.slice(4) === corps, `${r.refXml} / ${a.numero}`);
  verifier("la clé du code est juste (recalcul indépendant)", !!r.refXml && cleValide(r.refXml), r.refXml ?? "");
  verifier(
    "le code est le premier élément du bloc de règlement",
    /<ram:ApplicableHeaderTradeSettlement>\s*<ram:PaymentReference>/.test(r.xml ?? ""),
  );
} else {
  verifier("avant la date de début, aucun code (XML)", r.refXml === null, r.refXml ?? "");
}

// 2. Avoir de cette facture : rien à payer, jamais de code
const av = await s.call(`/api/invoices/${a.id}/avoir`, { method: "POST" });
const idAvoir = av.body?.invoice?.id ?? av.body?.avoir?.id ?? av.body?.id;
verifier("l'avoir est créé", av.status < 300 && !!idAvoir, `HTTP ${av.status} ${JSON.stringify(av.body).slice(0, 120)}`);
if (idAvoir) {
  const ra = await rendus(idAvoir);
  verifier("le XML de l'avoir ne porte aucun code", ra.refXml === null, ra.refXml ?? "");
}

// 3. Facture payable par lien seul : pas de virement, pas de code
await s.call("/api/profile", { method: "PATCH", body: doc({ payment_method: "link", payment_link_profile: "https://example.com/payer" }) });
const b = await factureEmise("Prestation lien seul");
const rb = await rendus(b.id);
verifier("sans virement, aucun code (XML)", rb.refXml === null, rb.refXml ?? "");

console.log(`
Facture ${a.numero} (id ${a.id}) : code XML ${r.refXml ?? "aucun"}. PDF dans scripts/e2e/.code-paiement.pdf`);
process.exit(bilan() > 0 ? 1 : 0);
