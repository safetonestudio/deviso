/**
 * Accueil et Activité selon le rôle (04/12/2026).
 *
 * Titulaire : Accueil complet (courbe du chiffre d'affaires), Activité
 * accessible, /api/stats répond. Membre : « Mon activité » limitée à ce qu'il
 * a créé (rien ici, donc les états vides), aucun chiffre d'affaires de
 * l'espace, Activité refusée côté serveur (page redirigée, API en 403).
 *
 * Lancer : E2E_BASE_URL=http://localhost:3100 node scripts/e2e/accueil-roles.mjs
 */
import { BASE, openSession, linkAsTeamMember, verifier, bilan } from "./lib.mjs";

const owner = await openSession("accueil-titulaire");
const member = await openSession("accueil-membre");
await linkAsTeamMember(owner, member);

const texte = (html) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
const page = async (s, chemin) => {
  const r = await fetch(`${BASE}${chemin}`, { headers: { cookie: s.cookie }, redirect: "manual" });
  return { status: r.status, lieu: r.headers.get("location"), html: r.status === 200 ? await r.text() : "" };
};

console.log("── Titulaire ──────────────────────────────────────────────────");
const a = await page(owner, "/dashboard");
const ta = texte(a.html);
verifier("Accueil : 200", a.status === 200, String(a.status));
verifier("Accueil : courbe du chiffre d'affaires", ta.includes("Votre chiffre d'affaires depuis le 1er janvier"));
verifier("Accueil : À faire, À venir, Récemment", ["À faire", "À venir", "Récemment"].every((x) => ta.includes(x)));
verifier("Accueil : vouvoiement (aucun « ton », « tes »)", !/\b(Tes devis|ton activité|Crée ton)\b/.test(ta));
const s = await page(owner, "/stats");
const ts = texte(s.html);
verifier("Activité : 200", s.status === 200, `${s.status} ${s.lieu ?? ""}`);
verifier("Activité : les sept blocs", ["L'argent qui entre", "Ce que vos clients vous doivent", "En combien de jours", "Chaque mois, comparé", "Ce que vos clients ont fait", "Qui fait votre chiffre"].every((x) => ts.includes(x)));
for (const p of ["3m", "annee"]) {
  const r = await page(owner, `/stats?periode=${p}`);
  verifier(`Activité, période ${p} : 200`, r.status === 200, String(r.status));
}
const api = await owner.call("/api/stats");
verifier("API Activité : 200 pour le titulaire", api.status === 200, String(api.status));
const corps = api.body;
verifier("API Activité : chiffre d'affaires HT et délais présents", typeof corps.ca_ht === "number" && "moyen" in corps.delais);

console.log("── Membre ─────────────────────────────────────────────────────");
const m = await page(member, "/dashboard");
const tm = texte(m.html);
verifier("Accueil membre : 200", m.status === 200, String(m.status));
verifier("Accueil membre : « Mon activité »", tm.includes("Mon activité"));
verifier("Accueil membre : pas de chiffre d'affaires de l'espace", !tm.includes("Votre chiffre d'affaires depuis le 1er janvier"));
verifier("Accueil membre : états vides (rien créé)", tm.includes("Rien ne vous attend") && tm.includes("Aucun paiement, signature ou ouverture"));
verifier("Accueil membre : pas de lien vers l'Activité", !m.html.includes('href="/stats"'));
const ms = await page(member, "/stats");
verifier("Activité membre : redirigé vers l'Accueil", ms.status >= 300 && ms.status < 400 && (ms.lieu ?? "").includes("/dashboard"), `${ms.status} ${ms.lieu ?? ""}`);
const mapi = await member.call("/api/stats");
verifier("API Activité membre : 403", mapi.status === 403, String(mapi.status));

bilan();
