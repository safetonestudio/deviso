/**
 * Aucun nom de fichier choisi par l'appelant dans un chemin de stockage.
 *
 * Le nom d'un fichier téléversé est un texte libre. Les routes écrivent dans le
 * stockage avec la clé de service : le chemin doit donc être entièrement formé
 * par le serveur (identifiant de l'utilisateur, extension tirée du type vérifié).
 *
 * Découverte automatique : toute route de `app/api` qui lit un formulaire ou qui
 * écrit dans le stockage est regardée, sans liste à tenir.
 */
import { readFileSync, globSync } from "node:fs";

const sansCommentaires = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

export function fautes(source) {
  const s = sansCommentaires(source);
  if (!/\.storage\b/.test(s)) return [];
  return [...s.matchAll(/\b(?:file|fichier|f|upload|image|logo|doc|piece)\??\.name\b/g)].map((m) => m[0]);
}

// Contre-épreuves : le contrôle doit voir la faute, et ne voir qu'elle.
const faute = 'const ext = file.name.split(".").pop(); admin.storage.from("a").upload(`l/${id}.${ext}`, b)';
const sain = 'const ext = EXT.get(file.type); admin.storage.from("a").upload(`l/${id}.${ext}`, b)';
if (fautes(faute).length !== 1 || fautes(sain).length !== 0) {
  console.error("check:chemins, contre-épreuve en échec : le contrôle ne voit plus la faute.");
  process.exit(1);
}

const fichiers = [...globSync("app/api/**/route.ts"), ...globSync("lib/**/*.ts")];
const vus = fichiers.filter((f) => /\.storage\b/.test(readFileSync(f, "utf8")));
if (!vus.length) { console.error("check:chemins, aucun fichier de stockage trouvé : rien n'a été vérifié."); process.exit(1); }
const erreurs = vus.flatMap((f) => fautes(readFileSync(f, "utf8")).map((x) => `${f} : ${x}`));
if (erreurs.length) { console.error("check:chemins, nom de fichier de l'appelant près d'un chemin de stockage :\n  " + erreurs.join("\n  ")); process.exit(1); }
console.log(`check:chemins, ${vus.length} fichier(s) de stockage, aucun nom venu de l'appelant.`);
