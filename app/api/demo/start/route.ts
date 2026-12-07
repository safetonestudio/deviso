import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ligneSuperpdp } from "@/lib/facture-recue-fictive";
import { purgeExpiredDemoAccounts } from "@/lib/demo-cleanup";
import { JETON_DEMO } from "@/lib/superpdp";
import { resolveAddress } from "@/lib/address";
import { manquesPourEmission } from "@/lib/superpdp-precontrole";
import { creerSignalement } from "@/lib/cabinet-signalements";
import * as Sentry from "@sentry/nextjs";
import { avecNatures, natureDemo, horloge, jeuDemo } from "@/lib/demo-jeu";

// ─── Seed data ────────────────────────────────────────────────────────────────
async function seedDemoData(userId: string): Promise<string[]> {
  const admin = createAdminClient();
  // L'instant de CETTE connexion. Une constante de module serait figée au
  // démarrage de l'instance serveur, qui peut rester chaude des heures.
  const now = new Date();
  const { daysAgo, daysFromNow, tsAgo } = horloge(now);
  const an = (iso: string) => iso.slice(0, 4);

  // 1. Profile, Marie Durand, graphiste UX/UI, Studio Créatif MD, Pro
  // Utilise upsert (pas update) pour gérer le cas où le trigger Supabase
  // n'a pas encore créé la ligne profiles au moment de l'exécution.
  await admin
    .from("profiles")
    .upsert({
      id: userId,
      full_name: "Marie Durand",
      company_name: "Studio Créatif MD",
      siret: "82134756100018",
      address: "12 rue de la Paix, 75001 Paris",
      ...(() => { const a = resolveAddress({}, "12 rue de la Paix, 75001 Paris"); return { address_street: a.street, address_postcode: a.postcode, address_city: a.city, address_country: a.country }; })(),
      email: "marie@studiocreatimd.fr",
      phone: "06 12 34 56 78",
      plan: "pro",
      subscription_status: "active",
      // Micro-entrepreneur en franchise en base : la cible de Deviso, et ce
      // que montre la maquette du tableau de bord (jauge du seuil, echeance
      // URSSAF, cotisations). Aucun document ne porte donc de TVA.
      tva_regime: "franchise",
      statut_juridique: "micro",
      proposal_color: "#6366f1",
      payment_method: "bank",
      bank_iban: "FR76 3000 6000 0112 3456 7890 189",
      bank_bic: "BNPAFRPPXXX",
      bank_account_name: "Studio Créatif MD",
      is_demo: true,
      // Premier signe de vie. Sans valeur de départ, la démo serait considérée
      // comme abandonnée avant même que le battement de cœur n'ait eu le temps
      // de partir (il ne part qu'au bout d'une minute).
      demo_last_seen_at: new Date().toISOString(),
      reminder_intervals: [3, 7, 14],
      require_approval: false,
    }, { onConflict: "id" });

  const seller = {
    seller_name: "Marie Durand",
    seller_company: "Studio Créatif MD",
    seller_siren: "82134756100018",
    seller_address: "12 rue de la Paix, 75001 Paris",
    // Pas de numero de TVA : c'est ce qui qualifie la franchise en base (293 B)
    // dans lib/exoneration.ts.
  };

  // Devis et factures au jour de la connexion (lib/demo-jeu.ts) : numéros,
  // compteurs, libellés de mois et dates en découlent.
  const jeu = jeuDemo(now, userId, seller);

  // ── Clients récurrents ──────────────────────────────────────────────────────
  // 1. Agence Lumière (Sophie Martin), Lyon, client principal branding
  // 2. StartupX (Lucas Petit), Paris, consulting + maintenance
  // 3. Cabinet Martin & Associés (Pierre Bernard), Bordeaux, juridique
  // 4. Boutique Élégance (Camille Rousseau), Toulouse, e-commerce
  // 5. Mairie de Saint-Cloud (Thomas Lefebvre), B2G, Chorus Pro

  // 2. Catalogue de prestations (types fixed/hourly)
  await admin.from("service_catalog").insert([
    // ── Prestations à prix fixe ──
    {
      user_id: userId,
      name: "Création logo + charte graphique",
      nature: natureDemo("Création logo + charte graphique"),
      description:
        "Logo vectoriel déclinable + charte complète (typographies, couleurs, règles d'usage). Livrable : fichiers sources AI/PDF + guide de marque.",
      unit: "forfait",
      unit_price: 1800,
      type: "fixed",
    },
    {
      user_id: userId,
      name: "Audit UX complet",
      nature: natureDemo("Audit UX complet"),
      description:
        "Analyse heuristique Nielsen, parcours utilisateur, rapport de recommandations priorisées. Délai : 5 jours ouvrés.",
      unit: "forfait",
      unit_price: 800,
      type: "fixed",
    },
    {
      user_id: userId,
      name: "Landing page complète",
      nature: natureDemo("Landing page complète"),
      description:
        "Design + intégration HTML/CSS ou CMS (WordPress/Webflow). Responsive, SEO on-page optimisé. Délai : 5 jours ouvrés.",
      unit: "forfait",
      unit_price: 1500,
      type: "fixed",
    },
    {
      user_id: userId,
      name: "Maquettes Figma (wireframes → haute fidélité)",
      nature: natureDemo("Maquettes Figma (wireframes → haute fidélité)"),
      description:
        "Wireframes basse fidélité + maquettes haute fidélité desktop & mobile. Handoff Figma avec tokens de design.",
      unit: "forfait",
      unit_price: 1200,
      type: "fixed",
    },
    {
      user_id: userId,
      name: "Refonte UI site web",
      nature: natureDemo("Refonte UI site web"),
      description:
        "Refonte complète identité visuelle web. De l'audit à la livraison des maquettes Figma. Inclut 2 cycles de révisions.",
      unit: "forfait",
      unit_price: 2000,
      type: "fixed",
    },
    {
      user_id: userId,
      name: "Droits de cession (web + print + réseaux)",
      nature: natureDemo("Droits de cession (web + print + réseaux)"),
      description:
        "Cession des droits d'auteur pour exploitation web, print et réseaux sociaux. Durée illimitée, monde entier.",
      unit: "forfait",
      unit_price: 600,
      type: "fixed",
    },
    // ── Prestations horaires ──
    {
      user_id: userId,
      name: "Consulting UX / design",
      nature: natureDemo("Consulting UX / design"),
      description:
        "Session de consulting : audit rapide, recommandations, revue de maquettes. Compte-rendu fourni sous 24h.",
      unit: "heure",
      unit_price: 150,
      type: "hourly",
    },
    {
      user_id: userId,
      name: "Formation design (intra-entreprise)",
      nature: natureDemo("Formation design (intra-entreprise)"),
      description:
        "Formation UX/UI pour équipes en présentiel ou distanciel. Supports de cours inclus. Minimum 4h.",
      unit: "heure",
      unit_price: 200,
      type: "hourly",
    },
    {
      user_id: userId,
      name: "Retouches et révisions",
      nature: natureDemo("Retouches et révisions"),
      description:
        "Modifications sur livrables hors forfait. Facturation au temps réel. Délai de livraison : 48h.",
      unit: "heure",
      unit_price: 90,
      type: "hourly",
    },
    // ── Vente de biens (une seule) ──
    {
      user_id: userId,
      name: "Impression cartes de visite (500 ex.)",
      nature: natureDemo("Impression cartes de visite (500 ex.)"),
      description: "Impression offset recto verso, papier 350 g, livrées sous 5 jours ouvrés.",
      unit: "lot",
      unit_price: 95,
      type: "fixed",
    },
  ]);

  // 3. Devis (proposals), mix de statuts pour showcaser toutes les features
  await admin.from("proposals").insert(jeu.devis);

  // 4. Factures, les 12 mois qui finissent aujourd'hui (~31 700 € HT encaissés,
  //    solo graphiste/UX Pro) : payées pour l'essentiel, une seule en retard.
  const facturesDemo = jeu.factures;
  const { error: erreurFactures } = await admin.from("invoices").insert(facturesDemo);
  if (erreurFactures) throw erreurFactures;

  // Garde de fraicheur : la demo passe ses propres factures dans la verification
  // avant transmission de l app. Une regle nouvelle qui la ferait decrocher est
  // signalee a Sentry (et renvoyee a test:demo), au lieu d etre decouverte a l oeil.
  const ecartsDemo = facturesDemo.flatMap((fac) => {
    const m = manquesPourEmission(fac);
    return m.length ? [`${fac.invoice_number ?? "brouillon"} : ${m.join(", ")}`] : [];
  });
  if (ecartsDemo.length) {
    Sentry.captureMessage("Demo desynchronisee des regles de transmission", { level: "warning", extra: { ecartsDemo } });
  }

  // 4 bis. Remettre les compteurs de numérotation au niveau de ce qui vient
  // d'être semé (devis, factures, acomptes, pour chaque année présente). Sans
  // ce rattrapage, le premier document créé par le visiteur se verrait
  // attribuer un numéro déjà pris (20/09/2026 : 500 sans explication). La démo
  // enchaîne ainsi sur le numéro suivant de chaque série.
  const { error: erreurCompteurs } = await admin.from("document_sequences").upsert(
    jeu.sequences.map((q) => ({ user_id: userId, ...q })),
    { onConflict: "user_id,doc_type,year" }
  );
  if (erreurCompteurs) throw erreurCompteurs;

  // 5. Membres d'équipe
  // Membres d equipe : vrais comptes de demonstration (sans mot de passe connu ni
  // session), pour que la vue pipeline, qui agrege par compte, les affiche. Le
  // 18/10/2026, ils n existaient que comme invitations acceptees : la vue pipeline
  // ne montrait que la proprietaire. Leur cycle de vie suit le sien (purge et
  // sortie de demo, voir lib/demo-cleanup.ts).
  const creerMembre = async (nom: string) => {
    const { data, error } = await admin.auth.admin.createUser({
      email: `demo_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}_membre@deviso.internal`,
      password: crypto.randomUUID(),
      email_confirm: true,
      user_metadata: { is_demo: true, full_name: nom },
    });
    if (error || !data.user) throw error ?? new Error("membre de demo non cree");
    const { error: errProfil } = await admin.from("profiles").upsert({
      id: data.user.id, full_name: nom, company_name: "Studio Créatif MD", is_demo: true,
      demo_last_seen_at: new Date().toISOString(),
    });
    if (errProfil) throw errProfil;
    return data.user.id;
  };
  const thomasId = await creerMembre("Thomas Petit");
  const emmaId = await creerMembre("Emma Bernard");

  const { error: erreurEquipe } = await admin.from("team_members").insert([
    {
      owner_id: userId,
      email: "thomas.petit@studiocreatimd.fr",
      member_id: thomasId,
      role: "member",
      status: "active",
      invited_at: tsAgo(45),
      accepted_at: tsAgo(43),
      invite_token: crypto.randomUUID(),
      // Défaut le plus restrictif : tous les actes fermés (le gérant ouvre au besoin).
      permissions: {
        envoyer_devis: false,
        envoyer_facture: false,
        transmettre_pa: false,
        deposer_chorus: false,
        refuser_facture_recue: false,
      },
    },
    {
      owner_id: userId,
      email: "emma.bernard@studiocreatimd.fr",
      member_id: emmaId,
      role: "member",
      status: "active",
      invited_at: tsAgo(20),
      accepted_at: tsAgo(19),
      invite_token: crypto.randomUUID(),
      // Permissions différenciées pour rendre la fonctionnalité visible :
      // Emma peut envoyer devis et factures, Thomas garde le défaut (tout fermé).
      permissions: {
        envoyer_devis: true,
        envoyer_facture: true,
        transmettre_pa: false,
        deposer_chorus: false,
        refuser_facture_recue: false,
      },
    },
  ]);
  if (erreurEquipe) throw erreurEquipe;

  // Devis attribues aux membres, coherents avec leurs droits : Emma (droit d envoi)
  // porte les devis envoye et vu, Thomas (sans droit d envoi) le brouillon.
  for (const [numeros, auteur] of [
    [jeu.auteurs.emma, emmaId],
    [jeu.auteurs.thomas, thomasId],
  ] as const) {
    const { error: errAuteur } = await admin
      .from("proposals")
      .update({ created_by: auteur })
      .eq("user_id", userId)
      .in("proposal_number", [...numeros]);
    if (errAuteur) throw errAuteur;
  }

  // 6. Facture récurrente (maintenance StartupX), émise le 1er de chaque mois.
  const aujourdhui = daysAgo(0);
  const [aa, mm] = [Number(aujourdhui.slice(0, 4)), Number(aujourdhui.slice(5, 7))];
  const premierDuMoisSuivant = mm === 12 ? `${aa + 1}-01-01` : `${aa}-${String(mm + 1).padStart(2, "0")}-01`;
  const debutContrat = `${mm === 12 ? aa : aa - 1}-${String(mm === 12 ? 1 : mm + 1).padStart(2, "0")}-01`;
  await admin.from("recurring_invoices").insert(avecNatures([
    {
      user_id: userId,
      client_name: "Lucas Petit",
      client_email: "hello@startupx.io",
      client_company: "StartupX",
      client_address: "12 rue du Faubourg, 75011 Paris",
      client_siren: "903456712",
      items: [
        { id: crypto.randomUUID(), description: "Maintenance et support technique mensuel", quantity: 1, unit: "forfait", unit_price: 400, total: 400 },
      ],
      tva_rate: 0,
      payment_terms: "30 jours net",
      notes: `Contrat de maintenance signé le ${debutContrat.split("-").reverse().join("/")}`,
      interval: "monthly",
      day_of_month: 1,
      next_billing_date: premierDuMoisSuivant,
      active: true,
    },
  ]));

  // 7. Modèles de devis (alignés sur le catalogue)
  await admin.from("proposal_templates").insert(avecNatures([
    {
      user_id: userId,
      created_by: userId,
      name: "Identité visuelle complète",
      description: "Audit + logo + charte + maquettes + droits. Modèle standard mission de branding.",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX complet", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Création logo + charte graphique", quantity: 1, unit: "forfait", unit_price: 1800, total: 1800 },
        { id: crypto.randomUUID(), description: "Maquettes Figma (wireframes → haute fidélité)", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + print + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      tva_rate: 0,
      payment_terms: "30% à la commande, 70% à la livraison, Pénalités : 3× taux légal",
      notes: "Inclut 2 cycles de révisions. Délai : 5 semaines.",
    },
    {
      user_id: userId,
      created_by: userId,
      name: "Refonte site web complète",
      description: "Audit → refonte UI → landing page. Sites vitrines et sites d'entreprise.",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX complet", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Refonte UI site web", quantity: 1, unit: "forfait", unit_price: 2000, total: 2000 },
        { id: crypto.randomUUID(), description: "Landing page complète (page d'acquisition)", quantity: 1, unit: "forfait", unit_price: 1500, total: 1500 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      tva_rate: 0,
      payment_terms: "40% à la commande, 60% à la livraison",
      notes: "Délai : 4 semaines. Hébergement et nom de domaine non inclus.",
    },
    {
      user_id: userId,
      created_by: userId,
      name: "Accompagnement mensuel UX/design",
      description: "Consulting + retouches. Pour startups et équipes produit.",
      items: [
        { id: crypto.randomUUID(), description: "Consulting UX / design, Sessions mensuelles", quantity: 8, unit: "heure", unit_price: 150, total: 1200 },
        { id: crypto.randomUUID(), description: "Retouches et révisions, Livrables du mois", quantity: 4, unit: "heure", unit_price: 90, total: 360 },
      ],
      tva_rate: 0,
      payment_terms: "Paiement mensuel, Préavis 1 mois",
      notes: "Engagement minimum 3 mois. Sessions en visio ou présentiel Paris.",
    },
  ]));

  // 8. Plateforme Agréée (Super PDP) : raccordement FICTIF + données pour peupler
  //    les écrans de la réforme 2026 (Factures reçues, Déclarations, Achats à
  //    l'étranger). Rien n'est jamais envoyé à la vraie Plateforme Agréée : le
  //    jeton est fictif et tous les chemins d'appel sont gardés par estCompteDemo.
  await admin.from("superpdp_connections").insert({
    user_id: userId,
    refresh_token: JETON_DEMO,
    session_status: "verified",
    company_number: "821347561",
    company_number_scheme: "fr_siren",
    company_id: "DEMO-000000009",
    directory_id: "demo-annuaire",
    directory_address: "0225:821347561_000000009",
    connected_at: tsAgo(370),
    last_sync_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  // Identifiants PA fictifs, larges et aléatoires : l'id est clé primaire sans
  // valeur par défaut, deux démos ne doivent jamais entrer en collision.
  const paId = () => 700_000_000_000 + Math.floor(Math.random() * 90_000_000_000);

  // Factures REÇUES (direction "in") → écran « Factures reçues ».
  await admin.from("superpdp_invoices").insert([
    {
      id: paId(), user_id: userId, direction: "in", processing_rule: "B2B",
      number: `IMP-${an(daysAgo(6))}-0453`, issue_date: daysAgo(6), payment_due_date: daysFromNow(24),
      currency_code: "EUR", seller_name: "Imprimerie Gutenberg", buyer_name: "Studio Créatif MD",
      total_without_vat: 480, total_vat: 96, total_with_vat: 576, amount_due: 576,
      last_status_code: "fr:200", received_at: tsAgo(6),
    },
    {
      id: paId(), user_id: userId, direction: "in", processing_rule: "B2B",
      number: `CLD-${an(daysAgo(2))}-99821`, issue_date: daysAgo(2), payment_due_date: daysFromNow(28),
      currency_code: "EUR", seller_name: "Hébergement Cloud FR", buyer_name: "Studio Créatif MD",
      total_without_vat: 89, total_vat: 17.8, total_with_vat: 106.8, amount_due: 106.8,
      last_status_code: "fr:200", received_at: tsAgo(2),
    },
    {
      id: paId(), user_id: userId, direction: "in", processing_rule: "B2B",
      number: `FL-${an(daysAgo(24))}-0071`, issue_date: daysAgo(24), payment_due_date: daysAgo(5),
      currency_code: "EUR", seller_name: "Fournitures Léon", buyer_name: "Studio Créatif MD",
      total_without_vat: 1240, total_vat: 248, total_with_vat: 1488, amount_due: 1488,
      last_status_code: "fr:210", received_at: tsAgo(24),
    },
  ]);

  // Un acompte puis son solde, tels que la plateforme les livre (format
  // vérifié contre son schéma par le banc d'essai) : le solde reprend le total,
  // annonce le déjà-versé (BT-113) et cite l'acompte (BT-25). Le journal des
  // achats doit solder l'avance et ne pas déduire deux fois la TVA.
  const menuiserie = { nom: "Menuiserie Arnaud", siren: "512345675" };
  await admin.from("superpdp_invoices").insert([
    ligneSuperpdp({ numero: `MA-${an(daysAgo(30))}-AC07`, date: daysAgo(30), fournisseur: menuiserie, type: 386, statut: "fr:212",
      lignes: [{ libelle: "Acompte 25 % agencement atelier", ht: 1000, taux: 20 }] }, userId, paId(), "Studio Créatif MD"),
    ligneSuperpdp({ numero: `MA-${an(daysAgo(4))}-0118`, date: daysAgo(4), fournisseur: menuiserie, type: 380,
      lignes: [{ libelle: "Agencement atelier, solde", ht: 3000, taux: 20 }], dejaVerse: 1200,
      precedentes: [{ numero: `MA-${an(daysAgo(30))}-AC07`, type: 386 }] }, userId, paId(), "Studio Créatif MD"),
  ]);

  // Factures émises déjà transmises à la Plateforme Agréée, à leur date
  // d'émission, avec leur ligne miroir "out" : une vraie entreprise transmet en
  // émettant. Le 07/12/2026, seules deux l'étaient et la liste annonçait
  // « 16 à transmettre », un arriéré qui n'a aucun sens dans une vitrine. La
  // facture B2G passe par Chorus Pro (chorus_pro_ref), pas par la plateforme.
  const { data: dejaEmises } = await admin
    .from("invoices")
    .select("id, invoice_number, total_ttc, client_company, status, issue_date, chorus_pro_ref")
    .eq("user_id", userId)
    .in("status", ["sent", "paid"]);
  for (const fac of (dejaEmises ?? []).filter((f) => !f.chorus_pro_ref)) {
    const mirId = paId();
    const statut = fac.status === "paid" ? "fr:212" : "fr:202"; // encaissée / reçue par le client
    const { error: errPa } = await admin
      .from("invoices")
      .update({ superpdp_invoice_id: mirId, superpdp_status: statut, superpdp_status_date: `${fac.issue_date}T10:00:00.000Z` })
      .eq("id", fac.id);
    if (errPa) throw errPa;
    await admin.from("superpdp_invoices").insert({
      id: mirId, user_id: userId, direction: "out", processing_rule: "B2B",
      number: fac.invoice_number, issue_date: fac.issue_date,
      currency_code: "EUR", seller_name: "Studio Créatif MD",
      buyer_name: fac.client_company ?? "Client",
      total_with_vat: fac.total_ttc ?? null, amount_due: fac.total_ttc ?? null,
      last_status_code: statut, synced_at: now.toISOString(),
    });
  }

  // Achats internationaux → écran « Achats à l'étranger », avec les trois états,
  // dont le nouvel « action_requise » (facture hors délai de déclaration).
  await admin.from("superpdp_achats_int").insert([
    {
      user_id: userId, fournisseur_nom: "Kreativ Software GmbH", fournisseur_pays: "DE",
      fournisseur_tva: "DE811569869", numero: `RE-${an(daysAgo(12))}-2043`, date_facture: daysAgo(12),
      categorie: "services", devise: "EUR", montant_ht: 2400, taux_tva: 0, montant_tva: 0,
      superpdp_id: paId(), transmission_status: "transmis", transmitted_at: tsAgo(11), retry_count: 0,
      // Accusé de déclaration fictif : sans lui, l'écran compte « Déclarés 0 » (07/12/2026).
      ppf_ereporting_id: 900_000 + Math.floor(Math.random() * 90_000), declared_at: tsAgo(10),
    },
    {
      user_id: userId, fournisseur_nom: "Studio Milano SRL", fournisseur_pays: "IT",
      fournisseur_tva: "IT12345678903", numero: `FT-${an(daysAgo(3))}-118`, date_facture: daysAgo(3),
      categorie: "biens", devise: "EUR", montant_ht: 1800, taux_tva: 0, montant_tva: 0,
      transmission_status: "en_attente", retry_count: 1,
      transmission_error: "La Plateforme Agréée n'accepte pas encore cette déclaration (fenêtre de déclaration). L'achat est conservé et sera retransmis automatiquement.",
    },
    {
      user_id: userId, fournisseur_nom: "Meble Kowalski Sp. z o.o.", fournisseur_pays: "PL",
      fournisseur_tva: "PL1234567890", numero: `FV/${an(daysAgo(78))}/${daysAgo(78).slice(5, 7)}/00512`, date_facture: daysAgo(78),
      categorie: "biens", devise: "EUR", montant_ht: 3200, taux_tva: 0, montant_tva: 0,
      transmission_status: "action_requise", retry_count: 168,
      transmission_error: "Cette facture est hors du délai de déclaration accepté par la Plateforme Agréée. À régulariser avec votre comptable : un réessai automatique ne la fera pas passer.",
    },
  ]);

  // 9. Declaration URSSAF en mode SIMULATION (aucun appel a l'URSSAF) :
  //    categorie d'activite d'une graphiste en liberal, pour que le tableau de
  //    bord estime les cotisations du trimestre.
  await admin.from("urssaf_tdae_comptes").upsert(
    {
      user_id: userId,
      siret: "82134756100018",
      categorie_ca: "caPrestationAutres",
      periodicite: "T",
      debut_activite: "2021-03-01",
      acre: false,
      mandat_statut: "actif",
      mandat_signe_at: tsAgo(30),
      mode: "simulation",
    },
    { onConflict: "user_id" },
  );

  // 10. Expert-comptable : un compte systeme Cabinet Martel, cree une seule
  //     fois puis partage par toutes les demos (il n'est pas marque is_demo,
  //     le menage ne l'efface donc pas), et un message ouvert pour ce client.
  //     Le message disparait avec le compte de demo (cle etrangere en cascade).
  const CABINET_DEMO = "cabinet.martel@demo.getdeviso.fr";
  const trouverCabinet = async () =>
    (await admin.from("profiles").select("id").eq("email", CABINET_DEMO).maybeSingle()).data?.id ?? null;
  let cabinetId = await trouverCabinet();
  if (!cabinetId) {
    const { data: cree } = await admin.auth.admin.createUser({
      email: CABINET_DEMO,
      password: crypto.randomUUID(),
      email_confirm: true,
    });
    if (cree?.user) {
      await admin
        .from("profiles")
        .upsert({ id: cree.user.id, email: CABINET_DEMO, full_name: "Claire Martel", company_name: "Cabinet Martel" }, { onConflict: "id" });
    }
    // Deux demos lancees en meme temps : la seconde creation echoue, on relit.
    cabinetId = cree?.user?.id ?? (await trouverCabinet());
  }
  if (cabinetId) {
    await creerSignalement(
      admin,
      cabinetId,
      userId,
      `Il manque le justificatif de paiement de la facture ${jeu.numeroFactureMairie} (Mairie de Saint-Cloud). Peux-tu l'ajouter avant la clôture du trimestre ?`,
    );
  }

  return ecartsDemo;
}

// ─── Handler ──────────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const admin = createAdminClient();

  // Ménage opportuniste : le cron Vercel ne passe qu'une fois par jour (limite
  // du plan Hobby). En purgeant ici, les comptes expirés disparaissent au rythme
  // du trafic, et non 24 h plus tard. Non bloquant en cas d'échec.
  try {
    const purge = await purgeExpiredDemoAccounts(admin, { maxDeletions: 10 });
    if (purge.errors > 0) {
      console.error(`[demo] purge : ${purge.errors} suppression(s) en échec`);
    }
  } catch (e) {
    console.error("[demo] purge ignorée :", e);
  }

  // ── Rate limit : 3 démos par IP par heure ────────────────────────────────
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  const { data: rateRows } = await admin
    .from("demo_rate_limits")
    .select("count")
    .eq("ip", ip)
    .gte("window_start", oneHourAgo);

  const totalAttempts = (rateRows ?? []).reduce((sum, r) => sum + (r.count ?? 1), 0);

  // 10/h et non 3/h : derrière un NAT opérateur (mobile, réseau d'entreprise),
  // de nombreux visiteurs partagent la même IP publique. Une limite trop basse
  // bloquerait des prospects légitimes. Le risque reste borné : les comptes
  // sont purgés au bout de 2 h, à chaque lancement de démo.
  if (totalAttempts >= 10) {
    return NextResponse.json(
      {
        error:
          "Trop de démos lancées depuis cette connexion internet. Réessayez dans une heure, ou créez un compte d'essai gratuit.",
      },
      { status: 429 }
    );
  }

  // Enregistrer cette tentative
  await admin
    .from("demo_rate_limits")
    .insert({ ip, window_start: new Date().toISOString(), count: 1 })
    .then(() => {
      // Nettoyage des entrées > 2h en arrière-plan
      admin
        .from("demo_rate_limits")
        .delete()
        .lt("window_start", new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString())
        .then(() => {});
    });

  // Générer un email unique pour le compte démo
  const demoId = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const demoEmail = `demo_${demoId}@deviso.internal`;
  const demoPassword = crypto.randomUUID(); // mot de passe aléatoire unique, usage unique

  // Créer le compte avec mot de passe (nécessaire pour le sign-in direct)
  const { data: newUser, error: createError } =
    await admin.auth.admin.createUser({
      email: demoEmail,
      password: demoPassword,
      email_confirm: true,
      user_metadata: { is_demo: true, full_name: "Marie Durand" },
    });

  if (createError || !newUser.user) {
    console.error("[demo/start] createUser:", createError);
    return NextResponse.json(
      { error: "Impossible de créer le compte démo" },
      { status: 500 }
    );
  }

  const userId = newUser.user.id;

  // Seed les données
  // Un remplissage en echec donnait une demo a moitie vide, visible seulement
  // dans les journaux du serveur. Il remonte desormais a Sentry et a test:demo.
  let ecartsDemo: string[] = [];
  try {
    ecartsDemo = await seedDemoData(userId);
  } catch (e: any) {
    console.error("[demo/start] seedDemoData:", e);
    Sentry.captureException(e);
    ecartsDemo = ["remplissage de la demo en echec : " + (e?.message ?? String(e))];
  }

  // Sign-in via REST API pour obtenir les tokens JWT
  const signInRes = await fetch(
    `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      },
      body: JSON.stringify({ email: demoEmail, password: demoPassword }),
    }
  );

  if (!signInRes.ok) {
    const errText = await signInRes.text();
    return NextResponse.json(
      { error: `Sign-in démo échoué: ${errText}` },
      { status: 500 }
    );
  }

  const { access_token, refresh_token } = await signInRes.json();

  return NextResponse.json({ access_token, refresh_token, ecartsDemo });
}
