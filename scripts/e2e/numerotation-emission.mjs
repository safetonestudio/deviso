/**
 * Le numéro de facture naît à l'émission, par la base (01/12/2026).
 *
 * Pourquoi. Numéroter à la création du brouillon laissait un trou dans la
 * série dès qu'un brouillon était supprimé (CGI art. 242 nonies A : séquence
 * chronologique et continue). Le numéro est désormais tiré par la base au
 * passage à « envoyée » ou « payée ». Ce test suit ce chemin sur un compte de
 * démonstration, par les routes de l'application :
 *
 *   - un brouillon n'a pas de numéro ;
 *   - supprimer un brouillon ne laisse aucun trou ;
 *   - la date d'émission est ramenée au jour (Paris) si elle est antérieure à
 *     celle d'une facture déjà numérotée, ou future, et l'échéance suit ;
 *   - une facture de solde ne s'émet pas avant l'acompte qu'elle solde ;
 *   - un brouillon n'a pas de Factur-X (aperçu PDF sans XML) ;
 *   - une facture émise ne se supprime plus.
 *
 * Usage : node --experimental-strip-types --no-warnings scripts/e2e/numerotation-emission.mjs
 */
import { PDFDocument, PDFName, PDFDict } from "pdf-lib";
import { openSession, verifier, bilan, BASE } from "./lib.mjs";

const AUJ = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
const jours = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const ajouter = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const suffixe = (num) => Number(String(num ?? "").split("-").pop());

const s = await openSession("numerotation-emission");
console.log(`Base : ${BASE}`);

const creer = (extra = {}) =>
  s.call("/api/invoices", {
    method: "POST",
    body: JSON.stringify({
      client_name: "Client", client_email: "c@example.fr", client_company: "Cli SARL",
      client_street: "1 rue A", client_postcode: "33000", client_city: "Bordeaux",
      client_siren: "552100554",
      seller_company: "Studio", seller_siren: "103340857",
      seller_street: "2 rue B", seller_postcode: "33170", seller_city: "Gradignan",
      items: [{ description: "Prestation", quantity: 1, unit: "forfait", unit_price: 1000, total: 1000, nature: "services" }],
      total_ht: 1000, tva_rate: 0, total_ttc: 1000,
      issue_date: AUJ, due_date: ajouter(AUJ, 30),
      operation_category: "services", type_code: "380", invoice_type: "standard",
      ...extra,
    }),
  });
const emettre = (id) => s.call(`/api/invoices/${id}`, { method: "PATCH", body: JSON.stringify({ status: "sent" }) });
const inv = (r) => r.body?.invoice;

// ── 1. Pas de numéro au brouillon, pas de trou après suppression ───────────
console.log("── 1. Brouillons et continuité");
const a = await creer();
const b = await creer();
verifier("deux brouillons créés (201)", a.status === 201 && b.status === 201, `${a.status}/${b.status}`);
verifier("brouillons : pas de numéro", inv(a)?.invoice_number == null && inv(b)?.invoice_number == null,
  `${inv(a)?.invoice_number} / ${inv(b)?.invoice_number}`);
const sup = await s.call(`/api/invoices/${inv(a)?.id}`, { method: "DELETE" });
verifier("le premier brouillon se supprime (200)", sup.status === 200, `HTTP ${sup.status}`);
const bE = await emettre(inv(b)?.id);
const numN = inv(bE)?.invoice_number;
verifier("le second, émis, reçoit un numéro", bE.status === 200 && !!numN, `HTTP ${bE.status}, numéro ${numN}`);
const c = await creer();
const cE = await emettre(inv(c)?.id);
verifier("un troisième émis reçoit le numéro suivant (aucun trou)",
  cE.status === 200 && suffixe(inv(cE)?.invoice_number) === suffixe(numN) + 1,
  `${numN} puis ${inv(cE)?.invoice_number}`);

// ── 2. Date d'émission ramenée au jour ──────────────────────────────────────
console.log("── 2. Date d'émission");
const vieux = await creer({ issue_date: "2020-01-01", due_date: "2020-01-31" });
const vieuxE = await emettre(inv(vieux)?.id);
verifier("brouillon daté de 2020, émis : date d'émission = aujourd'hui (Paris)",
  vieuxE.status === 200 && inv(vieuxE)?.issue_date === AUJ, `HTTP ${vieuxE.status}, date ${inv(vieuxE)?.issue_date}`);
verifier("l'échéance est décalée du même écart (30 jours)",
  !!inv(vieuxE)?.due_date && jours(inv(vieuxE).issue_date, inv(vieuxE).due_date) === 30,
  `échéance ${inv(vieuxE)?.due_date}`);

const futur = ajouter(AUJ, 20);
const fut = await creer({ issue_date: futur, due_date: ajouter(futur, 30) });
const futE = await emettre(inv(fut)?.id);
verifier("brouillon daté dans le futur, émis : date d'émission = aujourd'hui",
  futE.status === 200 && inv(futE)?.issue_date === AUJ, `HTTP ${futE.status}, date ${inv(futE)?.issue_date}`);
verifier("échéance décalée d'autant (30 jours)",
  !!inv(futE)?.due_date && jours(inv(futE).issue_date, inv(futE).due_date) === 30, `échéance ${inv(futE)?.due_date}`);

// ── 3. Acompte avant solde ─────────────────────────────────────────────────
console.log("── 3. Acompte et solde");
const ac = await creer({ invoice_type: "acompte", deposit_percentage: 30 });
const acId = inv(ac)?.id;
const so = await creer({ invoice_type: "solde", linked_invoice_id: acId });
verifier("acompte et solde créés en brouillon", ac.status === 201 && so.status === 201, `${ac.status}/${so.status}`);
const soKo = await emettre(inv(so)?.id);
verifier("émettre le solde avant l'acompte : refusé (409)", soKo.status === 409, `HTTP ${soKo.status} ${JSON.stringify(soKo.body).slice(0, 140)}`);
const acE = await emettre(acId);
verifier("l'acompte s'émet (200)", acE.status === 200, `HTTP ${acE.status}`);
const soOk = await emettre(inv(so)?.id);
verifier("puis le solde s'émet (200)", soOk.status === 200, `HTTP ${soOk.status} ${JSON.stringify(soOk.body).slice(0, 140)}`);

// ── 4. Brouillon téléchargé : aperçu sans Factur-X ─────────────────────────
console.log("── 4. Brouillon téléchargé");
const br = await creer();
const idBr = inv(br)?.id;
const dl = await fetch(`${BASE}/api/invoices/${idBr}/download`, { headers: { cookie: s.cookie } });
verifier("le brouillon se télécharge (200)", dl.status === 200, `HTTP ${dl.status}`);
if (dl.ok) {
  const pdf = await PDFDocument.load(new Uint8Array(await dl.arrayBuffer()), { updateMetadata: false });
  const names = pdf.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const ef = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  verifier("aperçu PDF sans fichier joint factur-x.xml", !ef, ef ? "un fichier est joint" : "");
}

// ── 5. Facture émise : plus de suppression ─────────────────────────────────
console.log("── 5. Suppression");
const del = await s.call(`/api/invoices/${inv(cE)?.id}`, { method: "DELETE" });
verifier("supprimer une facture émise : refusé (409)", del.status === 409, `HTTP ${del.status}`);

// Nettoyage : seuls les brouillons se suppriment.
await s.call(`/api/invoices/${idBr}`, { method: "DELETE" });

bilan();
