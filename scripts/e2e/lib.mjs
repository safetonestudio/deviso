/**
 * Socle des traversées de bout en bout.
 *
 * Pourquoi ce fichier existe. Les audits précédents lisaient du code et
 * concluaient « 46 routes protégées », ce qui voulait dire qu'elles refusent un
 * anonyme, jamais qu'elles acceptent le bon utilisateur. Onze routes renvoyaient
 * 404 à tout membre d'équipe et aucun audit ne l'a vu, parce qu'aucun audit
 * n'avait jamais ouvert une session de membre d'équipe.
 *
 * Ce socle rend cette session triviale à obtenir, pour qu'il n'y ait plus
 * d'excuse à ne pas la tester.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";

export const BASE = process.env.E2E_BASE_URL || "https://getdeviso.fr";

/**
 * Les traversées ont besoin de quelques secrets (mots de passe de comptes de
 * test). Ils vivent dans .env.local, qui est ignoré par git : un secret écrit
 * en clair dans un script finirait dans l'historique du dépôt pour toujours.
 * Node ne lit pas .env.local tout seul pour les scripts, alors on le fait ici.
 *
 * ⚠️ Ce lecteur doit se comporter comme celui de Next, sinon une même ligne
 * donne deux valeurs selon qui la lit. Le 14/09/2026, un commentaire de fin de
 * ligne (`CLE=valeur    # à quoi ça sert`) était renvoyé COLLÉ à la valeur :
 * l'application démarrait très bien, dotenv, lui, coupe au `#`, et les
 * traversées, elles, interrogeaient Stripe avec un identifiant suivi d'un
 * commentaire et récoltaient un 404 incompréhensible. Un écart de parseur est
 * pire qu'un parseur absent : il ne se voit que dans la moitié des chemins.
 */
export function secret(nom) {
  if (process.env[nom]) return process.env[nom];
  if (existsSync(".env.local")) {
    for (const ligne of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
      const eq = ligne.indexOf("=");
      if (eq < 1 || ligne.trimStart().startsWith("#")) continue;
      if (ligne.slice(0, eq).trim() !== nom) continue;
      const brut = ligne.slice(eq + 1).trim();
      // Valeur entre guillemets : elle peut contenir un « # », on la rend telle
      // quelle. Sinon, un « # » précédé d'un espace ouvre un commentaire.
      const cite = brut.match(/^(['"])([\s\S]*?)\1/);
      if (cite) return cite[2];
      return brut.split(/\s+#/)[0].trim();
    }
  }
  throw new Error(
    `${nom} est introuvable. Ajoutez-le à .env.local (ignoré par git) ` +
      `ou passez-le en variable d'environnement avant de lancer la traversée.`,
  );
}


const PROJECT_REF = "mjhsafxzbufpughtxhnw";

/**
 * Les comptes de démonstration sont limités à dix par heure et par adresse IP -
 * garde-fou légitime contre l'abus. La suite en consomme deux par exécution et
 * se retrouvait bloquée au bout de cinq lancements. On réutilise donc les
 * sessions tant qu'elles vivent, ce qui rend aussi la suite nettement plus rapide.
 *
 * ⚠️ Budget d'étiquettes. Une étiquette = un compte de démonstration = une unité
 * sur les dix de l'heure. `npm run verify` en utilise huit à froid : crons,
 * demo-sortante, demo-vivante, membre, pdf, promesses, propriétaire, stripe.
 * Il reste donc **deux unités de marge**, et `demo-sortante` en reconsomme une à
 * chaque exécution puisque son test la supprime volontairement.
 *
 * Conséquence pratique : un nouveau script de la suite doit **réutiliser** les
 * étiquettes existantes (« propriétaire » et « membre » couvrent les deux rôles,
 * « promesses » sert d'espace de travail étranger) plutôt qu'en introduire une.
 * En ajouter deux rendrait `verify` impossible à lancer deux fois de suite.
 */
const CACHE = new URL("./.sessions.json", import.meta.url);
const lireCache = () => (existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {});
const ecrireCache = (o) => writeFileSync(CACHE, JSON.stringify(o, null, 2));

/**
 * Le cookie de session attendu par @supabase/ssr : `base64-` suivi du JSON de
 * session encodé. C'est la clé qui permet d'appeler n'importe quelle route
 * authentifiée depuis un script, la recette a coûté du temps à retrouver.
 */
function cookieFor(tokens) {
  const session = {
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  const value = "base64-" + Buffer.from(JSON.stringify(session)).toString("base64");
  return `sb-${PROJECT_REF}-auth-token=${value}`;
}

/** Nouveau couple de jetons à partir du refresh token, ou null si le compte n'existe plus. */
async function renouveler(refreshToken) {
  if (!refreshToken) return null;
  let cle;
  try { cle = secret("NEXT_PUBLIC_SUPABASE_ANON_KEY"); } catch { return null; }
  const r = await fetch(`https://${PROJECT_REF}.supabase.co/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: cle, "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
  }).catch(() => null);
  if (!r || !r.ok) return null;
  const j = await r.json();
  return j?.access_token ? { access_token: j.access_token, refresh_token: j.refresh_token } : null;
}

/** Ouvre une session de démonstration (plan Pro) et renvoie un client HTTP. */
export async function openSession(label) {
  const cache = lireCache();
  let tokens = cache[label];

  if (!tokens) {
    const res = await fetch(`${BASE}/api/demo/start`, { method: "POST" });
    if (res.status === 429) {
      throw new Error(
        `Limite de comptes de démonstration atteinte (10/h par IP). ` +
          `Attendez, ou supprimez scripts/e2e/.sessions.json pour repartir de zéro.`
      );
    }
    if (!res.ok) throw new Error(`Création de session « ${label} » impossible : HTTP ${res.status}`);
    tokens = await res.json();
    cache[label] = tokens;
    ecrireCache(cache);
  }

  const cookie = cookieFor(tokens);

  const call = async (path, init = {}) => {
    const r = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        cookie,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      redirect: "manual",
    });
    let body = null;
    const text = await r.text();
    try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
    return { status: r.status, body };
  };

  /**
   * L'adresse de CONNEXION du compte, lue dans le jeton.
   *
   * `profile.email` est l'adresse de contact de l'entreprise, un champ libre du
   * profil, et le jeu de données de démonstration donne la MÊME à tous les
   * comptes (« marie@studiocreatimd.fr »). Deux sessions distinctes semblaient
   * donc porter la même adresse, ce qui a fait inviter un collaborateur à
   * l'adresse du propriétaire : l'acceptation refusait, à juste titre, et onze
   * routes paraissaient régresser d'un coup alors que le rattachement n'avait
   * simplement jamais eu lieu.
   *
   * L'adresse d'authentification, elle, est unique par compte et c'est celle
   * que compare la route d'acceptation. Elle est dans la charge utile du JWT.
   */
  const authEmail = (() => {
    try {
      const charge = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64").toString());
      return charge.email ?? null;
    } catch {
      return null;
    }
  })();

  const me = await call("/api/profile");
  if (me.status !== 200 && !tokens.__renouvele) {
    // Le jeton d'accès vit une heure, le compte deux (purge). Renouveler le
    // jeton plutôt que recréer un compte : chaque création compte dans la
    // limite de dix par heure, que la suite épuisait en une soirée de tests.
    const neuf = await renouveler(tokens.refresh_token);
    if (neuf) {
      const c = lireCache();
      c[label] = { ...neuf, __renouvele: true };
      ecrireCache(c);
      const s = await openSession(label);
      // Le drapeau ne sert qu'à éviter une boucle dans cet appel.
      const c2 = lireCache();
      if (c2[label]) { delete c2[label].__renouvele; ecrireCache(c2); }
      return s;
    }
  }
  if (me.status !== 200) {
    // Le compte a expiré (purge à 2 h) : on vide le cache et on recommence.
    const c = lireCache();
    delete c[label];
    ecrireCache(c);
    return openSession(label);
  }

  // Signe de vie (01/12/2026). Sans battement de cœur, la purge supprime un
  // compte de démonstration inactif au bout de quelques minutes : chaque
  // lancement de la suite en recréait alors de nouveaux, et la limite de dix
  // comptes par heure tombait en trois ou quatre exécutions.
  await call("/api/demo/heartbeat", { method: "POST" }).catch(() => null);

  // `cookie` est exposé pour les téléchargements binaires : `call` lit la réponse
  // en texte, ce qui corromprait un PDF.
  // `accessToken` sert aux contrôles qui frappent directement l'API REST de
  // Supabase (RLS), sans passer par les routes de l'application.
  return { label, call, cookie, accessToken: tokens.access_token, userId: me.body.profile.id, email: me.body.profile.email, authEmail };
}

/** Session anonyme, pour vérifier que les routes refusent bien ce qu'elles doivent refuser. */
export const anonymous = {
  label: "anonyme",
  call: async (path, init = {}) => {
    const r = await fetch(`${BASE}${path}`, { ...init, redirect: "manual" });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 120); }
    return { status: r.status, body };
  },
};

/**
 * Rattache `member` à l'espace de `owner` en empruntant le **vrai** tunnel
 * d'invitation, pas un raccourci en base.
 *
 * C'est délibéré : écrire directement dans `team_members` aurait testé une
 * situation que le produit ne sait peut-être pas créer. Ici, si l'invitation ou
 * son acceptation est cassée, la suite le dit.
 */
export async function linkAsTeamMember(owner, member) {
  // Les sessions étant réutilisées d'une exécution à l'autre, le rattachement
  // peut déjà exister. On ne le refait pas : réinviter réinitialiserait le jeton.
  const equipe = await owner.call("/api/team");
  const deja = (equipe.body?.members ?? []).some(
    (m) => m.member_id === member.userId && m.status === "active"
  );
  if (deja) return { deja: true };

  // On invite l'adresse de CONNEXION du collaborateur, pas l'adresse de contact
  // de son profil : c'est celle que la route d'acceptation compare, et c'est
  // aussi ce qui se passe en production, on invite quelqu'un à l'adresse avec
  // laquelle il se connectera.
  const invite = await owner.call("/api/team", {
    method: "POST",
    body: JSON.stringify({ email: member.authEmail ?? member.email }),
  });
  if (invite.status !== 200 || !invite.body?.inviteUrl) {
    throw new Error(`Invitation impossible : HTTP ${invite.status} ${JSON.stringify(invite.body)}`);
  }

  const token = invite.body.inviteUrl.split("/join/")[1];
  const accept = await member.call(`/api/team/accept/${token}`);
  if (accept.status !== 307 && accept.status !== 302) {
    throw new Error(`Acceptation impossible : HTTP ${accept.status}`);
  }

  // On VÉRIFIE que le rattachement a eu lieu, au lieu de se fier à la redirection.
  //
  // Toutes les issues de cette route redirigent, succès, « mauvais compte »,
  // « déjà acceptée ». Se contenter du code 307 revenait donc à ne rien
  // vérifier du tout : un refus légitime passait pour un succès, et la
  // traversée qui suivait annonçait onze routes en échec au lieu de nommer la
  // vraie cause. Un test dont l'échec désigne le mauvais coupable coûte plus
  // cher que pas de test.
  const apres = await owner.call("/api/team");
  const actif = (apres.body?.members ?? []).some(
    (m) => m.member_id === member.userId && m.status === "active"
  );
  if (!actif) {
    throw new Error(
      `Rattachement NON effectif après acceptation : la redirection est partie vers ` +
        `« ${accept.body?.location ?? "?"} ». Invitation envoyée à ${member.authEmail ?? member.email}.`
    );
  }
  return invite.body;
}

// ── Restitution ──────────────────────────────────────────────────────────────

const resultats = [];

/**
 * Écarts connus : défauts déjà constatés, consignés avec leur référence dans
 * docs/qualite/, et qui attendent une décision ou une correction.
 *
 * Pourquoi. Une suite qui reste rouge en permanence n'est plus lue, et un
 * nouveau défaut se noie dans les anciens. Une suite qu'on « verdit » en
 * retirant les contrôles qui gênent ment. Entre les deux : l'écart connu est
 * nommé, il ne bloque pas, et il est rappelé à chaque exécution. Tout AUTRE
 * échec bloque. Et un écart connu qui se met à passer bloque aussi, pour qu'on
 * le retire de la liste : une liste d'écarts périmée cache les régressions.
 */
const connus = new Map();
export function declarerEcartsConnus(table) {
  for (const [intitule, reference] of Object.entries(table)) connus.set(intitule, reference);
}

export function verifier(intitule, condition, detail = "") {
  if (connus.has(intitule)) {
    const ref = connus.get(intitule);
    if (!condition) {
      resultats.push({ intitule, ok: true, detail, connu: ref });
      console.log(`CONNU  ${intitule} [${ref}]`);
    } else {
      resultats.push({ intitule: `${intitule} : écart connu RÉSOLU, retirez-le de la liste`, ok: false, detail: ref });
      console.log(`ÉCHEC  ${intitule} : écart connu résolu (${ref}), retirez-le de la liste des écarts connus`);
    }
    return;
  }
  resultats.push({ intitule, ok: Boolean(condition), detail });
  const marque = condition ? "  ok  " : "ÉCHEC ";
  console.log(`${marque} ${intitule}${detail && !condition ? `, ${detail}` : ""}`);
}

export function bilan() {
  const echecs = resultats.filter((r) => !r.ok);
  console.log("");
  console.log(`${resultats.length - echecs.length}/${resultats.length} vérifications passées`);
  const enAttente = resultats.filter((r) => r.connu);
  if (enAttente.length) {
    console.log(`${enAttente.length} écart(s) connu(s) en attente :`);
    for (const r of enAttente) console.log(`  · ${r.intitule} [${r.connu}]`);
  }
  if (echecs.length) {
    console.log("");
    console.log("Échecs :");
    for (const e of echecs) console.log(`  · ${e.intitule}${e.detail ? `, ${e.detail}` : ""}`);
  }
  return echecs.length;
}
