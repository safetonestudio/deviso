/**
 * Paiement par carte : l'argent des clients ne passe JAMAIS par le compte
 * Stripe de Deviso, et Deviso ne prend aucune commission (décision de Selim,
 * 09/12/2026). Contrôle statique, dans `verify`.
 *
 * 1. Aucun `application_fee`, `transfer_data` ni `on_behalf_of` dans le code
 *    (commentaires exclus) : ce sont les trois façons de faire passer un
 *    paiement par la plateforme ou d'y prélever une part.
 * 2. Toute session de paiement, toute relecture de session et toute lecture de
 *    solde visent le compte connecté (`stripeAccount`).
 * 3. Le compte connecté est du type où Stripe facture l'utilisateur et porte
 *    les pertes (Accounts v2 : `fees_collector` et `losses_collector` valent
 *    `stripe`), et il n'est créé qu'à un seul endroit.
 * 4. Le webhook des comptes connectés a son propre secret.
 *
 * Usage : node scripts/check-carte.mjs
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const INTERDITS = /\b(application_fee(?:_amount|_percent)?|transfer_data|on_behalf_of)\b/;

function fichiers(dossier, acc = []) {
  for (const nom of readdirSync(dossier)) {
    const chemin = join(dossier, nom);
    if (nom === "node_modules" || nom === ".next") continue;
    if (statSync(chemin).isDirectory()) fichiers(chemin, acc);
    else if (/\.tsx?$/.test(nom)) acc.push(chemin);
  }
  return acc;
}
const sansCommentaires = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** Les appels `motif(` jusqu'à la parenthèse fermante correspondante. */
function appels(source, motif) {
  const res = [];
  let i = source.indexOf(motif);
  while (i !== -1) {
    let p = i + motif.length - 1, n = 0, j = p;
    for (; j < source.length; j++) {
      if (source[j] === "(") n++;
      else if (source[j] === ")" && --n === 0) break;
    }
    res.push(source.slice(i, j + 1));
    i = source.indexOf(motif, j);
  }
  return res;
}

export function controler(sources) {
  const erreurs = [];
  for (const [chemin, brut] of Object.entries(sources)) {
    const s = sansCommentaires(brut);
    const m = s.match(INTERDITS);
    if (m) erreurs.push(`${chemin} : « ${m[1]} » fait passer l'argent ou une commission par Deviso`);
  }
  const lib = sansCommentaires(sources["lib/paiement-carte.ts"] ?? "");
  for (const motif of ["stripe.checkout.sessions.create(", "stripe.checkout.sessions.retrieve(", "stripe.balanceTransactions.list("]) {
    const liste = appels(lib, motif);
    if (liste.length === 0) erreurs.push(`lib/paiement-carte.ts : ${motif.slice(0, -1)} introuvable`);
    for (const a of liste) if (!/stripeAccount\s*:/.test(a)) erreurs.push(`lib/paiement-carte.ts : ${motif.slice(0, -1)} sans stripeAccount (viserait le compte de Deviso)`);
  }
  if (/stripe\.accounts\.create\(/.test(lib)) erreurs.push("lib/paiement-carte.ts : création v1 (stripe.accounts.create) interdite, Accounts v2 seulement");
  const creations = lib.split("/v2/core/accounts\"").length - 1;
  if (creations !== 1) erreurs.push("lib/paiement-carte.ts : une seule création de compte connecté attendue (/v2/core/accounts)");
  if (!/fees_collector:\s*"stripe"/.test(lib)) erreurs.push("compte connecté : fees_collector doit valoir \"stripe\" (Stripe facture l'utilisateur, pas Deviso)");
  if (!/losses_collector:\s*"stripe"/.test(lib)) erreurs.push("compte connecté : losses_collector doit valoir \"stripe\" (Deviso ne porte pas les pertes)");
  // Démonstration : refusée avec la clé réelle à la création du compte ET de la session.
  const gardesDemo = (lib.match(/estEspaceDemo\(/g) ?? []).length;
  if (gardesDemo < 2) erreurs.push("lib/paiement-carte.ts : la démonstration doit être refusée (clé réelle) à l'activation et au paiement");
  const wh = sources["app/api/webhooks/stripe-connect/route.ts"] ?? "";
  if (!/STRIPE_CONNECT_WEBHOOK_SECRET/.test(wh) || /STRIPE_WEBHOOK_SECRET\b/.test(sansCommentaires(wh))) {
    erreurs.push("webhook des comptes connectés : secret propre STRIPE_CONNECT_WEBHOOK_SECRET attendu");
  }
  return erreurs;
}

const isMain = true;
if (isMain) {
  const sources = {};
  for (const c of [...fichiers("app"), ...fichiers("lib")]) sources[c.split(sep).join("/")] = readFileSync(c, "utf8");
  const erreurs = controler(sources);
  for (const e of erreurs) console.log(`ÉCHEC  ${e}`);

  // Contre-épreuves : le contrôle doit savoir échouer.
  const lib = sources["lib/paiement-carte.ts"];
  const temoins = [
    ["commission ajoutée", { ...sources, "lib/x.ts": "await stripe.paymentIntents.create({ amount: 1, application_fee_amount: 5 });" }],
    ["paiement par la plateforme", { ...sources, "lib/x.ts": "await stripe.checkout.sessions.create({ payment_intent_data: { transfer_data: { destination: a } } });" }],
    ["session sans compte connecté", { ...sources, "lib/paiement-carte.ts": lib.replace(/\{ stripeAccount: compte!\.stripe_account_id, idempotencyKey: cle \}/, "{ idempotencyKey: cle }") }],
    ["démonstration plus refusée", { ...sources, "lib/paiement-carte.ts": lib.replaceAll("(await estEspaceDemo(", "(await Promise.resolve(") }],
    ["pertes portées par Deviso", { ...sources, "lib/paiement-carte.ts": lib.replace('losses_collector: "stripe"', 'losses_collector: "application"') }],
  ];
  let contre = 0;
  for (const [nom, s] of temoins) {
    if (controler(s).length > erreurs.length) contre++;
    else console.log(`ÉCHEC  contre-épreuve « ${nom} » non détectée`);
  }
  console.log(`${Object.keys(sources).length} fichiers lus ; contre-épreuves détectées : ${contre}/${temoins.length}.`);
  if (erreurs.length > 0 || contre < temoins.length) process.exit(1);
  console.log("Paiement par carte : aucun chemin ne fait passer l'argent ni une commission par Deviso.");
}
