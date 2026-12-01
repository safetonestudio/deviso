/**
 * Ce que le serveur ENREGISTRE est-il ce que l'écran a montré ?
 *
 * Pourquoi (revue du 01/12/2026). `scripts/test-montants.ts` prouve que
 * `produitArrondi` est juste, et l'écran de saisie l'utilise. Mais quatre
 * routes recalculaient les lignes avec l'ancienne règle `Math.round(q×pu×100)/100`
 * : 0,5 h à 2,01 € s'affichait 1,01 € et s'enregistrait 1,00 €. Le test des
 * montants ne pouvait pas le voir, il ne regardait que la bibliothèque, jamais
 * le chemin réel jusqu'à la base.
 *
 * Méthode : on CHERCHE d'abord, hors ligne, les couples quantité × prix où
 * l'ancienne règle et la règle exacte divergent (il y en a des dizaines de
 * milliers), puis on en envoie un échantillon par les vraies routes, et on
 * compare ce qui revient de la base à la règle exacte. Aucun cas n'est choisi à
 * la main : si une autre route réintroduit l'ancienne règle, elle sera prise.
 *
 * S'y ajoutent les bornes : un taux hors des taux légaux, un prix démesuré, des
 * totaux envoyés par le navigateur, tous refusés ou ignorés.
 *
 * Contre-épreuve : lancé sur la production avant le correctif du 01/12/2026,
 * les contrôles d'arrondi et de bornes échouent.
 *
 * Usage : node --experimental-strip-types --no-warnings scripts/e2e/montants-serveur.mjs
 */
import { openSession, verifier, bilan } from "./lib.mjs";
import { produitArrondi } from "../../lib/montants.ts";

// ── 1. Chercher les cas qui départagent les deux règles ─────────────────────
const cas = [];
for (const q of [0.5, 1.5, 0.25, 0.75, 2.5, 3, 7]) {
  for (let c = 1; c <= 200000 && cas.filter((x) => x.q === q).length < 2; c += 7) {
    const pu = c / 100;
    if (Math.round(q * pu * 100) / 100 !== produitArrondi(q, pu)) cas.push({ q, pu });
  }
}
verifier(`préalable : ${cas.length} couples quantité × prix qui départagent les deux règles`, cas.length >= 6);
const lignes = cas.map(({ q, pu }) => ({ description: `${q} × ${pu}`, quantity: q, unit_price: pu, unit: "u", tva_rate: 20, nature: "services" }));
const attendu = cas.map(({ q, pu }) => produitArrondi(q, pu));
const somme = (xs) => Math.round(xs.reduce((s, x) => s + Math.round(x * 100), 0)) / 100;

const t = await openSession("propriétaire");
const lu = (r, cle) => r.body?.[cle] ?? r.body;

// ── 2. Facture : création puis modification ─────────────────────────────────
const f = await t.call("/api/invoices", { method: "POST", body: JSON.stringify({ client_name: "Montants serveur", items: lignes, tva_rate: 20 }) });
const fac = lu(f, "invoice");
verifier("facture créée", f.status === 201, `HTTP ${f.status} ${JSON.stringify(f.body).slice(0, 120)}`);
if (fac?.id) {
  const totaux = (fac.items ?? []).map((l) => l.total);
  verifier("facture (création) : chaque ligne enregistrée = quantité × prix exact", JSON.stringify(totaux) === JSON.stringify(attendu),
    `enregistré ${JSON.stringify(totaux)} / attendu ${JSON.stringify(attendu)}`);
  verifier("facture (création) : total HT = somme des lignes exactes", fac.total_ht === somme(attendu), `${fac.total_ht} / ${somme(attendu)}`);

  const p = await t.call(`/api/invoices/${fac.id}`, { method: "PATCH", body: JSON.stringify({ items: [...lignes].reverse() }) });
  const pt = (lu(p, "invoice")?.items ?? []).map((l) => l.total);
  verifier("facture (modification) : chaque ligne enregistrée = quantité × prix exact", JSON.stringify(pt) === JSON.stringify([...attendu].reverse()),
    `enregistré ${JSON.stringify(pt)}`);

  for (const [nom, corps] of [
    ["taux de facture 250 %", { tva_rate: 250 }],
    ["taux de facture -20 %", { tva_rate: -20 }],
    ["taux de facture 7 % (abrogé)", { tva_rate: 7 }],
    ["taux de ligne 250 %", { items: [{ ...lignes[0], tva_rate: 250 }] }],
    ["prix démesuré", { items: [{ ...lignes[0], unit_price: 1e308 }] }],
  ]) {
    const r = await t.call(`/api/invoices/${fac.id}`, { method: "PATCH", body: JSON.stringify(corps) });
    verifier(`facture (modification) : ${nom} refusé`, r.status === 400, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  }
  const vide = await t.call(`/api/invoices/${fac.id}`, { method: "PATCH", body: JSON.stringify({ tva_rate: null }) });
  verifier("facture (modification) : taux vide refusé (ne vaut pas 0 %)", vide.status === 400, `HTTP ${vide.status}`);
  const produit = await t.call(`/api/invoices/${fac.id}`, { method: "PATCH", body: JSON.stringify({ items: [{ ...lignes[0], quantity: 1e9, unit_price: 1e9 }] }) });
  verifier("facture (modification) : quantité × prix démesuré refusé", produit.status === 400, `HTTP ${produit.status}`);
  const r = await t.call("/api/invoices", { method: "POST", body: JSON.stringify({ client_name: "x", items: lignes, tva_rate: 250 }) });
  verifier("facture (création) : taux 250 % refusé", r.status === 400, `HTTP ${r.status}`);
  if (r.status < 300) await t.call(`/api/invoices/${lu(r, "invoice")?.id}`, { method: "DELETE" });
  // Numérotation : le numéro est attribué à l'émission, par la base, jamais par l'appelant.
  const choisi = `CHOISI-${Date.now()}`;
  const n = await t.call("/api/invoices", { method: "POST", body: JSON.stringify({ client_name: "x", items: lignes, tva_rate: 20, invoice_number: choisi }) });
  const nf = lu(n, "invoice");
  verifier("facture (création) : brouillon sans numéro, même si l'appelant en envoie un", n.status === 201 && nf?.invoice_number == null,
    `HTTP ${n.status}, numéro ${nf?.invoice_number}`);
  if (nf?.id) {
    const e = await t.call(`/api/invoices/${nf.id}`, { method: "PATCH", body: JSON.stringify({ status: "sent" }) });
    const num = lu(e, "invoice")?.invoice_number;
    verifier("facture (émission) : le numéro vient de la séquence, pas de l'appelant", e.status === 200 && !!num && num !== choisi,
      `HTTP ${e.status}, numéro ${num}`);
    // Facture émise : elle ne se supprime plus, elle reste dans le compte démo (jetable).
  }
  await t.call(`/api/invoices/${fac.id}`, { method: "DELETE" });
}

// ── 3. Devis : création puis modification ───────────────────────────────────
const d = await t.call("/api/proposals", { method: "POST", body: JSON.stringify({ title: "Montants serveur", client_name: "x", items: lignes, tva_rate: 20 }) });
const dev = lu(d, "proposal");
verifier("devis créé", d.status === 201 || d.status === 200, `HTTP ${d.status} ${JSON.stringify(d.body).slice(0, 120)}`);
if (dev?.id) {
  const totaux = (dev.items ?? []).map((l) => l.total);
  verifier("devis (création) : chaque ligne enregistrée = quantité × prix exact", JSON.stringify(totaux) === JSON.stringify(attendu),
    `enregistré ${JSON.stringify(totaux)}`);
  const p = await t.call(`/api/proposals/${dev.id}`, { method: "PATCH", body: JSON.stringify({ items: lignes, total_ht: 1, total_ttc: 999999 }) });
  const pd = lu(p, "proposal");
  verifier("devis (modification) : les totaux envoyés par le navigateur sont ignorés", pd?.total_ht === somme(attendu) && pd?.total_ttc !== 999999,
    `HT ${pd?.total_ht}, TTC ${pd?.total_ttc}`);
  const taux = await t.call(`/api/proposals/${dev.id}`, { method: "PATCH", body: JSON.stringify({ tva_rate: 250 }) });
  verifier("devis (modification) : taux 250 % refusé", taux.status === 400, `HTTP ${taux.status}`);
  await t.call(`/api/proposals/${dev.id}`, { method: "DELETE" });
}

// ── 4. Modèle récurrent : le cron émettra sans relecture, mêmes bornes ──────
{
  const r = await t.call("/api/recurring", {
    method: "POST",
    body: JSON.stringify({ client_name: "Montants serveur", client_email: "montants@deviso.internal", items: [{ ...lignes[0], tva_rate: 250 }], tva_rate: 250, interval: "monthly", day_of_month: 1 }),
  });
  verifier("modèle récurrent : taux 250 % refusé", r.status === 400, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
  const cree = r.body?.recurring?.id ?? r.body?.id;
  if (r.status < 300 && cree) await t.call(`/api/recurring?id=${cree}`, { method: "DELETE" });
}

// ── 5. Documents figés, par les routes (même règle qu'en base) ──────────────
{
  const factures = (await t.call("/api/invoices")).body?.invoices ?? [];
  const envoyee = factures.find((f) => f.status === "sent");
  if (envoyee) {
    const m = await t.call(`/api/invoices/${envoyee.id}`, { method: "PATCH", body: JSON.stringify({ notes: "modifiée après émission" }) });
    verifier("route : une facture envoyée ne se modifie plus (409)", m.status === 409, `HTTP ${m.status}`);
    const a = await t.call(`/api/invoices/${envoyee.id}`, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) });
    verifier("route : une facture émise ne s'annule pas par son statut (409)", a.status === 409, `HTTP ${a.status}`);
    const d = await t.call(`/api/invoices/${envoyee.id}`, { method: "DELETE" });
    verifier("route : une facture émise ne se supprime pas (409)", d.status === 409, `HTTP ${d.status}`);
  } else verifier("route : facture envoyée à viser", false, "jeu de démonstration sans facture envoyée");
  const devis = (await t.call("/api/proposals")).body?.proposals ?? [];
  const signe = devis.find((d) => d.status === "signed");
  if (signe) {
    const m = await t.call(`/api/proposals/${signe.id}`, { method: "PATCH", body: JSON.stringify({ notes: "modifié après signature" }) });
    verifier("route : un devis signé ne se modifie plus (409)", m.status === 409, `HTTP ${m.status}`);
  } else verifier("route : devis signé à viser", false, "jeu de démonstration sans devis signé");
}

process.exitCode = bilan() ? 1 : 0;
