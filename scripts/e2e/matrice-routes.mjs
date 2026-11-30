/**
 * Matrice exhaustive des routes de l'application : chaque route × chaque
 * méthode × chaque rôle hostile, plus un passage d'entrées invalides.
 *
 * Pourquoi (revue du 01/12/2026). Les contrôles existants (check-droits,
 * check-effets-reels…) vérifient une LISTE de fichiers : « si tu ajoutes une
 * route, ajoute-la ici ». Ce qui n'y est pas n'est jamais regardé, et c'est
 * précisément là que chaque audit trouvait la faille suivante. Ici, c'est
 * l'inverse : le test lit lui-même l'arborescence app/api, et TOUTE route
 * absente du CONTRAT fait échouer le test. Oublier n'est plus possible.
 *
 * Ce qui est éprouvé, pour chaque route découverte :
 *   1. anonyme : refusé (401/403/redirection), sauf routes publiques déclarées ;
 *      les tâches planifiées refusent tout appel sans le secret ;
 *   2. étranger (autre compte) visant les identifiants du titulaire : jamais 2xx ;
 *   3. comptable visant les identifiants de son client en écriture : jamais 2xx ;
 *   4. entrées invalides (JSON cassé, types faux, valeurs absurdes) envoyées par
 *      le titulaire : jamais d'erreur 500, jamais d'acceptation d'un montant
 *      ou d'un taux absurde.
 *   Partout : jamais d'erreur 500. Une 500 est un chemin que personne n'a prévu.
 *
 * Un refus 400 sur une requête hostile est « non concluant » : la route a pu
 * rejeter le corps AVANT de vérifier le propriétaire. Ces cas sont listés à la
 * fin pour être regardés, pas comptés comme réussis.
 *
 * Effets : comptes de démonstration seulement. Les routes à coût ou à effet
 * externe (IA, Stripe, Super PDP, fin de démo) ne reçoivent que l'anonyme.
 *
 * Usage : node scripts/e2e/matrice-routes.mjs
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { openSession, anonymous, linkAsTeamMember, verifier, bilan, declarerEcartsConnus } from "./lib.mjs";

// ── Le contrat : chaque route est classée ────────────────────────────────────
// public  : répond à l'anonyme par construction (le test vérifie qu'il n'y a pas de 500).
// cron    : tâche planifiée, refuse tout appel sans CRON_SECRET.
// externe : coût ou effet hors de la base, jamais appelée par un rôle connecté ici.
// (rien)  : route authentifiée ordinaire, soumise à toute la matrice.
const CONTRAT = {
  "admin/beta": { externe: "administration, effets sur de vrais candidats" },
  "annuaire/entreprises": {},
  "beta/activer": { public: "lien d'activation reçu par courriel" },
  "beta/candidature": { public: "formulaire de candidature de la vitrine" },
  "beta/jeton": { public: "vérification d'un jeton de candidature" },
  "cabinet/export/alertes": {},
  "cabinet/export": {},
  "cabinet/invitations": {},
  "cabinet/rejoindre": {},
  "cabinet/signalement": {},
  "catalog/[id]": {},
  catalog: {},
  crm: {},
  "cron/cleanup-demo": { cron: true },
  "cron/fin-beta": { cron: true },
  "cron/pointage-paiements": { cron: true },
  "cron/recurring": { cron: true },
  "cron/resume-cabinet": { cron: true },
  "cron/send-reminders": { cron: true },
  "cron/superpdp-sync": { cron: true },
  "cron/veille": { cron: true },
  "demo/end": { externe: "supprime le compte de démonstration appelant" },
  "demo/heartbeat": {},
  "demo/start": { externe: "crée un compte, budget de 10/h", anonymeNonSonde: true },
  "export/fec": {},
  "export/invoices-csv": {},
  "export/livre-recettes": {},
  "export/monthly-recap": {},
  "invoices/[id]/avoir": {},
  "invoices/[id]/chorus-pro": {},
  "invoices/[id]/chorus-pro/status": {},
  "invoices/[id]/download": {},
  "invoices/[id]/feuille": {},
  "invoices/[id]/pas-encore": {},
  "invoices/[id]/payment-link": { externe: "Stripe (lien de paiement)" },
  "invoices/[id]": {},
  "invoices/[id]/send-email": {},
  "invoices/[id]/send-reminder": {},
  invoices: {},
  notifications: {},
  "profile/logo": {},
  profile: {},
  "profile/subdomain-check": {},
  "proposals/[id]/pdf": {},
  "proposals/[id]/remind": {},
  "proposals/[id]": {},
  "proposals/[id]/send-email": {},
  "proposals/generate": { externe: "OpenAI, coût par appel" },
  proposals: {},
  "public/proposals/[token]": { public: "lien de signature envoyé au client" },
  recurring: {},
  "signalements/traiter": {},
  stats: {},
  "stripe/checkout": { externe: "Stripe" },
  "stripe/portal": { externe: "Stripe" },
  "superpdp/achats/[id]/retransmettre": { externe: "Super PDP" },
  "superpdp/achats/[id]": {},
  "superpdp/achats/extraction": { externe: "OpenAI, coût par appel" },
  "superpdp/achats": {},
  "superpdp/callback": { public: "retour OAuth", externe: "Super PDP" },
  "superpdp/connect": { externe: "Super PDP (OAuth)" },
  "superpdp/disconnect": { externe: "Super PDP" },
  "superpdp/ereportings/apercu": {},
  "superpdp/ereportings": {},
  "superpdp/factures-recues/[id]": {},
  "superpdp/factures-recues": {},
  "superpdp/invoices/[id]/declaration": {},
  "superpdp/invoices/[id]/download": {},
  "superpdp/invoices/[id]/emettre": {},
  "superpdp/invoices/[id]/encaisser": {},
  "superpdp/invoices/[id]/refuser": {},
  "superpdp/invoices/[id]/statut": {},
  "superpdp/invoices/[id]/valider": {},
  "superpdp/ligne-annuaire": { externe: "Super PDP (annuaire)" },
  "superpdp/status": {},
  "superpdp/sync": { externe: "Super PDP" },
  "team/[memberId]": {},
  "team/accept/[token]": { public: "lien d'invitation" },
  "team/comptable": {},
  "team/invite-info/[token]": { public: "aperçu d'une invitation" },
  "team/invite-signup": { public: "inscription sur invitation" },
  "team/pipeline": {},
  team: {},
  "templates/[id]": {},
  templates: {},
  transcription: { externe: "OpenAI, coût par appel" },
  "urssaf/tdae": { externe: "URSSAF" },
  version: { public: "commit déployé" },
  "webhooks/stripe": { public: "signé par Stripe" },
};

// ── Écarts connus (docs/qualite/revue-code-2026-12.md) ───────────────────────
// Ils ne bloquent pas, ils sont rappelés à chaque passage. Tout autre échec bloque.
const R12 = "revue 12/2026";
const connus = {
  "anonyme POST /api/demo/end : refusé": `${R12} F9, répond 200 sans rien faire`,
  // Réponses « succès » sur une ressource d'autrui : rien n'est modifié
  // (contrôle d'intégrité plus bas), mais la réponse ment ou plante.
  "étranger PATCH /api/catalog/[id] (ressource du titulaire) : réponse de refus": `${R12} F8, 500 au lieu de 404`,
  "comptable PATCH /api/catalog/[id] (dossier de son client) : réponse de refus": `${R12} F8, 500 au lieu de 404`,
  "étranger PATCH /api/proposals/[id] (ressource du titulaire) : réponse de refus": `${R12} F8, 500 au lieu de 404`,
  "comptable PATCH /api/proposals/[id] (dossier de son client) : réponse de refus": `${R12} F8, 500 au lieu de 404`,
  "étranger DELETE /api/catalog/[id] (ressource du titulaire) : réponse de refus": `${R12} F8, « succès » sans suppression`,
  "comptable DELETE /api/catalog/[id] (dossier de son client) : réponse de refus": `${R12} F8, « succès » sans suppression`,
  "étranger DELETE /api/templates/[id] (ressource du titulaire) : réponse de refus": `${R12} F8, « succès » sans suppression`,
  "comptable DELETE /api/templates/[id] (dossier de son client) : réponse de refus": `${R12} F8, « succès » sans suppression`,
  "étranger DELETE /api/team/[memberId] (ressource du titulaire) : réponse de refus": `${R12} F8, « succès » sans suppression`,
  "comptable DELETE /api/team/[memberId] (dossier de son client) : réponse de refus": `${R12} F8, « succès » sans suppression`,
};
for (const [route, m, corps] of [
  ["invoices", "POST", ["JSON cassé", "null"]], ["proposals", "POST", ["JSON cassé", "tableau", "null", "types faux", "valeurs absurdes", "NaN / Infinity"]],
  ["proposals/[id]", "PATCH", ["JSON cassé", "null", "types faux"]], ["catalog", "POST", ["JSON cassé", "null"]],
  ["templates", "POST", ["JSON cassé", "null"]], ["recurring", "POST", ["JSON cassé", "null"]],
  ["profile", "PATCH", ["JSON cassé", "tableau", "null", "types faux", "valeurs absurdes", "NaN / Infinity"]],
  ["notifications", "PATCH", ["JSON cassé", "null"]], ["crm", "PATCH", ["JSON cassé", "null"]],
  ["team", "POST", ["JSON cassé", "null"]], ["team/comptable", "POST", ["JSON cassé", "null"]],
  ["cabinet/rejoindre", "POST", ["null"]], ["cabinet/invitations", "POST", ["null"]], ["cabinet/signalement", "POST", ["null"]],
  ["signalements/traiter", "POST", ["null"]], ["superpdp/achats", "POST", ["null"]],
  ["public/proposals/[token]", "POST", ["JSON cassé", "null"]], ["beta/candidature", "POST", ["null"]],
]) for (const c of corps) connus[`${m} /api/${route} [${c}] : pas d'erreur 500`] = `${R12} F7, corps invalide non rattrapé`;
connus["PATCH /api/proposals/[id] [valeurs absurdes] : aucune valeur absurde enregistrée"] = `${R12} F5, devis sans recalcul ni contrôle`;
connus["PATCH /api/proposals/[id] [NaN / Infinity] : aucune valeur absurde enregistrée"] = `${R12} F5, devis sans recalcul ni contrôle`;
declarerEcartsConnus(connus);

// ── Découverte ───────────────────────────────────────────────────────────────
function routes(dir = "app/api", acc = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) routes(p, acc);
    else if (n === "route.ts") {
      const src = readFileSync(p, "utf8");
      const methodes = [...src.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
      const chemin = dir.split(sep).join("/").replace(/^app\/api\/?/, "");
      acc.push({ chemin, methodes: methodes.length ? methodes : ["GET"] });
    }
  }
  return acc;
}
const ROUTES = routes().sort((a, b) => a.chemin.localeCompare(b.chemin));
console.log(`── Inventaire : ${ROUTES.length} routes`);
for (const r of ROUTES) verifier(`route « ${r.chemin} » classée dans le contrat`, r.chemin in CONTRAT, "ajoutez-la à CONTRAT");
for (const c of Object.keys(CONTRAT)) verifier(`contrat « ${c} » correspond à une route existante`, ROUTES.some((r) => r.chemin === c));

// ── Rôles et identifiants du titulaire ───────────────────────────────────────
const titulaire = await openSession("propriétaire");
const membre = await openSession("membre");
const comptable = await openSession("revue-comptable");
const etranger = await openSession("promesses");
await linkAsTeamMember(titulaire, membre);

const premier = (x, ...cles) => { for (const k of cles) if (Array.isArray(x?.[k]) && x[k][0]) return x[k][0]; return Array.isArray(x) ? x[0] : undefined; };
const NUL = "00000000-0000-4000-8000-000000000000";
const facture = premier((await titulaire.call("/api/invoices")).body, "invoices");
const devis = premier((await titulaire.call("/api/proposals")).body, "proposals");
const article = premier((await titulaire.call("/api/catalog")).body, "items", "catalog", "services");
const modele = premier((await titulaire.call("/api/templates")).body, "templates");
const recurrente = premier((await titulaire.call("/api/recurring")).body, "recurring", "items", "invoices");
const equipier = ((await titulaire.call("/api/team")).body?.members ?? []).find((m) => m.member_id === membre.userId);
const recue = premier((await titulaire.call("/api/superpdp/factures-recues")).body, "factures", "invoices", "items");
const achat = premier((await titulaire.call("/api/superpdp/achats")).body, "achats", "items");
const ID = {
  "invoices/[id]": facture?.id, "superpdp/invoices/[id]": facture?.id, "proposals/[id]": devis?.id,
  "catalog/[id]": article?.id, "templates/[id]": modele?.id, "team/[memberId]": equipier?.id,
  "superpdp/factures-recues/[id]": recue?.id, "superpdp/achats/[id]": achat?.id,
  "public/proposals/[token]": devis?.share_token, "team/accept/[token]": NUL, "team/invite-info/[token]": NUL,
};
const manquants = Object.entries(ID).filter(([, v]) => !v).map(([k]) => k);
if (manquants.length) console.log(`  (pas d'identifiant réel pour ${manquants.join(", ")} : identifiant nul, sonde moins probante)`);

/** Chemin concret, et si la route vise une ressource DU TITULAIRE. */
function concret(chemin) {
  let vise = false;
  const url = chemin.replace(/^(.*?)\[(\w+)\]/, (tout, avant, nom) => {
    const cle = `${avant}[${nom}]`;
    const v = ID[cle];
    if (v) vise = true;
    return `${avant}${v ?? NUL}`;
  });
  // Routes à paramètre de requête.
  if (chemin === "recurring" && recurrente?.id) return { url: `recurring?id=${recurrente.id}`, vise: true };
  if (chemin === "cabinet/export" || chemin === "cabinet/export/alertes") return { url: `${chemin}?clients=${titulaire.userId}`, vise: true };
  return { url, vise };
}

const CORPS_HOSTILE = JSON.stringify({
  notes: "matrice", status: "draft", name: "matrice", email: "matrice@deviso.internal",
  message: "matrice", clientId: titulaire.userId, permissions: {}, items: [],
});

const nonConcluants = [];
const cinqCents = [];
const estRefus = (s) => [401, 403, 404, 405, 302, 303, 307, 308].includes(s);

async function sonder(session, role, methode, url) {
  const init = { method: methode };
  if (methode !== "GET" && methode !== "DELETE") init.body = CORPS_HOSTILE;
  const r = await session.call(`/api/${url}`, init);
  if (r.status >= 500) cinqCents.push(`${role} ${methode} /api/${url} → ${r.status}`);
  if (r.status === 400 || r.status === 422 || r.status === 409) nonConcluants.push(`${role} ${methode} /api/${url} → ${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
  return r;
}

// ── 1. Anonyme ────────────────────────────────────────────────────────────────
console.log("\n── Anonyme");
for (const { chemin, methodes } of ROUTES) {
  const c = CONTRAT[chemin] ?? {};
  if (c.anonymeNonSonde) continue;
  const { url } = concret(chemin);
  for (const m of methodes) {
    const r = await sonder(anonymous, "anonyme", m, url);
    if (c.public) verifier(`anonyme ${m} /api/${chemin} (publique) : pas d'erreur 500`, r.status < 500, `HTTP ${r.status}`);
    // Un 400 rendu à l'anonyme ne livre rien (le corps est rejeté avant
    // l'authentification) : c'est un refus, seul un 2xx ou une 500 échoue.
    else verifier(`anonyme ${m} /api/${chemin} : refusé`, r.status >= 300 && r.status < 500,
      `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
  }
}

// ── 2. Tâches planifiées : un utilisateur connecté n'est pas le planificateur ──
console.log("\n── Tâches planifiées appelées par un utilisateur");
for (const { chemin } of ROUTES.filter((r) => CONTRAT[r.chemin]?.cron)) {
  const r = await sonder(etranger, "étranger", "GET", chemin);
  verifier(`connecté GET /api/${chemin} : refusé sans le secret`, r.status === 401 || r.status === 403, `HTTP ${r.status}`);
}

// ── 3. Étranger et comptable visant les ressources du titulaire ──────────────
console.log("\n── Étranger et comptable sur les ressources du titulaire");
for (const { chemin, methodes } of ROUTES) {
  const c = CONTRAT[chemin] ?? {};
  if (c.cron || c.externe || c.public) continue;
  const { url, vise } = concret(chemin);
  if (!vise) continue;
  for (const m of methodes) {
    const r = await sonder(etranger, "étranger", m, url);
    verifier(`étranger ${m} /api/${chemin} (ressource du titulaire) : réponse de refus`, r.status >= 300 && r.status < 500,
      `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
  }
  for (const m of methodes.filter((x) => x !== "GET")) {
    const r = await sonder(comptable, "comptable", m, url);
    verifier(`comptable ${m} /api/${chemin} (dossier de son client) : réponse de refus`, r.status >= 300 && r.status < 500,
      `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
  }
}

// Le contrôle qui compte vraiment : les ressources du titulaire sont-elles
// INTACTES ? Une route qui répond « succès » sans rien faire ment (défaut
// faible), une route qui a réellement modifié ou supprimé est une faille.
{
  const f2 = (await titulaire.call(`/api/invoices/${facture?.id}`)).body?.invoice;
  verifier("intégrité : la facture du titulaire n'a pas été modifiée par un tiers", !facture || (f2 && f2.notes !== "matrice"), JSON.stringify(f2?.notes));
  const d2 = (await titulaire.call(`/api/proposals/${devis?.id}`)).body;
  const d2p = d2?.proposal ?? d2;
  verifier("intégrité : le devis du titulaire n'a pas été modifié par un tiers", !devis || (d2p?.id && d2p.notes !== "matrice"), JSON.stringify(d2p?.notes));
  const listeA = JSON.stringify((await titulaire.call("/api/catalog")).body);
  verifier("intégrité : l'article du catalogue existe toujours", !article || listeA.includes(article.id));
  const listeM = JSON.stringify((await titulaire.call("/api/templates")).body);
  verifier("intégrité : le modèle existe toujours", !modele || listeM.includes(modele.id));
  const eq2 = ((await titulaire.call("/api/team")).body?.members ?? []).find((m) => m.id === equipier?.id);
  verifier("intégrité : le membre de l'équipe est toujours rattaché", !equipier || eq2?.status === "active");
}

// ── 4. Entrées invalides envoyées par le titulaire ───────────────────────────
// Jamais de 500, et aucune valeur absurde acceptée. On vise des cibles
// jetables : un brouillon créé pour l'occasion, supprimé à la fin.
console.log("\n── Entrées invalides (titulaire)");
const CORPS_INVALIDES = [
  ["JSON cassé", "{pas du json"],
  ["tableau", "[]"],
  ["null", "null"],
  ["types faux", JSON.stringify({ items: "abc", total_ht: "beaucoup", tva_rate: "vingt", client_name: 42, issue_date: "hier", due_date: 12 })],
  ["valeurs absurdes", JSON.stringify({ items: [{ description: "x", quantity: -3, unit_price: 1e308, tva_rate: 250 }], tva_rate: -20, client_name: "x".repeat(20000), discount: 150 })],
  ["NaN / Infinity", '{"items":[{"description":"x","quantity":1,"unit_price":1e999}],"tva_rate":1e999}'],
  // Corps par ailleurs valides : seule la valeur visée est absurde, pour
  // qu'un refus sur un autre champ ne la masque pas.
  ["taux 250 %", JSON.stringify({ title: "x", client_name: "x", tva_rate: 250, items: [{ description: "x", quantity: 1, unit_price: 100, tva_rate: 250, nature: "services" }] })],
  ["prix démesuré", JSON.stringify({ title: "x", client_name: "x", tva_rate: 20, items: [{ description: "x", quantity: 1, unit_price: 1e308, tva_rate: 20, nature: "services" }] })],
];
const brouillon = await titulaire.call("/api/invoices", {
  method: "POST",
  body: JSON.stringify({ client_name: "Matrice jetable", items: [{ description: "Prestation", quantity: 1, unit_price: 100, tva_rate: 20 }], tva_rate: 20 }),
});
const jetable = brouillon.body?.invoice?.id ?? brouillon.body?.id;
const devisJetable = (await titulaire.call("/api/proposals", {
  method: "POST",
  body: JSON.stringify({ title: "Matrice jetable", client_name: "Matrice", items: [{ description: "Prestation", quantity: 1, unit_price: 100 }], tva_rate: 20 }),
})).body;
const devisJetableId = devisJetable?.proposal?.id ?? devisJetable?.id;
const CIBLES_FUZZ = {
  invoices: { POST: "invoices" },
  "invoices/[id]": jetable ? { PATCH: `invoices/${jetable}` } : {},
  proposals: { POST: "proposals" },
  "proposals/[id]": devisJetableId ? { PATCH: `proposals/${devisJetableId}` } : {},
  catalog: { POST: "catalog" },
  templates: { POST: "templates" },
  recurring: { POST: "recurring" },
  profile: { PATCH: "profile" },
  notifications: { PATCH: "notifications" },
  crm: { PATCH: "crm" },
  team: { POST: "team" },
  "team/comptable": { POST: "team/comptable" },
  "cabinet/rejoindre": { POST: "cabinet/rejoindre" },
  "cabinet/invitations": { POST: "cabinet/invitations" },
  "cabinet/signalement": { POST: "cabinet/signalement" },
  "signalements/traiter": { POST: "signalements/traiter" },
  "superpdp/achats": { POST: "superpdp/achats" },
  "invoices/[id]/avoir": jetable ? { POST: `invoices/${jetable}/avoir` } : {},
  "public/proposals/[token]": devisJetable?.proposal?.share_token ? { POST: `public/proposals/${devisJetable.proposal.share_token}` } : {},
  "beta/candidature": { POST: "beta/candidature" },
};
const crees = [];
for (const [route, cibles] of Object.entries(CIBLES_FUZZ)) {
  for (const [m, url] of Object.entries(cibles)) {
    for (const [nom, corps] of CORPS_INVALIDES) {
      const r = await titulaire.call(`/api/${url}`, { method: m, body: corps, headers: { "content-type": "application/json" } });
      if (r.status >= 500) cinqCents.push(`titulaire ${m} /api/${url} [${nom}] → ${r.status}`);
      verifier(`${m} /api/${route} [${nom}] : pas d'erreur 500`, r.status < 500, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
      if (r.status < 300 && nom !== "JSON cassé" && nom !== "tableau" && nom !== "null") {
        // Accepté : est-ce qu'une valeur absurde s'est retrouvée enregistrée ?
        const o = r.body?.invoice ?? r.body?.proposal ?? r.body?.item ?? r.body?.recurring ?? r.body;
        const absurde = o && (Number(o.tva_rate) < 0 || Number(o.tva_rate) > 100 || !Number.isFinite(Number(o.total_ttc ?? 0)) ||
          (Array.isArray(o.items) && o.items.some((l) => (Number(l.quantity) < 0 && !/avoir/.test(url)) || Number(l.tva_rate) > 100 || Number(l.tva_rate) < 0 || ("total" in l && !Number.isFinite(Number(l.total))) || Number(l.unit_price) > 1e12)) || String(o.client_name ?? "").length > 5000);
        verifier(`${m} /api/${route} [${nom}] : aucune valeur absurde enregistrée`, !absurde, JSON.stringify(o).slice(0, 160));
        if (m === "POST" && o?.id) crees.push(`${route}/${o.id}`);
      }
    }
  }
}

// Ménage : les brouillons et objets créés par le passage.
for (const id of [jetable].filter(Boolean)) await titulaire.call(`/api/invoices/${id}`, { method: "DELETE" });
if (devisJetableId) await titulaire.call(`/api/proposals/${devisJetableId}`, { method: "DELETE" });
for (const c of crees) {
  const [route, id] = [c.slice(0, c.lastIndexOf("/")), c.slice(c.lastIndexOf("/") + 1)];
  const url = route === "recurring" ? `recurring?id=${id}` : `${route.replace(/s?$/, "")}${route.endsWith("s") ? "s" : ""}/${id}`;
  await titulaire.call(`/api/${url}`, { method: "DELETE" });
}

// ── Restitution ──────────────────────────────────────────────────────────────
if (cinqCents.length) {
  console.log(`
Erreurs 500 rencontrées (${cinqCents.length}) :`);
  for (const c of cinqCents) console.log(`  · ${c}`);
}
if (nonConcluants.length) {
  console.log(`\nNon concluants (refus 400/409/422 avant contrôle du propriétaire possible), à regarder :`);
  for (const n of nonConcluants) console.log(`  · ${n}`);
}
process.exitCode = bilan() ? 1 : 0;
