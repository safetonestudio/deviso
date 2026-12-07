/**
 * Jeu de demonstration du cockpit cabinet (rendez-vous avec les cabinets).
 *
 * Un cabinet fictif et trois clients, chacun dans un etat different pour que
 * le tri par urgence se voie au premier coup d'oeil :
 *   - Boulangerie Durand   : raccordee, TVA a trois taux, un avoir : VERT
 *   - Studio Lumen         : raccordee, un litige, impayes, inactif : ORANGE
 *   - Ferrand Renovation   : NON raccordee, une facture sans SIREN : ROUGE
 * plus un code d'invitation en attente (« Garage Moreau »).
 *
 * Idempotent : relancer le script remet les dates a jour (tout est relatif a
 * aujourd'hui). A relancer la veille d'un rendez-vous.
 *
 * Securite, verifiee le 01/11/2026 :
 *   - profiles.is_demo = true : estCompteDemo (lib/garde-demo.ts) bloque tout
 *     effet reel (courriel, Chorus Pro, plateforme agreee, Stripe), la synchro
 *     nocturne Super PDP saute ces comptes, le pilotage admin les exclut ;
 *   - le raccordement est fictif (JETON_DEMO, comme la demo publique) ;
 *   - adresses @example.com (domaine reserve, aucun courrier ne peut y arriver)
 *     et NON @deviso.internal, que la purge des demos supprime au bout de 2 h ;
 *   - le script refuse de toucher un compte existant qui ne serait pas l'un
 *     des siens (is_demo absent ou raison sociale differente).
 *
 * Nature biens / prestations (23/11/2026) : chaque ligne porte sa nature
 * (`items[].nature`), la nature de la facture en est DEDUITE comme le fait la
 * route de creation (lib/nature-operation.ts). La boulangerie vend des biens et
 * facture aussi des prestations (buffet servi, location de vaisselle) : ses
 * factures qui melangent les deux sont MIXTES, et ne portent alors aucun statut
 * de plateforme (la plateforme ne traite pas les factures mixtes,
 * lib/superpdp-precontrole.ts). Chaque client a un petit catalogue d'offres
 * avec leur nature.
 *
 * Usage : node scripts/semis-cabinet-demo.mjs   (lit .env.local)
 */
import { createClient } from "@supabase/supabase-js";
import { randomInt } from "node:crypto";
import { appendFileSync } from "node:fs";
import { secret } from "./e2e/lib.mjs";
// Le jeu lui-meme (factures, raccordements fictifs, invitation, signalement,
// journal) est calcule par lib/demo-comptes.ts depuis le 07/12/2026, le meme
// code que le bouton « Remettre a neuf » de /admin. Ce script garde la creation
// des comptes et de leur mot de passe. Node 24 lit le TypeScript directement.
import { CABINET_DEMO as CABINET, DOSSIERS_DEMO as CLIENTS, remettreCabinetDemo } from "../lib/demo-comptes.ts";
const admin = createClient(secret("NEXT_PUBLIC_SUPABASE_URL"), secret("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { autoRefreshToken: false, persistSession: false },
});

/**
 * Mot de passe aleatoire conforme a la politique Supabase du projet (au moins
 * une minuscule, une majuscule et un chiffre, sinon 422 weak_password).
 */
function motDePasseFort(longueur = 16) {
  const MIN = "abcdefghjkmnpqrstuvwxyz", MAJ = "ABCDEFGHJKMNPQRSTUVWXYZ", CHI = "23456789";
  const tous = MIN + MAJ + CHI;
  const car = [MIN, MAJ, CHI].map((a) => a[randomInt(a.length)]);
  while (car.length < longueur) car.push(tous[randomInt(tous.length)]);
  for (let i = car.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [car[i], car[j]] = [car[j], car[i]];
  }
  return car.join("");
}

// -- Comptes ------------------------------------------------------------------
async function trouverUtilisateur(email) {
  for (let page = 1; page < 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const u = data.users.find((x) => x.email?.toLowerCase() === email);
    if (u) return u;
    if (data.users.length < 1000) return null;
  }
  return null;
}

async function compte(fiche, motDePasse) {
  let u = await trouverUtilisateur(fiche.email);
  if (u) {
    const { data: p } = await admin.from("profiles").select("is_demo, company_name").eq("id", u.id).maybeSingle();
    if (!p?.is_demo || p.company_name !== fiche.company_name) {
      throw new Error(`${fiche.email} existe deja et n'est pas un compte de ce jeu de demonstration : abandon.`);
    }
    if (motDePasse) {
      const { error } = await admin.auth.admin.updateUserById(u.id, { password: motDePasse });
      if (error) throw error;
    }
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email: fiche.email,
      password: motDePasse ?? motDePasseFort(),
      email_confirm: true,
      user_metadata: { full_name: fiche.full_name },
    });
    if (error) throw error;
    u = data.user;
  }
  const { error } = await admin.from("profiles").upsert({
    id: u.id,
    full_name: fiche.full_name,
    company_name: fiche.company_name,
    siret: fiche.siret,
    address: fiche.address,
    email: fiche.email,
    is_demo: true,
    ...(fiche.tva_periodicite ? { plan: "solo", tva_periodicite: fiche.tva_periodicite, tva_regime: fiche.tva_regime } : {}),
  });
  if (error) throw error;
  return u.id;
}

// -- Execution ------------------------------------------------------------------
let motDePasse = process.env.CABINET_DEMO_PASSWORD;
try { motDePasse = motDePasse ?? secret("CABINET_DEMO_PASSWORD"); } catch { /* premiere execution */ }
let nouveau = false;
if (!motDePasse) {
  motDePasse = motDePasseFort();
  nouveau = true;
}

await compte(CABINET, motDePasse);
if (nouveau) {
  appendFileSync(".env.local", `\n# Compte de demonstration du cockpit cabinet (scripts/semis-cabinet-demo.mjs)\nCABINET_DEMO_EMAIL=${CABINET.email}\nCABINET_DEMO_PASSWORD=${motDePasse}\n`);
}

for (const c of CLIENTS) await compte(c);
const resume = await remettreCabinetDemo(admin);
for (const [nom, n] of Object.entries(resume)) console.log(`  ${nom.padEnd(22)} ${n} factures`);

console.log("");
console.log(`Cabinet : ${CABINET.company_name}, 3 dossiers rattachés, 1 code en attente.`);
console.log(`Connexion : ${CABINET.email}`);
console.log(nouveau ? "Mot de passe genere et ajoute a .env.local (CABINET_DEMO_PASSWORD)." : "Mot de passe inchange (.env.local).");
