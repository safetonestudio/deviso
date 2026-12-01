/**
 * Inventaire « vendu vs livré ».
 *
 * Chaque ligne de la grille tarifaire est une promesse contractuelle. Le domaine
 * d'envoi personnalisé y a figuré, ainsi que dans les CGU, alors qu'il ne pouvait
 * pas fonctionner : la clé Resend n'avait pas la portée nécessaire, et le plan
 * gratuit n'autorisait qu'un domaine, déjà pris. Personne ne s'en est aperçu
 * parce qu'aucun contrôle ne reliait une promesse à une preuve.
 *
 * Ce script établit ce lien. Il ne cherche pas à tout prouver : ce qu'il ne sait
 * pas vérifier, il le dit, c'est aussi utile que ce qu'il valide.
 *
 * Usage : node scripts/e2e/promesses.mjs
 */

import { openSession, verifier, bilan, BASE } from "./lib.mjs";

const doc = (o) => JSON.stringify(o);
const nonProuve = [];
const aVerifierAlaMain = (promesse, raison) => nonProuve.push({ promesse, raison });

const s = await openSession("promesses");
console.log(`Compte de test : plan pro\n`);

// ── Devis ────────────────────────────────────────────────────────────────────
const gen = await s.call("/api/proposals/generate", {
  method: "POST",
  body: doc({ brief: "Refonte d'un site vitrine de cinq pages pour un restaurant" }),
});
verifier("« Devis IA en 30 secondes », la génération répond",
  gen.status === 200 && Array.isArray(gen.body?.proposal?.items), `HTTP ${gen.status}`);

const devis = await s.call("/api/proposals", {
  method: "POST",
  body: doc({
    title: "Devis promesse", client_name: "Client", client_email: "c@example.fr",
    client_company: "Cli SARL", client_street: "1 rue A", client_postcode: "33000",
    client_city: "Bordeaux", client_siren: "552100554",
    items: [{ description: "Prestation", quantity: 1, unit: "forfait", unit_price: 1000, total: 1000, nature: "services" }],
    total_ht: 1000, tva_rate: 0, total_ttc: 1000, valid_until: "2026-12-31",
  }),
});
const devisId = devis.body?.proposal?.id;
const token = devis.body?.proposal?.share_token;
verifier("un devis est créé avec un jeton de partage", Boolean(token), `HTTP ${devis.status}`);

// ── Signature électronique ───────────────────────────────────────────────────
if (token) {
  const vue = await s.call(`/api/public/proposals/${token}`);
  verifier("« Signature électronique », le devis est consultable publiquement",
    vue.status === 200 && Boolean(vue.body?.proposal), `HTTP ${vue.status}`);

  // `signer_name`, pas `signerName` : la route lit la forme en tirets bas, comme
  // la page publique qui l'appelle. Ce script a longtemps envoyé la mauvaise
  // clé, la signature aboutissait quand même, sans nom de signataire, et
  // l'assertion passait sans rien prouver du chemin le plus important.
  const sign = await s.call(`/api/public/proposals/${token}`, {
    method: "POST",
    body: doc({ action: "sign", signer_name: "Jean Témoin" }),
  });
  verifier("« Signature électronique », la signature aboutit",
    sign.status === 200, `HTTP ${sign.status} ${doc(sign.body).slice(0, 100)}`);

  const apres = await s.call(`/api/proposals/${devisId}`);
  verifier("la signature est horodatée et l'empreinte conservée",
    apres.body?.proposal?.status === "signed" && Boolean(apres.body?.proposal?.signed_at),
    `statut ${apres.body?.proposal?.status}`);

  // Sans le nom du signataire, la piste d'audit ne désigne personne : elle perd
  // l'essentiel de sa valeur probante en cas de contestation.
  verifier("la signature retient le nom du signataire et une empreinte du document",
    apres.body?.proposal?.signer_name === "Jean Témoin" &&
      typeof apres.body?.proposal?.signature_hash === "string" &&
      apres.body?.proposal?.signature_hash.length === 64,
    `signataire « ${apres.body?.proposal?.signer_name} », empreinte ${apres.body?.proposal?.signature_hash?.slice(0, 12)}…`);

  // ── La signature laisse une trace que le vendeur retrouvera ────────────────
  //
  // C'est l'evenement commercial le plus important du produit, et il n'en
  // restait AUCUNE trace durable : le seul signal etait un courriel dont
  // l'echec etait avale par un `catch` vide. Un refus passager de Resend, et
  // le freelance n'apprenait jamais qu'il avait decroche la mission.
  //
  // `NotificationBell` savait pourtant deja afficher `proposal_signed` : les
  // icones existaient depuis toujours, personne n'avait jamais insere de ligne.
  const notifs = await s.call("/api/notifications");
  const signee = (notifs.body?.notifications ?? []).find((n) => n.type === "proposal_signed");
  verifier(
    "« Signature electronique », le vendeur en est notifie durablement",
    Boolean(signee),
    `${(notifs.body?.notifications ?? []).length} notification(s), aucune de type proposal_signed`,
  );
  verifier(
    "et la notification nomme le signataire et mene au devis",
    Boolean(signee) && /Jean Témoin/.test(signee.body ?? "") && String(signee.link ?? "").startsWith("/proposals/"),
    `${signee?.body ?? "-"} → ${signee?.link ?? "-"}`,
  );
}

// ── Factures : standard, acompte, solde, récurrente ──────────────────────────
const creerFacture = (type, extra = {}) =>
  s.call("/api/invoices", {
    method: "POST",
    body: doc({
      client_name: "Client", client_email: "c@example.fr", client_company: "Cli SARL",
      client_street: "1 rue A", client_postcode: "33000", client_city: "Bordeaux",
      client_siren: "552100554",
      seller_company: "Studio", seller_siren: "103340857",
      seller_street: "2 rue B", seller_postcode: "33170", seller_city: "Gradignan",
      items: [{ description: "Prestation", quantity: 1, unit: "forfait", unit_price: 1000, total: 1000, nature: "services" }],
      total_ht: 1000, tva_rate: 0, total_ttc: 1000,
      issue_date: "2026-08-12", due_date: "2026-09-11",
      operation_category: "services", type_code: "380", invoice_type: type,
      ...extra,
    }),
  });

const std = await creerFacture("standard");
const acompte = await creerFacture("acompte", { deposit_percentage: 30 });
const solde = await creerFacture("solde", { linked_invoice_id: acompte.body?.invoice?.id });
verifier("« Factures acompte et solde », les trois types se créent",
  [std, acompte, solde].every((r) => r.status === 201),
  `${std.status}/${acompte.status}/${solde.status}`);
// Le numéro naît à l'émission (01/12/2026) : on émet l'acompte pour le lire.
const acompteEmis = await s.call(`/api/invoices/${acompte.body?.invoice?.id}`, { method: "PATCH", body: JSON.stringify({ status: "sent" }) });
verifier("l'acompte suit une numérotation indépendante",
  acompte.body?.invoice?.invoice_number == null && acompteEmis.body?.invoice?.invoice_number?.startsWith("AC-"),
  `création ${acompte.body?.invoice?.invoice_number}, émission ${acompteEmis.body?.invoice?.invoice_number}`);

const recur = await s.call("/api/recurring", {
  method: "POST",
  body: doc({
    client_name: "Client", client_email: "c@example.fr",
    items: [{ description: "Abonnement", quantity: 1, unit: "mois", unit_price: 100, total: 100, nature: "services" }],
    tva_rate: 0, interval: "monthly", day_of_month: 1,
    next_billing_date: "2026-09-01", active: true,
  }),
});
verifier("« Factures récurrentes », une récurrence se crée",
  [200, 201].includes(recur.status), `HTTP ${recur.status} ${doc(recur.body).slice(0, 100)}`);

// ── Factur-X ────────────────────────────────────────────────────────────────
// Le téléchargement est déjà traversé par two-roles.mjs. Ce qu'un code HTTP ne
// dit pas, c'est ce que contient le fichier, et c'est là que se jouait la
// conformité. La validation du XML est faite séparément contre le validateur
// officiel ; on ne la refait pas ici pour ne pas prétendre l'avoir prouvée.
aVerifierAlaMain(
  "« Factures Factur-X conformes réforme 2026 »",
  "XML validé contre le validateur Super PDP le 12/08 : 137 contrôles, 0 échec. Non rejoué à chaque exécution."
);

// ── Exports ──────────────────────────────────────────────────────────────────
for (const [chemin, promesse] of [
  ["/api/export/fec", "« Exports comptables FEC »"],
  ["/api/export/invoices-csv", "« Export CSV »"],
  ["/api/export/monthly-recap", "« Récap mensuel »"],
]) {
  const r = await s.call(chemin);
  verifier(`${promesse}, ${chemin}`, r.status === 200, `HTTP ${r.status}`);
}

// ── CRM, analytics, catalogue ────────────────────────────────────────────────
for (const [chemin, promesse] of [
  ["/api/crm", "« CRM Clients & Revenus »"],
  ["/api/stats", "« Analytics »"],
  ["/api/catalog", "« Catalogue prestations »"],
]) {
  const r = await s.call(chemin);
  verifier(`${promesse}, ${chemin}`, r.status === 200, `HTTP ${r.status}`);
}

// ── Réglages Pro ─────────────────────────────────────────────────────────────
const relances = await s.call("/api/profile", {
  method: "PATCH",
  body: doc({ reminder_intervals: [5, 12], reminder_message: "Message de test" }),
});
verifier("« Relances automatiques programmables », les intervalles s'enregistrent",
  relances.status === 200 && doc(relances.body?.profile?.reminder_intervals) === "[5,12]",
  `HTTP ${relances.status} → ${doc(relances.body?.profile?.reminder_intervals)}`);

const sous = `test-${Date.now().toString(36)}`;
const sd = await s.call("/api/profile", { method: "PATCH", body: doc({ subdomain: sous }) });
verifier("« Sous-domaine de partage », il s'enregistre",
  sd.status === 200 && sd.body?.profile?.subdomain === sous, `HTTP ${sd.status}`);

const couleur = await s.call("/api/profile", { method: "PATCH", body: doc({ proposal_color: "#0f766e" }) });
verifier("« Couleur d'accent sur vos PDF », elle s'enregistre",
  couleur.status === 200 && couleur.body?.profile?.proposal_color === "#0f766e", `HTTP ${couleur.status}`);

// ── Promesses non couvertes par ce script ────────────────────────────────────
aVerifierAlaMain("« Dépôt Chorus Pro B2G »", "exige des identifiants PISTE de production, jamais exercé.");
// ── Le recapitulatif de CA, promis par le tour du produit ────────────────────
//
// Le composant existait, complet, mais n'etait monte nulle part : le tour le
// promettait (« le widget URSSAF te donne ton CA trimestriel et annuel ») et
// aucun ecran ne l'affichait. Cette promesse figurait ici meme comme « non
// prouvee, affichage seul », c'etait vrai, et c'est precisement ce qui l'avait
// laissee passer. On lit donc le HTML du tableau de bord.
const html = await fetch(`${BASE}/dashboard`, { headers: { cookie: s.cookie } }).then((r) => r.text());
verifier(
  "« Suivi CA URSSAF », le CA encaisse mois par mois est bien affiche sur le tableau de bord",
  /Chiffre d(&#x27;|')affaires encaissé/.test(html),
  "le graphique du CA encaisse (CaMensuelBarres) n'apparait pas dans la page rendue",
);
verifier(
  "et il montre le trimestre en cours et le detail mois par mois",
  /Trimestr/i.test(html) && /(Mensuel|Mois)/i.test(html),
  "le trimestre ou le detail mensuel sont absents du rendu",
);
aVerifierAlaMain("« Sans branding Deviso sur vos documents »", "différence visuelle dans le PDF, non vérifiée automatiquement.");
aVerifierAlaMain("« 3 utilisateurs inclus, puis un siège par utilisateur »", "dépend de la facturation Stripe réelle, non exercée.");
aVerifierAlaMain("« Couleur d'accent » appliquée au PDF", "la valeur est enregistrée ; son effet visuel n'est pas contrôlé.");

console.log("");
console.log("── Promesses non prouvées par ce script ─────────────────────");
for (const n of nonProuve) console.log(`  ? ${n.promesse}\n      ${n.raison}`);
console.log("");

process.exit(bilan() > 0 ? 1 : 0);
