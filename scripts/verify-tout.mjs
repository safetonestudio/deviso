// Joue TOUS les contrôles de `npm run verify`, sans s'arrêter au premier échec,
// et dit à la fin ce qui est rouge (12/12/2026).
//
// Pourquoi : `verify` enchaîne ses étapes par `&&`. Un seul test périmé
// (test:promises, depuis la refonte de l'Accueil) masquait la quarantaine
// suivante, dont test:veille qui était rouge lui aussi. Personne ne le voyait.
//
// La liste vient de `verify` dans package.json : rien à tenir à jour ici.
//
// Usage : npm run verify:tout [-- --sans test:crons,test:superpdp]
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const etapes = JSON.parse(readFileSync("package.json", "utf8")).scripts.verify
  .split("&&").map((e) => e.trim().replace(/^npm run /, ""));
const i = process.argv.indexOf("--sans");
const sans = i > 0 ? (process.argv[i + 1] ?? "").split(",").filter(Boolean) : [];
const inconnues = sans.filter((s) => !etapes.includes(s));
if (inconnues.length) { console.error(`Étape inconnue : ${inconnues.join(", ")}`); process.exit(2); }

const rouges = [];
for (const e of etapes) {
  if (sans.includes(e)) { console.log(`-      ${e} (écarté)`); continue; }
  const r = spawnSync(`npm run ${e}`, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  console.log(`${r.status === 0 ? "ok    " : "ÉCHEC "} ${e}`);
  if (r.status !== 0) rouges.push({ e, fin: `${r.stdout ?? ""}${r.stderr ?? ""}`.trimEnd().split("\n").slice(-15).join("\n") });
}
for (const { e, fin } of rouges) console.log(`\n── ${e} ──\n${fin}`);
console.log(`\n${etapes.length - sans.length - rouges.length} passés, ${rouges.length} en échec, ${sans.length} écartés sur ${etapes.length}.`);
process.exit(rouges.length ? 1 : 0);
