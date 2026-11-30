/**
 * Chaque champ qu'une route accepte existe-t-il dans la table qu'elle écrit ?
 *
 * Pourquoi (revue du 01/12/2026). La liste blanche de création de facture
 * contenait `title`, une colonne qui n'existe pas dans `invoices` : tout corps
 * qui la portait finissait en erreur 500, et personne ne l'avait vu parce que
 * l'écran ne l'envoie pas. L'inverse est pire : une colonne renommée en base et
 * oubliée dans la liste, et le champ est ignoré EN SILENCE, l'utilisateur croit
 * avoir enregistré. Les deux se voient en confrontant les listes au schéma réel.
 *
 * Le schéma est lu dans la description OpenAPI de PostgREST (noms de colonnes
 * seulement, jamais une ligne). Les listes sont trouvées par leur nom ; une
 * route qui filtre un corps sans liste déclarée ici n'est pas couverte, d'où la
 * table LISTES à tenir à jour (et le contrôle qui exige qu'elle désigne des
 * listes existantes).
 *
 * Contre-épreuve intégrée : une liste fabriquée avec une colonne inventée doit
 * être signalée.
 *
 * Usage : node scripts/check-listes-blanches.mjs
 */
import { readFileSync } from "node:fs";
import { secret } from "./e2e/lib.mjs";

const LISTES = [
  { fichier: "app/api/invoices/route.ts", nom: "CHAMPS_FACTURE", table: "invoices" },
  { fichier: "app/api/invoices/[id]/route.ts", nom: "ALLOWED", table: "invoices" },
  { fichier: "app/api/invoices/[id]/route.ts", nom: "CHAMPS_CONTENU", table: "invoices" },
  { fichier: "app/api/proposals/[id]/route.ts", nom: "MODIFIABLES", table: "proposals" },
  { fichier: "app/api/profile/route.ts", nom: "allowed", table: "profiles" },
  { fichier: "app/api/catalog/[id]/route.ts", nom: "allowed", table: "service_catalog" },
];

const SUPA = "https://mjhsafxzbufpughtxhnw.supabase.co";
const cle = secret("SUPABASE_SERVICE_ROLE_KEY");
const schema = await (await fetch(`${SUPA}/rest/v1/`, {
  headers: { apikey: cle, authorization: `Bearer ${cle}`, accept: "application/openapi+json" },
})).json();
const colonnes = (t) => new Set(Object.keys(schema.definitions?.[t]?.properties ?? {}));

let echecs = 0;
const ok = (m) => console.log(`  ok   ${m}`);
const ko = (m) => { console.log(`ÉCHEC  ${m}`); echecs++; };

function extraire(src, nom) {
  const m = src.match(new RegExp(`const ${nom}\\s*=\\s*(?:new Set\\()?\\[([\\s\\S]*?)\\]`));
  if (!m) return null;
  // Les commentaires de la liste ne sont pas des champs.
  const corps = m[1].replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...corps.matchAll(/"([a-z0-9_]+)"/g)].map((x) => x[1]);
}

function controler(intitule, champs, table, muet = false) {
  const cols = colonnes(table);
  if (muet) return champs.filter((c) => !cols.has(c)).length;
  if (cols.size === 0) return ko(`${intitule} : table « ${table} » absente du schéma`);
  const absents = champs.filter((c) => !cols.has(c));
  if (absents.length) ko(`${intitule} : ${absents.join(", ")} n'existe(nt) pas dans « ${table} »`);
  else ok(`${intitule} : ${champs.length} champs, tous colonnes de « ${table} »`);
  return absents.length;
}

for (const { fichier, nom, table } of LISTES) {
  const champs = extraire(readFileSync(fichier, "utf8"), nom);
  if (!champs) { ko(`${fichier} : liste « ${nom} » introuvable (renommée ? mettez LISTES à jour)`); continue; }
  controler(`${fichier} ${nom}`, champs, table);
}

// Contre-épreuve : une colonne inventée doit être prise.
{
  const pris = controler("", ["client_name", "colonne_qui_n_existe_pas"], "invoices", true) > 0;
  pris ? ok("contre-épreuve : une colonne inventée est signalée") : ko("contre-épreuve : la colonne inventée n'est PAS signalée");
}

console.log(echecs ? `\n${echecs} échec(s)` : "\ncheck:listes-blanches, tout passe");
process.exitCode = echecs ? 1 : 0;
