import { readFileSync } from "node:fs";
/**
 * Cycle de vie d'une session de démonstration.
 *
 * Ce que ce script cherche à mettre en défaut, dans l'ordre d'importance :
 *
 * 1. **Un compte de démo survit à la sortie.** C'était le défaut constaté :
 *    la purge ne se déclenchait qu'au lancement d'une *nouvelle* démo, donc le
 *    ménage était proportionnel au trafic. Sans visiteur, les comptes restaient.
 * 2. **Le mécanisme est trop agressif.** Symétrique et bien plus grave
 *    commercialement : une session vivante supprimée sous les pieds d'un
 *    prospect. Un test qui ne vérifierait que la suppression laisserait passer
 *    ce cas, il faut prouver les deux sens.
 * 3. **Un vrai compte peut être supprimé par ces routes.** Elles s'exécutent
 *    avec la clé de service, qui ignore les politiques RLS.
 *
 * Usage : node scripts/e2e/demo.mjs
 */

import { openSession, anonymous, verifier, bilan, BASE } from "./lib.mjs";

const jsonDe = (r) => (typeof r.body === "object" && r.body !== null ? r.body : {});

console.log("── Refus attendus ───────────────────────────────────────────");

for (const chemin of ["/api/demo/end", "/api/demo/heartbeat"]) {
  const anon = await anonymous.call(chemin, { method: "POST" });
  const attendu = chemin === "/api/demo/end" ? [200] : [401];
  verifier(
    `${chemin}, sans session : ${attendu.join("/")}`,
    attendu.includes(anon.status),
    `HTTP ${anon.status}, /end répond 200 volontairement : rien à supprimer, ` +
      `et un double clic sur « Quitter » ne doit pas afficher d'erreur`
  );
}

console.log("");
console.log("── Une session vivante n'est pas supprimée ──────────────────");

const vivante = await openSession("demo-vivante");

const battement = await vivante.call("/api/demo/heartbeat", { method: "POST" });
verifier(
  "le battement de cœur est accepté et reconnaît une démo",
  battement.status === 200 && jsonDe(battement).demo === true,
  `HTTP ${battement.status} ${JSON.stringify(battement.body).slice(0, 140)}`
);

// Le battement déclenche la purge : c'est justement le moment où une session
// vivante pourrait se supprimer elle-même par erreur.
const apresPurge = await vivante.call("/api/profile");
verifier(
  "la session survit à la purge qu'elle vient de déclencher",
  apresPurge.status === 200,
  `HTTP ${apresPurge.status}, un 401 signifierait que la démo se coupe elle-même`
);

const purge = jsonDe(battement).purge;
verifier(
  "la purge s'exécute depuis le battement, sans échec",
  purge && purge.errors === 0,
  `${JSON.stringify(purge)}, c'est ce qui rend le ménage proportionnel aux ` +
    `sessions actives et non aux démos créées`
);

console.log("");
console.log("── Le raccordement Super PDP fictif reste intact ─────────────");

// 18/10/2026 : la route de statut (carte du profil) et d autres routes sans
// garde appelaient la plateforme de PRODUCTION avec le jeton fictif de la demo.
// invalid_grant ecrivait session_status = "error" : la demo affichait
// « Non raccorde » et « Transmission impossible ». On rejoue une visite.
const sync = await vivante.call("/api/superpdp/sync", { method: "POST", body: JSON.stringify({ explicite: true }) });
verifier(
  "la synchronisation d une demo repond sans erreur",
  sync.status === 200 && [undefined, "trop_recent"].includes(jsonDe(sync).raison),
  `HTTP ${sync.status} ${JSON.stringify(sync.body).slice(0, 160)}`
);
const statutPdp = await vivante.call("/api/superpdp/status");
const st = jsonDe(statutPdp);
verifier(
  "le raccordement fictif reste verifie apres statut et synchronisation",
  statutPdp.status === 200 && st.connected === true && st.status === "verified",
  `HTTP ${statutPdp.status} connected=${st.connected} status=${st.status}`
);
verifier(
  "aucune erreur de plateforme n est inscrite sur la demo",
  st.lastError === null,
  `lastError=${JSON.stringify(st.lastError)}`
);
verifier(
  "la demo est joignable (ligne d annuaire fictive en service)",
  st.ligne?.etat === "joignable",
  `ligne=${JSON.stringify(st.ligne)}, sinon le profil affiche « Raccorde, mais pas encore joignable »`
);

console.log("");
console.log("── L equipe de demonstration est visible dans la vue pipeline ──");

// 18/10/2026 : les membres n existaient que comme invitations acceptees, sans
// compte. La vue pipeline agrege par compte (member_id) : elle ne montrait que
// la proprietaire. Si la session « demo-vivante » a plus de dix minutes, ce
// controle prouve aussi que la purge epargne les membres d une demo vivante.
const pipe = await vivante.call("/api/team/pipeline");
const equipe = jsonDe(pipe).team ?? [];
const noms = equipe.map((m) => m.name);
verifier(
  "la vue pipeline montre la proprietaire et ses deux membres",
  pipe.status === 200 && equipe.length >= 3 && ["Thomas Petit", "Emma Bernard"].every((n) => noms.includes(n)),
  `HTTP ${pipe.status} noms=${JSON.stringify(noms)}`
);
const emma = equipe.find((m) => m.name === "Emma Bernard");
const thomas = equipe.find((m) => m.name === "Thomas Petit");
verifier(
  "les membres portent leurs devis (Emma : 2 envoyes, Thomas : 1 brouillon)",
  emma?.stats?.proposals_sent === 2 && thomas?.stats?.proposals_draft === 1,
  `Emma=${JSON.stringify(emma?.stats)} Thomas=${JSON.stringify(thomas?.stats)}`
);

console.log("");
console.log("── La sortie explicite supprime vraiment le compte ──────────");

const sortante = await openSession("demo-sortante");

// Fraicheur des donnees : /api/demo/start passe ses factures dans la verification
// avant transmission de l app et renvoie les ecarts. « demo-sortante » est recreee
// a chaque execution (le test la supprime), donc ces ecarts sont ceux du code en
// ligne. 18/10/2026 : adresses en une ligne, 16 « Transmission impossible ».
const cacheSessions = JSON.parse(readFileSync(new URL("./.sessions.json", import.meta.url), "utf8"));
const ecarts = cacheSessions["demo-sortante"]?.ecartsDemo;
verifier(
  "les donnees de la demo respectent les regles de transmission actuelles",
  Array.isArray(ecarts) && ecarts.length === 0,
  Array.isArray(ecarts) ? ecarts.slice(0, 3).join(" | ") : "ecartsDemo absent de la reponse (route pas a jour ?)"
);
// Une démo à jour (07/12/2026) : ce que voit le prospect qui vient d'arriver,
// lu par les routes de l'application sur le compte tout juste créé. La logique
// est rejouée jour par jour dans test:demo-jeu ; ici, on vérifie qu'elle est
// bien celle qui tourne en ligne.
const aujourdhui = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
const listeFactures = jsonDe(await sortante.call("/api/invoices")).invoices ?? [];
const emises = listeFactures.filter((f) => ["sent", "paid"].includes(f.status));
const enRetard = emises.filter((f) => f.status === "sent" && f.due_date < aujourdhui);
verifier(
  "la démo montre entre 1 et 3 factures en retard",
  enRetard.length >= 1 && enRetard.length <= 3,
  `${enRetard.length} en retard sur ${listeFactures.length} factures`
);
const datesFutures = listeFactures.filter((f) => f.issue_date > aujourdhui || (f.status === "paid" && f.paid_at > aujourdhui));
verifier("aucune facture émise ou encaissée dans le futur", datesFutures.length === 0,
  datesFutures.map((f) => `${f.invoice_number} ${f.issue_date}`).join(", "));
const horsAnnee = emises.filter((f) => !/^(AC-)?\d{4}-\d{3}$/.test(f.invoice_number ?? "") || !String(f.invoice_number).includes(`${f.issue_date.slice(0, 4)}-`));
verifier("chaque numéro est au format de l'application et de l'année de sa facture", emises.length > 0 && horsAnnee.length === 0,
  horsAnnee.map((f) => `${f.invoice_number} émise le ${f.issue_date}`).slice(0, 4).join(", "));
const nonTransmises = emises.filter((f) => !f.superpdp_invoice_id && !f.chorus_pro_ref);
verifier("aucun arriéré « À transmettre » à la Plateforme Agréée", nonTransmises.length === 0,
  `${nonTransmises.length} facture(s) émise(s) jamais transmise(s)`);

const avant = await sortante.call("/api/profile");
verifier("la démo est bien vivante avant la sortie", avant.status === 200, `HTTP ${avant.status}`);

const fin = await sortante.call("/api/demo/end", { method: "POST" });
verifier(
  "/api/demo/end confirme la suppression",
  fin.status === 200 && jsonDe(fin).ended === true,
  `HTTP ${fin.status} ${JSON.stringify(fin.body).slice(0, 140)}`
);
verifier(
  "la sortie supprime aussi les deux comptes membres de la demo",
  jsonDe(fin).membres === 2,
  `membres=${jsonDe(fin).membres}, des comptes orphelins resteraient sinon`
);

// Le point qui compte : le compte doit avoir disparu côté serveur, pas
// seulement côté navigateur. Une déconnexion sans suppression donnerait
// exactement le même écran à l'utilisateur.
const apres = await sortante.call("/api/profile");
verifier(
  "le compte n'existe plus après la sortie",
  apres.status === 401 || apres.status === 404,
  `HTTP ${apres.status}, un 200 signifierait que « Quitter la démo » ne fait ` +
    `que déconnecter, en laissant le compte factice en base`
);

const reFin = await sortante.call("/api/demo/end", { method: "POST" });
verifier(
  "un second appel ne casse rien (double clic sur le bouton)",
  reFin.status === 200,
  `HTTP ${reFin.status}`
);

console.log("");
console.log("── Non couvert par ce script ────────────────────────────────");
console.log("  · la suppression par inactivité (10 min de silence) : le script");
console.log("    devrait attendre 10 minutes réelles. Règle de décision vérifiée");
console.log("    séparément en SQL, sur les deux côtés de la limite.");
console.log("  · le battement envoyé par le navigateur lui-même : ici on appelle");
console.log("    la route directement. Le câblage du composant reste à voir à l'œil.");
console.log(`  · base testée : ${BASE}`);
console.log("");

process.exit(bilan() > 0 ? 1 : 0);
