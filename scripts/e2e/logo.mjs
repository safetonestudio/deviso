/**
 * Le logo téléversé est rangé sous l'identifiant de l'utilisateur, quel que soit
 * le nom du fichier envoyé, et l'adresse rendue est celle relue dans le profil.
 *
 * Usage : E2E_BASE_URL=http://localhost:3200 node scripts/e2e/logo.mjs
 */
import { BASE, openSession, verifier, bilan } from "./lib.mjs";

const s = await openSession("promesses");
const avant = (await s.call("/api/profile")).body.profile.logo_url ?? null;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function envoyer(nom, type) {
  const fd = new FormData();
  fd.append("file", new Blob([png], { type }), nom);
  const r = await fetch(`${BASE}/api/profile/logo`, { method: "POST", headers: { cookie: s.cookie }, body: fd });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const attendu = (ext) => new RegExp(`/avatars/logos/${s.userId}\\.${ext}(\\?|$)`);

for (const [nom, type, ext] of [["logo.png", "image/png", "png"], ["photo.JPEG", "image/jpeg", "jpg"], ["sans-extension", "image/png", "png"], ["a./autre/dossier.png", "image/png", "png"], ["a./%2e%2e/ailleurs", "image/png", "png"]]) {
  const r = await envoyer(nom, type);
  verifier(`« ${nom} » est rangé sous l'identifiant du compte`, r.status === 200 && attendu(ext).test(r.body?.logo_url ?? ""), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
}
const relu = (await s.call("/api/profile")).body.profile.logo_url;
verifier("le profil relu porte la même adresse", attendu("png").test(relu ?? ""), String(relu));
verifier("le fichier est lisible à cette adresse", (await fetch(relu)).status === 200);
verifier("un type non image est refusé", (await envoyer("x.png", "text/html")).status === 400);
await s.call("/api/profile/logo", { method: "DELETE" });
verifier("le logo retiré n'est plus dans le profil", !(await s.call("/api/profile")).body.profile.logo_url);
if (avant) console.log("   (le compte portait un logo avant le test)");
process.exit(bilan() ? 1 : 0);
