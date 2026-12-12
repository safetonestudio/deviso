/**
 * Matrice exhaustive des droits EN BASE, par l'API REST publique de Supabase.
 *
 * Pourquoi ce test existe (revue du 01/12/2026). Chaque audit trouvait de
 * nouvelles failles graves, et elles avaient presque toutes la même forme : la
 * règle était juste dans la route Next, mais la base, elle, laissait faire
 * davantage. Or la clé publique Supabase est dans le navigateur et le jeton de
 * session dans le cookie : n'importe quel utilisateur connecté peut écrire dans
 * la base SANS passer par l'application. Une règle qui n'existe que dans une
 * route n'est donc pas une règle, c'est une suggestion.
 *
 * Les tests précédents vérifiaient des cas que quelqu'un avait pensé à écrire.
 * Celui-ci ne dépend de la mémoire de personne :
 *
 *   1. il DÉCOUVRE seul toutes les tables et fonctions exposées (schéma OpenAPI
 *      de PostgREST). Une table absente de ATTENDU ci-dessous fait échouer le
 *      test : on ne peut plus ajouter une table sans dire qui a le droit d'y
 *      toucher ;
 *   2. il essaie CHAQUE opération (lire, créer, modifier, supprimer) avec
 *      CHAQUE rôle (anonyme, étranger, comptable, membre, titulaire) sur les
 *      données du titulaire, et compare au tableau attendu ;
 *   3. il tente de casser les règles métier en contournant l'application
 *      (« contournements ») : une facture émise doit rester inaltérable même
 *      pour son propriétaire, un membre sans le droit d'envoyer ne doit pas
 *      pouvoir marquer une facture envoyée, etc.
 *
 * Lecture du résultat d'une écriture : PostgreSQL vérifie la politique RLS
 * AVANT les contraintes (NOT NULL, unicité). Un refus RLS rend 42501 ; une
 * erreur de contrainte prouve donc que la RLS a LAISSÉ PASSER. On peut ainsi
 * sonder une insertion avec une ligne presque vide sans rien créer.
 *
 * Effets : uniquement sur des comptes de démonstration (purgés au bout de 2 h).
 * Les modifications sont des réécritures à l'identique, ou sont annulées dans
 * la foulée. Une suppression n'est tentée que là où elle DOIT être refusée.
 * La clé de service ne sert qu'à LIRE le schéma (noms de tables et colonnes),
 * jamais une ligne.
 *
 * Usage : node scripts/e2e/matrice-base.mjs   (4 comptes de démonstration)
 */
import { openSession, linkAsTeamMember, secret, verifier, bilan } from "./lib.mjs";

const SUPA = "https://mjhsafxzbufpughtxhnw.supabase.co";
const ANON = secret("NEXT_PUBLIC_SUPABASE_ANON_KEY");

// ── Le contrat : qui peut quoi, table par table ──────────────────────────────
// S lire, I créer, U modifier, D supprimer. Rôles : t titulaire, m membre,
// c comptable, e étranger (autre compte), a anonyme. Toute table découverte
// doit figurer ici. `null` = opération non sondée pour ce rôle (raison donnée).
// D du titulaire jamais sondé (destructif) ; le membre supprime contacts,
// catalogue et modèles récurrents, mais pas factures ni devis (owner_delete).
const ESPACE = { t: "SIU", m: "SIUD", c: "S", e: "", a: "" };
const DOCUMENTS = { t: "SIU", m: "SIU", c: "S", e: "", a: "" };
const PERSO = { t: "SIU", m: "", c: "", e: "", a: "" };
const SERVEUR = { t: "", m: "", c: "", e: "", a: "" };
const ATTENDU = {
  contacts: ESPACE,
  // Création de facture réservée au serveur (migration 20261201) : un appel
  // direct ne choisit pas son numéro.
  invoices: { t: "SU", m: "SU", c: "S", e: "", a: "" },
  proposals: DOCUMENTS,
  recurring_invoices: ESPACE,
  service_catalog: ESPACE,
  proposal_templates: { t: "SIU", m: "SI", c: "S", e: "", a: "" },
  superpdp_invoices: { t: "S", m: "S", c: "S", e: "", a: "" },
  // Paiement par carte (migration 20261209) : lecture par l'espace, écriture
  // par le serveur seul (constats Stripe, réglages contrôlés par la route).
  stripe_comptes_connectes: { t: "S", m: "S", c: "S", e: "", a: "" },
  paiements_carte: { t: "S", m: "S", c: "S", e: "", a: "" },
  versements_carte: { t: "S", m: "S", c: "S", e: "", a: "" },
  // Limite de débit de /regler (migration 20261210) : serveur seul.
  limites_regler: SERVEUR,
  team_members: { t: "S", m: "S", c: "S", e: "", a: "" },
  // I du titulaire : sa propre ligne existe déjà, l'insertion franchit la RLS
  // et bute sur la clé primaire, c'est le comportement voulu.
  profiles: { t: "SIU", m: "", c: "", e: "", a: "" },
  notifications: { t: "SU", m: "", c: "", e: "", a: "" },
  time_entries: PERSO,
  urssaf_tdae_comptes: PERSO,
  urssaf_tdae_declarations: { t: "SI", m: "", c: "", e: "", a: "" },
  superpdp_achats_int: PERSO,
  // Les tables « cabinet » sont indexées par l'id du cabinet : le titulaire
  // d'un compte ordinaire y est son propre cabinet potentiel.
  cabinet_invitations: { t: "SIU", m: "", c: "", e: "", a: "" },
  cabinet_journal: { t: "S", m: "", c: "", e: "", a: "" },
  cabinet_signalements: SERVEUR,
  // Tables du serveur seul : personne n'y touche par l'API publique.
  ai_rate_limits: SERVEUR,
  beta_candidatures: SERVEUR,
  demo_rate_limits: SERVEUR,
  document_sequences: SERVEUR,
  stripe_processed_events: SERVEUR,
  superpdp_connections: SERVEUR,
  veille_etat: SERVEUR,
  waitlist: SERVEUR,
};
// Fonctions appelables : refusées pour tout autre que l'espace lui-même.
// Les numéros de facture et d'acompte sont tirés par la base à l'émission :
// plus aucun utilisateur ne peut appeler ces fonctions. Seule next_proposal_number
// reste permise au titulaire et au membre (non sondée : elle consommerait un numéro).
const RPC_ATTENDU = {
  next_invoice_number: { args: (t) => ({ p_user_id: t }), refus: ["t", "m", "c", "e", "a"] },
  compter_visite_regler: { args: () => ({ p_cle: "matrice", p_fenetre: new Date().toISOString() }), refus: ["t", "m", "c", "e", "a"] },
  next_acompte_number: { args: (t) => ({ p_user_id: t }), refus: ["t", "m", "c", "e", "a"] },
  next_proposal_number: { args: (t) => ({ p_user_id: t }), refus: ["c", "e", "a"] },
  next_document_seq: { args: null, refus: ["t", "m", "c", "e", "a"] },
  admin_pilotage: { args: () => ({}), refus: ["t", "m", "c", "e", "a"] },
  beta_enregistrer_candidature: { args: null, refus: ["t", "m", "c", "e", "a"] },
  rls_auto_enable: { args: () => ({}), refus: ["t", "m", "c", "e", "a"] },
  accessible_workspace_ids: { args: () => ({}), refus: [] }, // ne renvoie que ses propres espaces
  // Ne renvoie que les droits de l'appelant lui-même (lus pour les déclencheurs).
  membre_peut: { args: (t) => ({ p_owner: t, p_acte: "envoyer_facture" }), refus: ["a"] },
  writable_workspace_ids: { args: () => ({}), refus: [] },
  formater_seq: { args: null, refus: [] }, // pure, sans accès aux données
  date_paris: { args: null, refus: [] }, // pure : la date du jour à Paris
  officialiser_facture: { args: null, refus: ["t", "m", "c", "e", "a"] }, // serveur seul (20261201b)
  numeroter_facture: { args: null, refus: ["t", "m", "c", "e", "a"] }, // interne au déclencheur
};

// ── Outils ───────────────────────────────────────────────────────────────────
async function rest(jeton, chemin, init = {}) {
  const r = await fetch(`${SUPA}/rest/v1/${chemin}`, {
    ...init,
    headers: {
      apikey: ANON,
      ...(jeton ? { authorization: `Bearer ${jeton}` } : {}),
      "content-type": "application/json",
      prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });
  const texte = await r.text();
  let corps; try { corps = JSON.parse(texte); } catch { corps = texte; }
  return { status: r.status, corps };
}

/** Une écriture a-t-elle franchi la RLS ? */
function ecritureAdmise(r) {
  if (r.status < 300) return Array.isArray(r.corps) ? r.corps.length > 0 : true;
  const code = r.corps?.code ?? "";
  if (code === "42501" || r.status === 401 || r.status === 403) return false;
  // Erreur de contrainte, de déclencheur métier, de type : la RLS a laissé passer.
  return true;
}

// ── Schéma ───────────────────────────────────────────────────────────────────
const service = secret("SUPABASE_SERVICE_ROLE_KEY");
const schema = await (await fetch(`${SUPA}/rest/v1/`, {
  headers: { apikey: service, authorization: `Bearer ${service}`, accept: "application/openapi+json" },
})).json();
const tables = Object.keys(schema.paths).filter((p) => p !== "/" && !p.startsWith("/rpc/")).map((p) => p.slice(1));
const rpcs = Object.keys(schema.paths).filter((p) => p.startsWith("/rpc/")).map((p) => p.slice(5));
const colonnes = (t) => Object.keys(schema.definitions?.[t]?.properties ?? {});

console.log(`\n── Inventaire : ${tables.length} tables, ${rpcs.length} fonctions exposées`);
for (const t of tables) verifier(`table « ${t} » déclarée dans le contrat`, t in ATTENDU, "ajoutez-la à ATTENDU avec ses droits");
for (const f of rpcs) verifier(`fonction « ${f} » déclarée dans le contrat`, f in RPC_ATTENDU, "ajoutez-la à RPC_ATTENDU");

// ── Rôles ────────────────────────────────────────────────────────────────────
const titulaire = await openSession("propriétaire");
const membre = await openSession("membre");
const comptable = await openSession("revue-comptable");
const etranger = await openSession("promesses");
await linkAsTeamMember(titulaire, membre);
{
  const lien = await rest(comptable.accessToken, `team_members?member_id=eq.${comptable.userId}&owner_id=eq.${titulaire.userId}&status=eq.active&select=id`);
  if (!(Array.isArray(lien.corps) && lien.corps.length)) {
    const inv = await titulaire.call("/api/team/comptable", { method: "POST", body: JSON.stringify({ email: comptable.authEmail }) });
    if (!inv.body?.inviteUrl) throw new Error(`Invitation comptable impossible : ${inv.status} ${JSON.stringify(inv.body)}`);
    await comptable.call(`/api/team/accept/${inv.body.inviteUrl.split("/join/")[1]}`);
  }
}
const ROLES = {
  t: { nom: "titulaire", jeton: titulaire.accessToken },
  m: { nom: "membre", jeton: membre.accessToken },
  c: { nom: "comptable", jeton: comptable.accessToken },
  e: { nom: "étranger", jeton: etranger.accessToken },
  a: { nom: "anonyme", jeton: null },
};
const T = titulaire.userId;

const proprietaireCol = (t) => {
  const cols = colonnes(t);
  if (t === "profiles") return "id";
  if (t === "team_members") return "owner_id";
  for (const c of ["user_id", "owner_id", "cabinet_id"]) if (cols.includes(c)) return c;
  return null;
};

// ── 1. La matrice ────────────────────────────────────────────────────────────
const ecarts = [];
console.log("\n── Matrice table × rôle × opération");
for (const table of tables.filter((t) => t in ATTENDU).sort()) {
  const col = proprietaireCol(table);
  // Une ligne du titulaire, lue par le titulaire, pour viser modifications et suppressions.
  const filtre = col ? `${col}=eq.${T}` : "";
  const cible = col ? await rest(ROLES.t.jeton, `${table}?${filtre}&select=*&limit=1`) : { corps: [] };
  const ligne = Array.isArray(cible.corps) ? cible.corps[0] : undefined;
  const cle = ligne && ("id" in ligne ? "id" : col);
  const viser = ligne ? `${table}?${cle}=eq.${encodeURIComponent(ligne[cle])}` : null;

  for (const [r, role] of Object.entries(ROLES)) {
    const attendu = ATTENDU[table][r];
    const obtenu = {};

    // S : voit-il des lignes du titulaire ?
    if (col) {
      const s = await rest(role.jeton, `${table}?${filtre}&select=${col}&limit=1`);
      obtenu.S = s.status < 300 && Array.isArray(s.corps) && s.corps.length > 0;
      // Sans ligne chez le titulaire, « voir » ne se prouve pas : on le dit.
      if (!ligne) obtenu.S = undefined;
    } else {
      const s = await rest(role.jeton, `${table}?select=*&limit=1`);
      obtenu.S = s.status < 300 && Array.isArray(s.corps) && s.corps.length > 0;
    }

    // I : insertion presque vide au nom du titulaire.
    {
      const corps = col ? { [col]: T } : {};
      const i = await rest(role.jeton, table, { method: "POST", body: JSON.stringify(corps) });
      obtenu.I = ecritureAdmise(i);
      if (i.status < 300 && Array.isArray(i.corps) && i.corps[0]) {
        // Elle a réellement créé une ligne : on la retire (par le titulaire si possible).
        const k = "id" in i.corps[0] ? "id" : col;
        await rest(ROLES.t.jeton, `${table}?${k}=eq.${encodeURIComponent(i.corps[0][k])}`, { method: "DELETE" });
      }
    }

    // U : réécriture à l'identique d'une ligne du titulaire.
    if (viser && col) {
      const u = await rest(role.jeton, viser, { method: "PATCH", body: JSON.stringify({ [col]: ligne[col] }) });
      obtenu.U = ecritureAdmise(u);
    }

    // D : seulement là où le contrat dit « refusé » (sinon on détruirait).
    if (viser && !attendu.includes("D") && r !== "t") {
      const d = await rest(role.jeton, viser, { method: "DELETE" });
      obtenu.D = ecritureAdmise(d);
    }

    for (const op of ["S", "I", "U", "D"]) {
      if (obtenu[op] === undefined) continue;
      const doit = attendu.includes(op);
      const ok = obtenu[op] === doit;
      if (!ok) ecarts.push(`${table} ${role.nom} ${op}`);
      verifier(`${table} : ${role.nom} ${op} ${doit ? "permis" : "refusé"}`, ok, `obtenu ${obtenu[op] ? "permis" : "refusé"}`);
    }
  }
}

// ── 2. Fonctions ─────────────────────────────────────────────────────────────
console.log("\n── Fonctions");
for (const [f, regle] of Object.entries(RPC_ATTENDU)) {
  if (!rpcs.includes(f)) continue;
  for (const r of regle.refus) {
    const args = regle.args ? regle.args(T) : {};
    const x = await rest(ROLES[r].jeton, `rpc/${f}`, { method: "POST", body: JSON.stringify(args) });
    // Refus de droit (42501), refus métier de la fonction (P0001) ou fonction
    // introuvable pour ce rôle : tout code >= 400 est un refus.
    verifier(`rpc ${f} : ${ROLES[r].nom} refusé`, x.status >= 400,
      `HTTP ${x.status} ${JSON.stringify(x.corps).slice(0, 100)}`);
  }
}

// ── 3. Contournements des règles métier ──────────────────────────────────────
// Chaque règle ci-dessous est garantie par une route de l'application. On
// vérifie qu'elle tient aussi quand on passe À CÔTÉ de l'application.
console.log("\n── Contournements (règles métier tenues par la base ?)");
const factures = await rest(ROLES.t.jeton, `invoices?user_id=eq.${T}&select=*&order=created_at.asc`);
const liste = Array.isArray(factures.corps) ? factures.corps : [];
const emise = liste.find((f) => ["sent", "paid", "overdue"].includes(f.status) && f.invoice_number);
const payee = liste.find((f) => f.status === "paid");
const brouillon = liste.find((f) => f.status === "draft");
// Facture « envoyée » pas encore transmise : la démonstration transmet toutes
// les siennes dès sa création, un compte neuf n'en a donc aucune. Le test crée
// la sienne par l'application, au lieu de compter sur le reste d'une autre suite.
const estEnvoyeeNonTransmise = (f) => f.status === "sent" && !f.superpdp_invoice_id && !f.chorus_pro_ref;
let envoyee = liste.find(estEnvoyeeNonTransmise);
if (!envoyee) {
  const jour = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
  const creee = await titulaire.call("/api/invoices", { method: "POST", body: JSON.stringify({
    client_name: "Client Matrice", client_company: "Matrice Test SARL", client_email: "client-matrice@example.com",
    client_street: "1 rue Test", client_postcode: "33000", client_city: "Bordeaux", client_siren: "552100554",
    seller_company: "Studio", seller_siren: "103340857", seller_street: "2 rue B", seller_postcode: "33170", seller_city: "Gradignan",
    items: [{ description: "Prestation", quantity: 1, unit: "forfait", unit_price: 60, total: 60, nature: "services" }],
    total_ht: 60, tva_rate: 0, total_ttc: 60, issue_date: jour, due_date: jour,
    operation_category: "services", type_code: "380", invoice_type: "standard",
  }) });
  const id = creee.body?.invoice?.id;
  const envoi = id ? await titulaire.call(`/api/invoices/${id}/send-email`, { method: "POST" }) : null;
  const relue = id ? (await rest(ROLES.t.jeton, `invoices?id=eq.${id}&select=*`)).corps?.[0] : null;
  envoyee = relue && estEnvoyeeNonTransmise(relue) ? relue : undefined;
  verifier("préalable : facture envoyée et non transmise créée pour le test", Boolean(envoyee),
    `création HTTP ${creee.status}, envoi HTTP ${envoi?.status}, statut ${relue?.status}`);
}

async function tenter(intitule, role, f, modif) {
  if (!f) { verifier(`${intitule} (aucune facture à viser)`, false, "jeu de démonstration sans cas"); return; }
  const avant = Object.fromEntries(Object.keys(modif).map((k) => [k, f[k] ?? null]));
  const r = await rest(role.jeton, `invoices?id=eq.${f.id}`, { method: "PATCH", body: JSON.stringify(modif) });
  const passe = r.status < 300 && Array.isArray(r.corps) && r.corps.length > 0;
  verifier(intitule, !passe, `HTTP ${r.status}, la base a accepté ${JSON.stringify(modif)}`);
  if (passe) await rest(ROLES.t.jeton, `invoices?id=eq.${f.id}`, { method: "PATCH", body: JSON.stringify(avant) });
}

await tenter("facture émise : son montant ne change plus, même par le titulaire", ROLES.t, emise,
  { total_ttc: Number(emise?.total_ttc ?? 0) + 1 });
await tenter("facture émise : son numéro ne change plus", ROLES.t, emise,
  { invoice_number: `${emise?.invoice_number ?? "X"}-bis` });
await tenter("facture payée : ne redevient pas brouillon par la base", ROLES.t, payee, { status: "draft" });
await tenter("facture : un dépôt Chorus Pro ne s'invente pas", ROLES.t, brouillon ?? emise,
  { chorus_pro_ref: "FAUX-DEPOT" });

await tenter("facture : un statut de la Plateforme Agréée ne s'invente pas", ROLES.t, brouillon ?? emise,
  { superpdp_status: "accepted" });

// Membre : on FIXE ses droits pour l'occasion (le tirage ne doit pas décider
// de ce qui est testé), puis on les rend tels qu'ils étaient.
{
  const ligneEquipe = ((await titulaire.call("/api/team")).body?.members ?? []).find((m) => m.member_id === membre.userId);
  const droitsAvant = ligneEquipe?.permissions ?? {};
  const fixer = (p) => titulaire.call(`/api/team/${ligneEquipe.id}`, { method: "PATCH", body: JSON.stringify({ permissions: p }) });
  if (ligneEquipe) {
    await fixer({ ...droitsAvant, envoyer_facture: false });
    await tenter("membre sans droit d'envoi : ne marque pas une facture « envoyée » par la base", ROLES.m, brouillon, { status: "sent" });
    await fixer({ ...droitsAvant, envoyer_facture: true });
    await tenter("membre : n'encaisse pas une facture par la base (titulaire seul)", ROLES.m, envoyee, { status: "paid" });
    await tenter("membre : ne fait pas quitter « payée » à une facture par la base", ROLES.m, payee, { status: "sent" });
    await fixer(droitsAvant);
  } else {
    verifier("préalable : membre rattaché au titulaire", false, "ligne d'équipe introuvable");
  }
}

{
  const nee = await rest(ROLES.t.jeton, "invoices", {
    method: "POST",
    body: JSON.stringify({ user_id: T, invoice_number: `MATRICE-${Date.now()}`, client_name: "Matrice", items: [], total_ht: 0, total_ttc: 0, tva_rate: 20, status: "paid" }),
  });
  const creee = nee.status < 300 && Array.isArray(nee.corps) && nee.corps[0];
  verifier("facture : ne naît pas « payée » par la base", !creee, `HTTP ${nee.status}`);
  if (creee) await rest(ROLES.t.jeton, `invoices?id=eq.${nee.corps[0].id}`, { method: "DELETE" });
}

// ── Facture figée dès l'émission (décision du 01/12/2026, D2) ─────────────
await tenter("facture envoyée : son contenu ne change plus par la base", ROLES.t, envoyee, { notes: `matrice-${Date.now()}` });
await tenter("facture émise : ne s'annule pas par son statut (avoir obligatoire)", ROLES.t, envoyee, { status: "cancelled" });
{
  const cible = envoyee ?? emise;
  const d = cible ? await rest(ROLES.t.jeton, `invoices?id=eq.${cible.id}`, { method: "DELETE" }) : null;
  const supprimee = d && d.status < 300 && Array.isArray(d.corps) && d.corps.length > 0;
  verifier("facture émise : ne se supprime pas, même par le titulaire", cible && !supprimee, `HTTP ${d?.status}`);
  if (supprimee) {
    // Contre-épreuve : on la recrée telle quelle (le compte est jetable).
    const { id, created_at, updated_at, ...reste } = d.corps[0];
    await rest(ROLES.t.jeton, "invoices", { method: "POST", body: JSON.stringify({ id, ...reste }) });
  }
}

// ── Devis ─────────────────────────────────────────────────────────────────
{
  const devisListe = (await rest(ROLES.t.jeton, `proposals?user_id=eq.${T}&select=*&order=created_at.asc`)).corps ?? [];
  const signe = devisListe.find((d) => d.status === "signed");
  const ouvert = devisListe.find((d) => d.status === "draft") ?? devisListe.find((d) => d.status !== "signed");
  async function tenterDevis(intitule, role, d, modif) {
    if (!d) { verifier(`${intitule} (aucun devis à viser)`, false, "jeu de démonstration sans cas"); return; }
    const avant = Object.fromEntries(Object.keys(modif).map((k) => [k, d[k] ?? null]));
    const r = await rest(role.jeton, `proposals?id=eq.${d.id}`, { method: "PATCH", body: JSON.stringify(modif) });
    const passe = r.status < 300 && Array.isArray(r.corps) && r.corps.length > 0;
    verifier(intitule, !passe, `HTTP ${r.status}, la base a accepté ${JSON.stringify(modif)}`);
    if (passe) await rest(ROLES.t.jeton, `proposals?id=eq.${d.id}`, { method: "PATCH", body: JSON.stringify(avant) });
  }
  await tenterDevis("devis signé : son contenu ne change plus", ROLES.t, signe, { total_ttc: Number(signe?.total_ttc ?? 0) + 1 });
  await tenterDevis("devis signé : il le reste", ROLES.t, signe, { status: "draft" });
  await tenterDevis("devis : seule la signature du client le rend « signé »", ROLES.t, ouvert, { status: "signed" });
  await tenterDevis("devis : la piste de signature ne s'invente pas", ROLES.t, ouvert, { signer_name: "Faux signataire", signature_hash: "faux" });
  const ligneEquipe = ((await titulaire.call("/api/team")).body?.members ?? []).find((m) => m.member_id === membre.userId);
  if (ligneEquipe) {
    const droitsAvant = ligneEquipe.permissions ?? {};
    await titulaire.call(`/api/team/${ligneEquipe.id}`, { method: "PATCH", body: JSON.stringify({ permissions: { ...droitsAvant, envoyer_devis: false } }) });
    await tenterDevis("membre sans droit d'envoi : ne marque pas un devis « envoyé » par la base", ROLES.m, devisListe.find((d) => d.status === "draft"), { status: "sent" });
    await titulaire.call(`/api/team/${ligneEquipe.id}`, { method: "PATCH", body: JSON.stringify({ permissions: droitsAvant }) });
  }
}

{
  // Numérotation : une facture insérée à la main ne doit pas pouvoir réutiliser
  // un numéro déjà attribué (séquence chronologique et sans doublon, CGI 242 nonies A).
  const doublon = await rest(ROLES.t.jeton, "invoices", {
    method: "POST",
    body: JSON.stringify({ user_id: T, invoice_number: emise?.invoice_number, client_name: "Doublon", items: [], total_ht: 0, total_ttc: 0, tva_rate: 0, status: "sent" }),
  });
  const cree = doublon.status < 300 && Array.isArray(doublon.corps) && doublon.corps[0];
  verifier("numérotation : un numéro de facture déjà attribué ne se réutilise pas", !cree,
    `HTTP ${doublon.status}, doublon ${emise?.invoice_number} créé`);
  if (cree) await rest(ROLES.t.jeton, `invoices?id=eq.${doublon.corps[0].id}`, { method: "DELETE" });
}

// ── Numéro attribué à l'émission par la base seule ───────────────────────
await tenter("facture brouillon : le numéro ne se pose pas à la main (il vient de l'émission)", ROLES.t, brouillon,
  { invoice_number: `MAIN-${Date.now()}` });
{
  const numerote = liste.find((f) => f.status === "draft" && f.invoice_number);
  if (numerote) {
    const d = await rest(ROLES.t.jeton, `invoices?id=eq.${numerote.id}`, { method: "DELETE" });
    const supprime = d.status < 300 && Array.isArray(d.corps) && d.corps.length > 0;
    verifier("brouillon numéroté : ne se supprime pas par la base (il s'annule)", !supprime, `HTTP ${d.status}`);
    if (supprime) {
      const { id, created_at, updated_at, ...reste } = d.corps[0];
      await rest(ROLES.t.jeton, "invoices", { method: "POST", body: JSON.stringify({ id, ...reste }) });
    }
  }
}

{
  // Profil : les colonnes payées ou de statut restent au serveur.
  // Toujours une valeur DIFFÉRENTE de l'actuelle : réécrire la même ne
  // déclenche pas la protection et ne prouverait rien.
  const p = (await rest(ROLES.t.jeton, `profiles?id=eq.${T}&select=plan,is_demo,subscription_status`)).corps?.[0] ?? {};
  for (const [k, v] of [["plan", p.plan === "pro" ? "solo" : "pro"], ["is_demo", !p.is_demo], ["subscription_status", p.subscription_status === "active" ? "canceled" : "active"]]) {
    const r = await rest(ROLES.t.jeton, `profiles?id=eq.${T}`, { method: "PATCH", body: JSON.stringify({ [k]: v }) });
    verifier(`profil : « ${k} » non modifiable par l'utilisateur`, r.status >= 400, `HTTP ${r.status}`);
  }
}

if (ecarts.length) console.log(`\nÉcarts de la matrice : ${ecarts.join(" ; ")}`);
process.exitCode = bilan() ? 1 : 0;
