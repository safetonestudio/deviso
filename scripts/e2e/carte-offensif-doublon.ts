/**
 * Paiement par carte : DOUBLE paiement réel d'une même facture (10/12/2026).
 * Serveur local, Stripe en mode TEST, démonstration « carte-titulaire ».
 *
 * Prérequis : une facture W (FACTURE_W) payée deux fois par carte de test,
 * sessions S1 (la première) et S2. Mêmes variables que carte-offensif.ts.
 *
 * Prouve : quel que soit l'ordre d'arrivée des deux constats (rejoués en
 * course plusieurs fois), la facture est payée une fois, à la date du premier
 * paiement, et UNE seule alerte « à rembourser » part ; une facture repassée
 * « envoyée » ne repropose pas la carte ; le remboursement réel est constaté ;
 * l'export garde le client soldé et le compte d'attente juste.
 */
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { openSession, verifier, bilan } from "./lib.mjs";

const base = process.env.E2E_BASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(base)) throw new Error("serveur local seulement");
const cle = process.env.STRIPE_TEST_SECRET_KEY ?? "";
if (!cle.startsWith("sk_test_")) throw new Error("clé Stripe de TEST exigée");
const stripe = new Stripe(cle);
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const W = process.env.FACTURE_W!, S1 = process.env.SESSION_1!, S2 = process.env.SESSION_2!;

(async () => {
  const { jetonCarte } = await import("@/lib/paiement-carte-regles");
  const t = await openSession("carte-titulaire");
  const acct = (await db.from("stripe_comptes_connectes").select("stripe_account_id").eq("user_id", t.userId).single()).data!.stripe_account_id;
  const sess = async (id: string) => stripe.checkout.sessions.retrieve(id, { expand: ["payment_intent.latest_charge"] }, { stripeAccount: acct });
  const s1 = await sess(S1), s2 = await sess(S2);
  const ch = (s: Stripe.Checkout.Session) => (s.payment_intent as Stripe.PaymentIntent).latest_charge as Stripe.Charge;
  const evt = (type: string, obj: object, livemode = false) => {
    const payload = JSON.stringify({ id: `evt_dbl_${Date.now()}_${Math.random()}`, object: "event", type, account: acct, livemode, data: { object: obj } });
    return { payload, sig: stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET! }) };
  };
  const poster = async (e: { payload: string; sig: string }) => (await fetch(`${base}/api/webhooks/stripe-connect`, { method: "POST", headers: { "stripe-signature": e.sig, "content-type": "application/json" }, body: e.payload })).status;
  const jW = jetonCarte(W);
  const notifs = async (depuis: string) => ((await db.from("notifications").select("title").eq("user_id", t.userId).eq("link", `/invoices/${W}`).gte("created_at", depuis)).data ?? []).map((n) => n.title);
  const premierJour = new Date(Math.min(ch(s1).created, ch(s2).created) * 1000).toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

  await db.from("limites_regler").delete().neq("cle", ""); // retours client nombreux
  console.log("── Deux paiements constatés en même temps, 5 manches ───────");
  for (let manche = 1; manche <= 5; manche++) {
    await db.from("paiements_carte").delete().eq("invoice_id", W);
    await db.from("notifications").delete().eq("user_id", t.userId).eq("link", `/invoices/${W}`);
    await db.from("invoices").update({ status: "sent", paid_at: null, payment_mode: null }).eq("id", W);
    const t0 = new Date().toISOString();
    // Ordre volontairement varié d'une manche à l'autre.
    const appels = [
      () => poster(evt("checkout.session.completed", s1)),
      () => poster(evt("checkout.session.completed", s2)),
      () => fetch(`${base}/regler/${jW}?session=${S2}`).then((r) => r.status),
      () => fetch(`${base}/regler/${jW}?session=${S1}`).then((r) => r.status),
    ];
    const ordre = manche % 2 ? appels : [...appels].reverse();
    const st = await Promise.all(ordre.map((f) => f()));
    // Les constats concurrents qui ont répondu 500 « en cours » sont rejoués
    // par Stripe : on rejoue de même jusqu'à stabilité.
    for (let k = 0; k < 3; k++) { await poster(evt("checkout.session.completed", s1)); await poster(evt("checkout.session.completed", s2)); }
    const f = (await db.from("invoices").select("status, paid_at, payment_mode").eq("id", W).single()).data;
    const n = await notifs(t0);
    const nbP = (await db.from("paiements_carte").select("id", { count: "exact", head: true }).eq("invoice_id", W)).count;
    verifier(`manche ${manche} : deux paiements enregistrés, pas plus`, nbP === 2, String(nbP));
    verifier(`manche ${manche} : facture payée par carte au jour du 1er paiement`, f?.status === "paid" && f?.payment_mode === "carte" && f?.paid_at === premierJour, JSON.stringify(f));
    verifier(`manche ${manche} : UNE seule alerte « à rembourser »`, n.filter((x) => x === "Paiement par carte à rembourser").length === 1, `${n.join(" | ")} · HTTP ${st.join(",")}`);
  }

  console.log("── Monde réel / test : un événement de l'autre monde est ignoré");
  await db.from("invoices").update({ status: "sent", paid_at: null, payment_mode: null }).eq("id", W);
  await db.from("paiements_carte").delete().eq("invoice_id", W);
  const stLive = await poster(evt("checkout.session.completed", s1, true));
  const apresLive = (await db.from("invoices").select("status").eq("id", W).single()).data;
  verifier("événement « réel » reçu par un serveur en clé de test : 200, rien n'est touché", stLive === 200 && apresLive?.status === "sent");
  await poster(evt("checkout.session.completed", s1));
  await poster(evt("checkout.session.completed", s2));

  console.log("── Repassée « envoyée » à la main : la carte n'est pas reproposée");
  const rev = await t.call(`/api/invoices/${W}`, { method: "PATCH", body: JSON.stringify({ status: "sent" }) });
  verifier("titulaire repasse la facture « envoyée »", rev.status === 200, `HTTP ${rev.status} ${JSON.stringify(rev.body).slice(0, 100)}`);
  const c = await t.call(`/api/invoices/${W}/carte`);
  verifier("carte non proposée : un paiement par carte est déjà reçu", c.body?.proposee === false && c.body?.raison === "deja_payee_carte", JSON.stringify(c.body).slice(0, 100));
  const clic = await fetch(`${base}/api/regler/${jW}`, { method: "POST", redirect: "manual" });
  verifier("clic du client refusé, aucune page Stripe", !/checkout\.stripe/.test(clic.headers.get("location") ?? ""));
  const pg = (await (await fetch(`${base}/regler/${jW}`)).text()).replace(/<!-- -->/g, "");
  verifier("page publique : « Un paiement par carte a déjà été reçu »", /déjà été reçu/.test(pg) && !/Payer 42/.test(pg));
  await t.call(`/api/invoices/${W}`, { method: "PATCH", body: JSON.stringify({ status: "paid", paid_at: premierJour, payment_mode: "carte" }) });

  console.log("── Remboursement réel du doublon ────────────────────────────");
  // Frais relus pour les deux paiements.
  for (const s of [s1, s2]) await poster(evt("charge.updated", await stripe.charges.retrieve(ch(s).id, {}, { stripeAccount: acct })));
  const { data: lignes } = await db.from("paiements_carte").select("checkout_session_id, montant, frais, rembourse_montant").eq("invoice_id", W).order("paye_le");
  verifier("frais connus pour les deux paiements", (lignes ?? []).every((l) => l.frais !== null), JSON.stringify(lignes));
  const t1 = new Date().toISOString();
  let rembourse = await stripe.charges.retrieve(ch(s2).id, {}, { stripeAccount: acct });
  if (rembourse.amount_refunded === 0) {
    await stripe.refunds.create({ charge: ch(s2).id }, { stripeAccount: acct });
    rembourse = await stripe.charges.retrieve(ch(s2).id, { expand: ["refunds"] }, { stripeAccount: acct });
  }
  verifier("remboursement accepté par Stripe (42 €)", rembourse.amount_refunded === 4200);
  verifier("charge.refunded : 200", (await poster(evt("charge.refunded", rembourse))) === 200);
  // Compté avant / après (et non par l'heure : horloges du poste et de la
  // base décalées).
  const nbRemb = async () => (await notifs("1970-01-01")).filter((x) => x === "Paiement par carte remboursé").length;
  const avantReplay = await nbRemb();
  verifier("charge.refunded rejoué : 200", (await poster(evt("charge.refunded", rembourse))) === 200);
  verifier("rejoué : aucune seconde notification", (await nbRemb()) === avantReplay, `${avantReplay} → ${await nbRemb()}`);
  const l2 = (await db.from("paiements_carte").select("rembourse_montant, rembourse_le").eq("checkout_session_id", S2).single()).data;
  verifier("doublon noté remboursé 42 €", Number(l2?.rembourse_montant) === 42 && Boolean(l2?.rembourse_le));
  verifier("notification « remboursé »", (await notifs(t1)).includes("Paiement par carte remboursé"));
  const f9 = (await db.from("invoices").select("status, payment_mode").eq("id", W).single()).data;
  verifier("la facture reste payée (le premier paiement est acquis)", f9?.status === "paid" && f9?.payment_mode === "carte");

  console.log("── Export FEC : client soldé, compte d'attente juste ────────");
  const num = (await db.from("invoices").select("invoice_number").eq("id", W).single()).data!.invoice_number;
  const fec = await (await fetch(`${base}/api/export/fec?year=${premierJour.slice(0, 4)}`, { headers: { cookie: t.cookie } })).text();
  const L = fec.split(/\r?\n/).map((x) => x.split("\t")).filter((c) => c[8] === num);
  const somme = (compte: string, aux?: boolean) => Math.round(L.filter((c) => c[4] === compte).reduce((t, c) => t + Number(c[11].replace(",", ".")) - Number(c[12].replace(",", ".")), 0) * 100) / 100;
  const frais = (lignes ?? []).reduce((t, l) => t + Number(l.frais), 0);
  verifier("écritures de la facture : vente, règlement, doublon non affecté, remboursement", ["Facture", "Reglement", "Paiement carte non affecte", "Remboursement carte"].every((p) => L.some((c) => c[10]?.startsWith(`${p} ${num}`))), [...new Set(L.map((c) => c[10]))].join(" | "));
  verifier("client 411000 soldé pour cette facture", somme("411000") === 0, String(somme("411000")));
  verifier("attente 511200 = 42 - frais des deux paiements (ce que Stripe versera)", somme("511200") === Math.round((42 - frais) * 100) / 100, `${somme("511200")} vs ${42 - frais}`);
  verifier("frais 627800 = frais des deux paiements", somme("627800") === Math.round(frais * 100) / 100);
  verifier("aucune ligne de banque inventée pour cette facture", somme("512000") === 0);
  const ecr = new Map<string, number>();
  for (const c of fec.split(/\r?\n/).slice(1).map((x) => x.split("\t")).filter((c) => c.length > 12)) ecr.set(`${c[0]}|${c[2]}`, (ecr.get(`${c[0]}|${c[2]}`) ?? 0) + Number(c[11].replace(",", ".")) - Number(c[12].replace(",", ".")));
  verifier("FEC entier : chaque écriture équilibrée", [...ecr.values()].every((v) => Math.abs(v) < 0.005));

  bilan();
})().catch((e) => { console.error(e); process.exit(1); });
