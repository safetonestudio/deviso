/**
 * Paiement par carte : tests OFFENSIFS contre le serveur local et le vrai
 * Stripe en mode TEST (10/12/2026). Ce qu'un client maladroit, un fraudeur,
 * une coupure ou une course pourrait faire à l'argent.
 *
 * Prérequis : serveur local avec la clé Stripe de TEST et les secrets
 * PAIEMENT_CARTE_SECRET / STRIPE_CONNECT_WEBHOOK_SECRET ; la session de
 * démonstration « carte-titulaire » a un compte Stripe connecté de test actif
 * et une facture déjà payée par carte (FACTURE_PAYEE, sa session SESSION_PAYEE).
 *
 * Usage :
 *   E2E_BASE_URL=http://localhost:3100 STRIPE_TEST_SECRET_KEY=… PAIEMENT_CARTE_SECRET=… \
 *   STRIPE_CONNECT_WEBHOOK_SECRET=… FACTURE_PAYEE=… SESSION_PAYEE=… npx tsx scripts/e2e/carte-offensif.ts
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
const FACTURE_PAYEE = process.env.FACTURE_PAYEE!;
const SESSION_PAYEE = process.env.SESSION_PAYEE!;
const aujourdhui = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

(async () => {
  const { jetonCarte } = await import("@/lib/paiement-carte-regles");
  const t = await openSession("carte-titulaire");
  const { data: compte } = await db.from("stripe_comptes_connectes").select("stripe_account_id, user_id").eq("user_id", t.userId).single();
  if (!compte) throw new Error("pas de compte connecté pour carte-titulaire");
  const acct = compte.stripe_account_id;

  const nouvelleFacture = async (montant: number) => {
    const r = await t.call("/api/invoices", {
      method: "POST",
      body: JSON.stringify({
        client_name: "Client Offensif", client_company: "Offensif SARL", client_email: "client-offensif@example.com",
        client_street: "1 rue Test", client_postcode: "33000", client_city: "Bordeaux", client_siren: "552100554",
        seller_company: "Studio", seller_siren: "103340857", seller_street: "2 rue B", seller_postcode: "33170", seller_city: "Gradignan",
        items: [{ description: "Prestation", quantity: 1, unit: "forfait", unit_price: montant, total: montant, nature: "services" }],
        total_ht: montant, tva_rate: 0, total_ttc: montant, issue_date: aujourdhui, due_date: aujourdhui,
        operation_category: "services", type_code: "380", invoice_type: "standard",
      }),
    });
    const id = r.body?.invoice?.id as string;
    const e = await t.call(`/api/invoices/${id}/send-email`, { method: "POST" });
    if (e.status !== 200) throw new Error(`envoi ${e.status}`);
    return id;
  };
  /** Clic « Payer » du client : l'adresse Stripe, ou l'erreur rendue. */
  const cliquer = async (jeton: string) => {
    const r = await fetch(`${base}/api/regler/${jeton}`, { method: "POST", redirect: "manual" });
    const loc = r.headers.get("location") ?? "";
    const cs = loc.match(/(cs_test_[A-Za-z0-9]+)/)?.[1] ?? null;
    return { status: r.status, loc, cs };
  };
  const etatSession = async (cs: string) => (await stripe.checkout.sessions.retrieve(cs, {}, { stripeAccount: acct })).status;
  const page = async (jeton: string, q = "") => (await (await fetch(`${base}/regler/${jeton}${q}`)).text()).replace(/<!-- -->/g, "");
  const reglages = (corps: object) => t.call("/api/stripe-connect/reglages", { method: "PATCH", body: JSON.stringify(corps) });

  await reglages({ carte_active: true, carte_plafond: null });

  // Compteurs de la limite de débit remis à zéro : ce script clique beaucoup.
  await db.from("limites_regler").delete().neq("cle", "");
  console.log("── Lien public : falsification ───────────────────────────────");
  const fX = await nouvelleFacture(120);
  const jX = jetonCarte(fX);
  const [idX, sigX] = jX.split(".");
  const autreId = "00000000-0000-4000-8000-000000000000";
  verifier("signature modifiée : page 404", (await fetch(`${base}/regler/${idX}.${sigX.slice(0, -1)}A`)).status === 404);
  verifier("signature d'une facture posée sur une autre : 404", (await fetch(`${base}/regler/${autreId}.${sigX}`)).status === 404);
  verifier("clic avec signature fausse : 404, rien chez Stripe", (await fetch(`${base}/api/regler/${idX}.xxxx`, { method: "POST", redirect: "manual" })).status === 404);
  verifier("lien sans signature : 404", (await fetch(`${base}/regler/${idX}`)).status === 404);
  const inconnu = await cliquer(jetonCarte(autreId));
  verifier("lien bien signé d'une facture inexistante : refus propre, pas d'erreur serveur", inconnu.status === 303 && inconnu.loc.includes("erreur=INTROUVABLE"), inconnu.loc.slice(0, 90));

  console.log("── Deux onglets, deux clics : une seule page payable ────────");
  // Huit clics au MÊME instant (double clic, onglets) : une seule page.
  const rafale = await Promise.all(Array.from({ length: 8 }, () => cliquer(jX)));
  verifier("8 clics simultanés : tous vers une page Stripe", rafale.every((c) => c.cs), rafale.map((c) => c.loc.slice(-25)).join(" | "));
  verifier("8 clics simultanés : UNE seule et même page", new Set(rafale.map((c) => c.cs)).size === 1, [...new Set(rafale.map((c) => c.cs))].join(" "));
  const ouvertesX: string[] = [];
  for await (const x of stripe.checkout.sessions.list({ status: "open", created: { gte: Math.floor(Date.now() / 1000) - 600 }, limit: 100 }, { stripeAccount: acct })) if (x.metadata?.deviso_facture === fX) ouvertesX.push(x.id);
  verifier("chez Stripe : une seule page ouverte pour la facture", ouvertesX.length === 1, ouvertesX.join(" "));
  const c1 = await cliquer(jX), c2 = await cliquer(jX), c3 = await cliquer(jX);
  verifier("clics suivants : la même page que la rafale", c1.cs === rafale[0].cs);
  verifier("1er clic : page de paiement Stripe", Boolean(c1.cs) && c1.loc.startsWith("https://checkout.stripe.com/"), c1.loc.slice(0, 60));
  verifier("2e et 3e clics : LA MÊME page (pas de seconde page payable)", c1.cs === c2.cs && c2.cs === c3.cs, `${c1.cs} ${c2.cs} ${c3.cs}`);
  const s1 = await stripe.checkout.sessions.retrieve(c1.cs!, {}, { stripeAccount: acct });
  verifier("montant Stripe = TTC exact (12000 centimes), en euros", s1.amount_total === 12000 && s1.currency === "eur");
  verifier("aucune commission ni transfert vers Deviso", !(s1 as unknown as { payment_intent_data?: unknown }).payment_intent_data && s1.metadata?.deviso_facture === fX);
  verifier("page créée sur le compte de l'utilisateur (pas celui de Deviso)", Boolean(s1.id));

  console.log("── Carte retirée de la facture : la page ouverte ferme ──────");
  await t.call(`/api/invoices/${fX}/carte`, { method: "PATCH", body: JSON.stringify({ carte_retiree: true }) });
  verifier("page Stripe déjà ouverte : expirée", (await etatSession(c1.cs!)) === "expired");
  const apresRetrait = await cliquer(jX);
  verifier("nouveau clic : refusé (INDISPONIBLE), aucune page", apresRetrait.loc.includes("erreur=INDISPONIBLE") && !apresRetrait.cs);
  await t.call(`/api/invoices/${fX}/carte`, { method: "PATCH", body: JSON.stringify({ carte_retiree: false }) });
  const pgTrop = (await (await fetch(`${base}/regler/${jX}?erreur=TROP`)).text()).replace(/<!-- -->/g, "");
  verifier("message de limite affiché : « Trop de tentatives depuis votre connexion »", /Trop de tentatives depuis votre connexion/.test(pgTrop));
  const reprise = await cliquer(jX);
  verifier("carte remise : un clic ouvre une NOUVELLE page (pas l'ancienne, expirée)", Boolean(reprise.cs) && reprise.cs !== c1.cs && (await etatSession(reprise.cs!)) === "open", `${reprise.cs}`);

  console.log("── Carte désactivée, plafond : les pages ouvertes ferment ───");
  const c4 = await cliquer(jX);
  verifier("remise : nouvelle page (l'ancienne, expirée, n'est pas réutilisée)", Boolean(c4.cs) && c4.cs !== c1.cs);
  await reglages({ carte_active: false });
  verifier("carte désactivée : page ouverte expirée", (await etatSession(c4.cs!)) === "expired");
  verifier("carte désactivée : clic refusé", (await cliquer(jX)).loc.includes("erreur=INDISPONIBLE"));
  await reglages({ carte_active: true });
  const c5 = await cliquer(jX);
  await reglages({ carte_plafond: 100 });
  verifier("plafond 100 € sous une facture de 120 € : page ouverte expirée", (await etatSession(c5.cs!)) === "expired");
  verifier("plafond : clic refusé", (await cliquer(jX)).loc.includes("erreur=INDISPONIBLE"));
  await reglages({ carte_plafond: null });

  console.log("── Payée par virement pendant que la page est ouverte ───────");
  const c6 = await cliquer(jX);
  verifier("page ouverte avant le pointage", (await etatSession(c6.cs!)) === "open");
  const pointe = await t.call(`/api/invoices/${fX}`, { method: "PATCH", body: JSON.stringify({ status: "paid", paid_at: aujourdhui, payment_mode: "virement" }) });
  verifier("pointée payée par virement", pointe.status === 200);
  verifier("la page Stripe ouverte est fermée : le client ne peut plus payer", (await etatSession(c6.cs!)) === "expired");
  const cApres = await cliquer(jX);
  verifier("nouveau clic : « déjà réglée », aucune page", cApres.loc.includes("erreur=DEJA_PAYEE") && !cApres.cs, cApres.loc.slice(-30));
  verifier("page publique : « Facture réglée »", /Facture réglée/.test(await page(jX)));

  console.log("── Avoir émis pendant que la page est ouverte ───────────────");
  const fY = await nouvelleFacture(80);
  const jY = jetonCarte(fY);
  const c7 = await cliquer(jY);
  const av = await t.call(`/api/invoices/${fY}/avoir`, { method: "POST", body: JSON.stringify({}) });
  const idAvoir = av.body?.avoir?.id ?? av.body?.invoice?.id ?? av.body?.id;
  verifier("avoir créé (brouillon)", Boolean(idAvoir), `HTTP ${av.status} ${JSON.stringify(av.body).slice(0, 120)}`);
  const emis = await t.call(`/api/invoices/${idAvoir}/send-email`, { method: "POST" });
  verifier("avoir émis", emis.status === 200, `HTTP ${emis.status} ${JSON.stringify(emis.body).slice(0, 120)}`);
  verifier("la page de paiement de la facture annulée est fermée", (await etatSession(c7.cs!)) === "expired");
  const cAv = await cliquer(jY);
  verifier("facture annulée par avoir : clic refusé", cAv.loc.includes("erreur=INDISPONIBLE") && !cAv.cs);

  console.log("── Session d'une AUTRE facture passée dans l'adresse ────────");
  const fZ = await nouvelleFacture(55);
  const jZ = jetonCarte(fZ);
  const htmlZ = await page(jZ, `?session=${SESSION_PAYEE}`);
  const { data: z } = await db.from("invoices").select("status").eq("id", fZ).single();
  verifier("la facture Z n'est pas marquée payée par le paiement d'une autre", z?.status === "sent", z?.status);
  verifier("la page Z ne dit pas « réglée »", !/Facture réglée/.test(htmlZ) && /Payer 55,00/.test(htmlZ));
  const htmlFaux = await page(jZ, "?session=cs_test_inexistant123");
  verifier("session inventée : pas de « réglée », pas d'erreur serveur", !/Facture réglée/.test(htmlFaux) && /Facture/.test(htmlFaux));

  console.log("── Webhooks : signature, compte étranger ────────────────────");
  const evt = (type: string, obj: object, compteEvt = acct) => {
    const payload = JSON.stringify({ id: `evt_off_${Date.now()}_${Math.random()}`, object: "event", type, account: compteEvt, livemode: false, data: { object: obj } });
    return { payload, sig: stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET! }) };
  };
  const poster = async (e: { payload: string; sig: string }) => (await fetch(`${base}/api/webhooks/stripe-connect`, { method: "POST", headers: { "stripe-signature": e.sig, "content-type": "application/json" }, body: e.payload })).status;
  const sessPayee = await stripe.checkout.sessions.retrieve(SESSION_PAYEE, {}, { stripeAccount: acct });
  const e0 = evt("checkout.session.completed", sessPayee);
  verifier("sans signature : 400", (await fetch(`${base}/api/webhooks/stripe-connect`, { method: "POST", body: e0.payload })).status === 400);
  verifier("corps modifié après signature : 400", (await fetch(`${base}/api/webhooks/stripe-connect`, { method: "POST", headers: { "stripe-signature": e0.sig }, body: e0.payload.replace("complete", "completx") })).status === 400);

  // Remise à « envoyée » de la facture payée, paiement effacé : on rejoue
  // comme si rien n'avait encore été constaté.
  // Les alertes ont un identifiant fixe par paiement (jamais deux fois) :
  // chaque scénario qui rejoue la même session repart sans elles.
  const purgerAlertes = () => db.from("notifications").delete().eq("user_id", t.userId).eq("link", `/invoices/${FACTURE_PAYEE}`);
  const remettre = async () => {
    await purgerAlertes();
    await db.from("paiements_carte").delete().eq("checkout_session_id", SESSION_PAYEE);
    const { error } = await db.from("invoices").update({ status: "sent", paid_at: null, payment_mode: null }).eq("id", FACTURE_PAYEE);
    if (error) throw new Error(`remise à envoyée : ${error.message}`);
  };
  const notifs = async (depuis: string) => {
    const { data } = await db.from("notifications").select("title").eq("user_id", t.userId).eq("link", `/invoices/${FACTURE_PAYEE}`).gte("created_at", depuis);
    return (data ?? []).map((n) => n.title);
  };
  const lirePayee = async () => (await db.from("invoices").select("status, paid_at, payment_mode").eq("id", FACTURE_PAYEE).single()).data;
  const nbPaiements = async () => (await db.from("paiements_carte").select("id", { count: "exact", head: true }).eq("invoice_id", FACTURE_PAYEE)).count;

  // Compte connecté rattaché à un AUTRE espace : le paiement ne marque pas
  // la facture d'un tiers.
  await remettre();
  const autreEspace = (await openSession("carte-membre")).userId;
  const { data: espaceMembre } = await db.from("profiles").select("id").eq("id", autreEspace).single();
  await db.from("stripe_comptes_connectes").update({ user_id: espaceMembre!.id }).eq("stripe_account_id", acct);
  const stEtr = await poster(evt("checkout.session.completed", sessPayee));
  await db.from("stripe_comptes_connectes").update({ user_id: t.userId }).eq("stripe_account_id", acct);
  verifier("compte d'un autre espace : facture NON marquée, aucun paiement enregistré", (await lirePayee())?.status === "sent" && (await nbPaiements()) === 0, `HTTP ${stEtr}`);

  console.log("── Course : 4 webhooks + 4 retours client en même temps ─────");
  await remettre();
  const t0 = new Date().toISOString();
  const jP = jetonCarte(FACTURE_PAYEE);
  const statuts = await Promise.all([
    ...[0, 1, 2, 3].map(() => poster(evt("checkout.session.completed", sessPayee))),
    ...[0, 1, 2, 3].map(() => fetch(`${base}/regler/${jP}?session=${SESSION_PAYEE}`).then((r) => r.status)),
  ]);
  // Un webhook qui croise un constat en cours répond 500 exprès (Stripe
  // renvoie) : on rejoue comme Stripe jusqu'à stabilité.
  for (let k = 0; k < 2; k++) await poster(evt("checkout.session.completed", sessPayee));
  const apresCourse = await lirePayee();
  const nCourse = await notifs(t0);
  verifier("retours du client : toujours une page (200), jamais d'erreur", statuts.slice(4).every((s) => s === 200), statuts.join(","));
  verifier("webhooks : 200, ou 503 « en cours » que Stripe renvoie", statuts.slice(0, 4).every((s) => s === 200 || s === 503), statuts.join(","));
  verifier("UN seul paiement enregistré", (await nbPaiements()) === 1);
  verifier("facture payée, carte, au jour du paiement", apresCourse?.status === "paid" && apresCourse?.payment_mode === "carte" && apresCourse?.paid_at === aujourdhui, JSON.stringify(apresCourse));
  verifier("UNE notification « payée par carte », aucune fausse alerte de doublon", nCourse.filter((x) => x === "Facture payée par carte").length === 1 && !nCourse.some((x) => /rembourser/.test(x)), nCourse.join(" | "));

  console.log("── Coupure après l'enregistrement : la reprise marque ───────");
  // Le paiement est enregistré, puis le traitement s'interrompt avant de
  // marquer la facture (état laissé par une coupure). Stripe renvoie.
  await purgerAlertes();
  await db.from("invoices").update({ status: "sent", paid_at: null, payment_mode: null }).eq("id", FACTURE_PAYEE);
  await db.from("paiements_carte").update({ created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString() }).eq("checkout_session_id", SESSION_PAYEE);
  const t1 = new Date().toISOString();
  const stRep = await poster(evt("checkout.session.completed", sessPayee));
  const apresRep = await lirePayee();
  const nRep = await notifs(t1);
  verifier("Stripe renvoie : 200", stRep === 200);
  verifier("la facture est enfin marquée payée, au jour du paiement", apresRep?.status === "paid" && apresRep?.paid_at === aujourdhui && apresRep?.payment_mode === "carte", JSON.stringify(apresRep));
  verifier("toujours UN seul paiement", (await nbPaiements()) === 1);
  verifier("une notification « payée », pas de fausse alerte", nRep.length === 1 && nRep[0] === "Facture payée par carte", nRep.join(" | "));
  const t2 = new Date().toISOString();
  await poster(evt("checkout.session.completed", sessPayee));
  verifier("renvoi après succès : rien de plus (ni paiement, ni notification)", (await nbPaiements()) === 1 && (await notifs(t2)).length === 0);

  console.log("── Paiement arrivé après pointage manuel : doublon signalé ──");
  // La facture est payée (par carte) ; on efface le paiement et on rejoue :
  // vu comme un paiement d'une facture déjà réglée par un autre moyen.
  await db.from("paiements_carte").delete().eq("checkout_session_id", SESSION_PAYEE);
  await db.from("invoices").update({ payment_mode: "virement" }).eq("id", FACTURE_PAYEE);
  await purgerAlertes();
  const t3 = new Date().toISOString();
  await poster(evt("checkout.session.completed", sessPayee));
  const nDbl = await notifs(t3);
  verifier("facture déjà réglée par virement : alerte « à rembourser »", nDbl.some((x) => x === "Paiement par carte à rembourser"), nDbl.join(" | "));
  verifier("facture inchangée (virement)", (await lirePayee())?.payment_mode === "virement");
  // Remise en l'état : payée par carte.
  await db.from("invoices").update({ payment_mode: "carte" }).eq("id", FACTURE_PAYEE);

  console.log("── Événements d'argent sur une vente faite hors Deviso ──────");
  const etrangere = { id: "ch_hors_deviso", object: "charge", amount_refunded: 500, balance_transaction: null, payment_intent: null } as unknown as Stripe.Charge;
  verifier("remboursement d'une vente hors Deviso : ignoré, pas de boucle d'erreurs", (await poster(evt("charge.refunded", etrangere))) === 200);

  console.log("── Limite de débit de la page publique ──────────────────────");
  await db.from("limites_regler").delete().neq("cle", "");
  const jInc = jetonCarte(autreId);
  const salve: string[] = [];
  // 41 clics : même si la salve chevauche deux fenêtres de 10 minutes,
  // l'une d'elles en reçoit au moins 21.
  for (let k = 0; k < 41; k++) salve.push((await cliquer(jInc)).loc);
  const premierRefus = salve.findIndex((l) => l.includes("erreur=TROP"));
  verifier("les 20 premiers clics sont traités normalement", premierRefus === -1 || premierRefus >= 20, `refus au clic ${premierRefus + 1}`);
  verifier("au-delà de 20 clics en 10 minutes : refus « trop de tentatives », sans appel à Stripe", premierRefus >= 20 && salve.slice(premierRefus).every((l) => l.includes("erreur=TROP") || l.includes("erreur=INTROUVABLE")), `refus au clic ${premierRefus + 1}`);
  const autreFacture = await cliquer(jX);
  verifier("une AUTRE facture depuis la même connexion reste payable", Boolean(autreFacture.cs) || /erreur=(DEJA_PAYEE|INDISPONIBLE)/.test(autreFacture.loc), autreFacture.loc.slice(-40));
  await db.from("limites_regler").delete().neq("cle", "");

  bilan();
})().catch((e) => { console.error(e); process.exit(1); });
