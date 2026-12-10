/**
 * Traversée des trois moyens de paiement d'une facture : VIREMENT, LIEN de
 * paiement externe (PayPal, SumUp…), et CARTE (Stripe Connect, compte de
 * l'utilisateur). Serveur LOCAL seulement, clé Stripe de TEST.
 *
 * Prérequis : la session « carte-titulaire » a un compte Stripe connecté de
 * test actif. Les courriels d'une démo ne partent pas : pour vérifier leur
 * contenu, copier à la main le HTML simulé (lib/resend.ts, branche démo) dans
 * COURRIELS_DIR le temps de la traversée ; sans ce dossier, ces contrôles sont
 * sautés. Traversé ainsi le 10/12/2026 : 23/23, puis paiement carte réel.
 *
 * Usage : E2E_BASE_URL=http://localhost:3100 [COURRIELS_DIR=…] npx tsx scripts/e2e/paiements-traversee.ts
 */
import fs from "node:fs";
import { openSession, verifier, bilan } from "./lib.mjs";

const base = process.env.E2E_BASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(base)) throw new Error("serveur local seulement (clé de test)");
const dir = process.env.COURRIELS_DIR;
const aujourdhui = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

/** Dernier courriel journalisé dont le sujet contient `motif`, ou null. */
function dernierCourriel(motif: string): string | null {
  if (!dir || !fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).filter((n) => n.endsWith(".html")).map((n) => ({ n, t: fs.statSync(`${dir}/${n}`).mtimeMs }))
    .sort((a, b) => b.t - a.t).map(({ n }) => fs.readFileSync(`${dir}/${n}`, "utf8")).find((h) => h.includes(motif));
  return f ?? null;
}

(async () => {
  const t = await openSession("carte-titulaire");
  const LIEN = "https://paypal.me/devisotest";

  const nouvelleFacture = async (montant: number) => {
    const r = await t.call("/api/invoices", {
      method: "POST",
      body: JSON.stringify({
        client_name: "Client Paiements", client_company: "Paiements Test SARL", client_email: "client-paiements@example.com",
        client_street: "1 rue Test", client_postcode: "33000", client_city: "Bordeaux", client_siren: "552100554",
        seller_company: "Studio", seller_siren: "103340857", seller_street: "2 rue B", seller_postcode: "33170", seller_city: "Gradignan",
        items: [{ description: "Prestation", quantity: 1, unit: "forfait", unit_price: montant, total: montant, nature: "services" }],
        total_ht: montant, tva_rate: 0, total_ttc: montant, issue_date: aujourdhui, due_date: aujourdhui,
        operation_category: "services", type_code: "380", invoice_type: "standard",
      }),
    });
    return r.body?.invoice?.id as string;
  };
  const lire = async (id: string) => (await t.call(`/api/invoices/${id}`)).body?.invoice ?? (await t.call(`/api/invoices/${id}`)).body;

  console.log("── Réglages : virement ET lien, carte active ─────────────────");
  const p = await t.call("/api/profile", { method: "PATCH", body: JSON.stringify({ payment_method: "both", payment_link_provider: "paypal", payment_link_profile: LIEN }) });
  verifier("profil : virement + lien PayPal enregistrés", p.status === 200, `HTTP ${p.status} ${JSON.stringify(p.body).slice(0, 120)}`);
  const rg = await t.call("/api/stripe-connect/reglages", { method: "PATCH", body: JSON.stringify({ carte_active: true }) });
  verifier("carte active", rg.status === 200, `HTTP ${rg.status}`);

  console.log("── Envoi : les trois moyens figurent dans le courriel ────────");
  const f1 = await nouvelleFacture(120);
  verifier("facture créée", Boolean(f1));
  const e1 = await t.call(`/api/invoices/${f1}/send-email`, { method: "POST" });
  verifier("facture envoyée", e1.status === 200, `HTTP ${e1.status} ${JSON.stringify(e1.body).slice(0, 160)}`);
  const lu1 = await lire(f1);
  verifier("statut « envoyée » et numéro attribué", lu1?.status === "sent" && Boolean(lu1?.invoice_number), `${lu1?.status} ${lu1?.invoice_number}`);
  const c1 = await t.call(`/api/invoices/${f1}/carte`);
  verifier("carte proposée sur la facture envoyée", c1.body?.proposee === true, JSON.stringify(c1.body).slice(0, 120));
  const html1 = dernierCourriel(lu1?.invoice_number ?? "∅");
  if (html1) {
    verifier("courriel : bouton « Payer par carte » vers /regler/", /Payer par carte/.test(html1) && /\/regler\//.test(html1));
    verifier("courriel : le lien PayPal de l'utilisateur reste proposé", html1.includes(LIEN));
    verifier("courriel : IBAN et référence de virement", /IBAN/.test(html1) && /Référence à indiquer/.test(html1));
  } else console.log("  (courriels non journalisés : contenu non vérifié)");

  console.log("── Lien de paiement externe ──────────────────────────────────");
  const pl = await t.call(`/api/invoices/${f1}/payment-link`, { method: "POST" });
  verifier("« Lien de paiement » rend le lien PayPal du profil", JSON.stringify(pl.body).includes(LIEN), `HTTP ${pl.status} ${JSON.stringify(pl.body).slice(0, 120)}`);
  const rl = await t.call(`/api/invoices/${f1}/send-reminder`, { method: "POST" });
  verifier("relance envoyée", rl.status === 200, `HTTP ${rl.status} ${JSON.stringify(rl.body).slice(0, 120)}`);

  // Carte désactivée : le courriel retombe sur le lien PayPal seul.
  await t.call("/api/stripe-connect/reglages", { method: "PATCH", body: JSON.stringify({ carte_active: false }) });
  const f2 = await nouvelleFacture(80);
  const e2 = await t.call(`/api/invoices/${f2}/send-email`, { method: "POST" });
  verifier("carte désactivée : facture envoyée", e2.status === 200, `HTTP ${e2.status}`);
  const c2 = await t.call(`/api/invoices/${f2}/carte`);
  verifier("carte désactivée : plus proposée", c2.body?.proposee === false && c2.body?.raison === "carte_desactivee", JSON.stringify(c2.body).slice(0, 120));
  const lu2 = await lire(f2);
  const html2 = dernierCourriel(lu2?.invoice_number ?? "∅");
  if (html2) {
    verifier("carte désactivée : courriel avec « Payer en ligne » vers PayPal, sans carte", html2.includes(LIEN) && /Payer en ligne/.test(html2) && !/Payer par carte/.test(html2));
  }
  await t.call("/api/stripe-connect/reglages", { method: "PATCH", body: JSON.stringify({ carte_active: true }) });

  console.log("── Virement : la facture se marque payée à la main ──────────");
  const m1 = await t.call(`/api/invoices/${f1}`, { method: "PATCH", body: JSON.stringify({ status: "paid", paid_at: aujourdhui, payment_mode: "virement" }) });
  verifier("marquée payée par virement", m1.status === 200, `HTTP ${m1.status} ${JSON.stringify(m1.body).slice(0, 140)}`);
  const lu3 = await lire(f1);
  verifier("relue : payée, virement, date du jour", lu3?.status === "paid" && lu3?.payment_mode === "virement" && lu3?.paid_at === aujourdhui, `${lu3?.status} ${lu3?.payment_mode} ${lu3?.paid_at}`);
  const c3 = await t.call(`/api/invoices/${f1}/carte`);
  verifier("payée par virement : la carte n'est plus proposée", c3.body?.proposee === false, JSON.stringify(c3.body).slice(0, 100));
  const lienPublic = c1.body?.lien as string | undefined;
  if (lienPublic) {
    const jeton = lienPublic.split("/regler/")[1];
    const s = await fetch(`${base}/api/regler/${jeton}`, { method: "POST", redirect: "manual" });
    const loc = s.headers.get("location") ?? "";
    verifier("payée par virement : le lien carte ne mène plus à Stripe", !/checkout\.stripe\.com/.test(loc), `HTTP ${s.status} ${loc.slice(0, 80)}`);
    const page = await (await fetch(lienPublic)).text();
    verifier("payée par virement : la page publique dit « déjà réglée »", /déjà réglée|Facture réglée/.test(page));
  }

  console.log("── Paiement en ligne externe pointé « carte / en ligne » ─────");
  const m2 = await t.call(`/api/invoices/${f2}`, { method: "PATCH", body: JSON.stringify({ status: "paid", paid_at: aujourdhui, payment_mode: "carte" }) });
  verifier("marquée payée « carte / paiement en ligne » à la main (PayPal)", m2.status === 200, `HTTP ${m2.status}`);

  console.log("── Export FEC : chaque moyen dans le bon compte ──────────────");
  const r = await fetch(`${base}/api/export/fec?year=${aujourdhui.slice(0, 4)}`, { headers: { cookie: t.cookie } });
  const fec = await r.text();
  const lignes = (ref: string | undefined) => fec.split(/\r?\n/).filter((x) => ref && x.split("\t")[8] === ref && /Reglement/.test(x));
  const comptes = (ref: string | undefined) => lignes(ref).map((x) => x.split("\t")[4]);
  verifier("virement : règlement en banque 512000", comptes(lu3?.invoice_number).includes("512000") && !comptes(lu3?.invoice_number).includes("511200"), comptes(lu3?.invoice_number).join(","));
  verifier("PayPal pointé à la main : règlement en banque, pas en attente carte", comptes(lu2?.invoice_number).includes("512000") && !comptes(lu2?.invoice_number).includes("511200"), comptes(lu2?.invoice_number).join(","));

  console.log("── Carte : facture laissée envoyée pour un vrai paiement ────");
  const f3 = await nouvelleFacture(150);
  await t.call(`/api/invoices/${f3}/send-email`, { method: "POST" });
  const c4 = await t.call(`/api/invoices/${f3}`.replace(/$/, "/carte"));
  verifier("facture à payer par carte : lien prêt", c4.body?.proposee === true && Boolean(c4.body?.lien), JSON.stringify(c4.body).slice(0, 120));
  console.log(`  LIEN_CARTE ${c4.body?.lien} FACTURE ${f3}`);

  bilan();
})().catch((e) => { console.error(e); process.exit(1); });
