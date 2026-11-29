/**
 * Revue de code du 29/11/2026 : les défauts corrigés, traversés pour de vrai.
 *
 * Usage : node scripts/e2e/revue-2026-11.mjs   (cible : E2E_BASE_URL, défaut production)
 *
 * 1. Le comptable est en LECTURE SEULE jusque dans la base. On frappe l'API REST
 *    de Supabase directement, avec la clé publique et le jeton du comptable :
 *    c'est le chemin qu'aucune route de l'application ne garde. Avant la
 *    migration 20261129_comptable_sans_ecriture_directe, il modifiait les
 *    factures de son client, créait des modèles récurrents (que le cron envoie)
 *    et consommait sa numérotation.
 * 2. Une invitation émise depuis la démonstration ne crée jamais de vrai compte
 *    (/api/team/invite-signup). Avant, elle créait un compte confirmé hors démo
 *    qui envoyait de vrais courriels.
 *
 * Contre-épreuve : lancé sur la production AVANT les corrections, chaque
 * contrôle « refusé » ci-dessous échoue (vu le 29/11/2026).
 *
 * Coût : deux comptes de démonstration (étiquettes dédiées, réutilisées 2 h),
 * hors `verify` pour ne pas épuiser la limite de 10 démos/h (voir lib.mjs).
 * Aucun vrai compte n'est créé : l'inscription testée vise l'adresse d'un
 * compte de démonstration EXISTANT, si bien que sans la correction elle répond
 * « adresse déjà prise » au lieu de créer quoi que ce soit.
 */
import { openSession, secret, verifier, bilan } from "./lib.mjs";

const SUPA = "https://mjhsafxzbufpughtxhnw.supabase.co";
const ANON = secret("NEXT_PUBLIC_SUPABASE_ANON_KEY");

async function rest(session, chemin, init = {}) {
  const r = await fetch(`${SUPA}/rest/v1/${chemin}`, {
    ...init,
    headers: {
      apikey: ANON,
      authorization: `Bearer ${session.accessToken}`,
      "content-type": "application/json",
      prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });
  const texte = await r.text();
  let corps; try { corps = JSON.parse(texte); } catch { corps = texte; }
  return { status: r.status, corps };
}

const titulaire = await openSession("revue-titulaire");
const comptable = await openSession("revue-comptable");
const autreDemo = await openSession("propriétaire");

// ── Rattachement du comptable par le vrai tunnel ─────────────────────────────
const lienAvant = await rest(comptable, `team_members?member_id=eq.${comptable.userId}&owner_id=eq.${titulaire.userId}&status=eq.active&select=id`);
const dejaLie = Array.isArray(lienAvant.corps) && lienAvant.corps.length > 0;
if (!dejaLie) {
  const inv = await titulaire.call("/api/team/comptable", {
    method: "POST",
    body: JSON.stringify({ email: comptable.authEmail }),
  });
  if (!inv.body?.inviteUrl) throw new Error(`Invitation comptable impossible : ${inv.status} ${JSON.stringify(inv.body)}`);
  const jeton = inv.body.inviteUrl.split("/join/")[1];
  await comptable.call(`/api/team/accept/${jeton}`);
}
const lien = await rest(comptable, `team_members?member_id=eq.${comptable.userId}&owner_id=eq.${titulaire.userId}&select=role,status`);
verifier("préalable : comptable rattaché (role comptable, actif)",
  Array.isArray(lien.corps) && lien.corps.some((l) => l.role === "comptable" && l.status === "active"),
  JSON.stringify(lien.corps));

// Une facture du titulaire (jeu de démonstration).
const factures = await titulaire.call("/api/invoices");
const facture = (factures.body?.invoices ?? [])[0];
if (!facture) throw new Error("Aucune facture dans l'espace de démonstration du titulaire.");
const marque = `revue-${Date.now()}`;

// ── 1. Lecture : inchangée ────────────────────────────────────────────────────
const lu = await rest(comptable, `invoices?id=eq.${facture.id}&select=id,notes`);
verifier("comptable : lit toujours la facture de son client (lecture inchangée)",
  Array.isArray(lu.corps) && lu.corps.length === 1, JSON.stringify(lu.corps).slice(0, 120));
const notesAvant = lu.corps?.[0]?.notes ?? null;

// ── 2. Écritures directes du comptable : refusées ─────────────────────────────
const maj = await rest(comptable, `invoices?id=eq.${facture.id}`, { method: "PATCH", body: JSON.stringify({ notes: marque }) });
verifier("comptable : PATCH direct d'une facture du client refusé (0 ligne)",
  maj.status >= 400 || (Array.isArray(maj.corps) && maj.corps.length === 0),
  `HTTP ${maj.status} ${JSON.stringify(maj.corps).slice(0, 120)}`);
const relu = await titulaire.call(`/api/invoices/${facture.id}`);
const notesApres = relu.body?.invoice?.notes ?? null;
verifier("titulaire : la facture n'a pas bougé", notesApres !== marque, `notes = ${notesApres}`);
if (notesApres === marque) {
  // Contre-épreuve : on remet la valeur d'origine pour ne rien laisser derrière.
  await rest(titulaire, `invoices?id=eq.${facture.id}`, { method: "PATCH", body: JSON.stringify({ notes: notesAvant }) });
}

const ins = await rest(comptable, "recurring_invoices", {
  method: "POST",
  body: JSON.stringify({
    user_id: titulaire.userId, client_name: "Revue", client_email: "revue@deviso.internal",
    items: [], tva_rate: 20, interval: "monthly", day_of_month: 1,
    next_billing_date: "2099-01-01", active: false,
  }),
});
verifier("comptable : création directe d'un modèle récurrent chez le client refusée",
  ins.status >= 400, `HTTP ${ins.status} ${JSON.stringify(ins.corps).slice(0, 120)}`);
if (ins.status < 400 && Array.isArray(ins.corps) && ins.corps[0]?.id) {
  await rest(titulaire, `recurring_invoices?id=eq.${ins.corps[0].id}`, { method: "DELETE" });
}

const cat = await rest(comptable, "service_catalog", {
  method: "POST",
  body: JSON.stringify({ user_id: titulaire.userId, name: "Revue", unit_price: 1, nature: "services" }),
});
verifier("comptable : ajout direct au catalogue du client refusé",
  cat.status >= 400, `HTTP ${cat.status} ${JSON.stringify(cat.corps).slice(0, 120)}`);
if (cat.status < 400 && Array.isArray(cat.corps) && cat.corps[0]?.id) {
  await rest(titulaire, `service_catalog?id=eq.${cat.corps[0].id}`, { method: "DELETE" });
}

// Numérotation : on vise l'année de démonstration de devis, sans conséquence
// légale (compte jetable), mais un succès prouverait le trou.
const num = await rest(comptable, "rpc/next_proposal_number", { method: "POST", body: JSON.stringify({ p_user_id: titulaire.userId }) });
verifier("comptable : ne consomme pas la numérotation du client",
  num.status >= 400, `HTTP ${num.status} ${JSON.stringify(num.corps).slice(0, 120)}`);

// ── 3. Non-régression : le titulaire écrit toujours directement ──────────────
const majT = await rest(titulaire, `invoices?id=eq.${facture.id}`, { method: "PATCH", body: JSON.stringify({ notes: notesAvant }) });
verifier("titulaire : écriture directe sur sa propre facture toujours permise",
  majT.status < 300 && Array.isArray(majT.corps) && majT.corps.length === 1, `HTTP ${majT.status}`);

// ── 4. Invitation depuis la démo : jamais de vrai compte ──────────────────────
const inv = await titulaire.call("/api/team", { method: "POST", body: JSON.stringify({ email: autreDemo.authEmail }) });
const jetonInv = inv.body?.inviteUrl?.split("/join/")[1];
verifier("préalable : invitation créée depuis la démo", Boolean(jetonInv), `HTTP ${inv.status} ${JSON.stringify(inv.body).slice(0, 120)}`);
if (jetonInv) {
  const ins2 = await titulaire.call("/api/team/invite-signup", {
    method: "POST",
    body: JSON.stringify({ email: autreDemo.authEmail, password: "Revue-2026-11!x", invite_token: jetonInv }),
  });
  verifier("invite-signup : une invitation de démo ne crée pas de compte (403 INVITATION_DEMO)",
    ins2.status === 403 && ins2.body?.error === "INVITATION_DEMO",
    `HTTP ${ins2.status} ${JSON.stringify(ins2.body).slice(0, 120)}`);
  // Ménage : retirer l'invitation en attente.
  const liste = await titulaire.call("/api/team");
  const ligne = (liste.body?.members ?? []).find((m) => (m.email ?? "").toLowerCase() === String(autreDemo.authEmail).toLowerCase());
  if (ligne?.id) await titulaire.call(`/api/team/${ligne.id}`, { method: "DELETE" });
}

process.exitCode = bilan() ? 1 : 0;
