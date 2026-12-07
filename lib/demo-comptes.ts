/**
 * Remise à neuf des deux comptes de démonstration « à rendez-vous » (07/12/2026) :
 *   - Atelier Lumière, compte de test du bac à sable Super PDP, rattaché au
 *     cabinet de démonstration ;
 *   - le cabinet de démonstration et ses trois dossiers (Boulangerie Durand
 *     verte, Studio Lumen orange, Ferrand Rénovation rouge).
 *
 * Pourquoi. Les deux jeux étaient semés une fois par script, à dates figées ou
 * calculées le jour du semis. Ils vieillissaient : deux semaines après, Atelier
 * Lumière comptait 37 factures en retard (plus les restes des tests Super PDP)
 * et la boulangerie, censée être le dossier impeccable, passait « À surveiller ».
 * Selim a choisi un bouton dans l'administration (option B), à cliquer avant un
 * rendez-vous ; les scripts appellent le même code.
 *
 * Mêmes règles que la démo publique (lib/demo-jeu.ts, garde test:demo-jeu) :
 * tout est calculé depuis l'instant de la remise à neuf, numéros au format de
 * l'application par année et dans l'ordre des dates, brouillons sans numéro,
 * compteurs `document_sequences` remis au niveau de ce qui est écrit, au plus
 * 3 factures en retard sauf le dossier orange voulu par le cockpit.
 *
 * Ce que ce code NE fait jamais :
 *   - aucun appel à Super PDP, Chorus Pro, Stripe ni courriel : écritures en
 *     base seulement ;
 *   - le raccordement Super PDP d'Atelier Lumière (bac à sable réel) n'est pas
 *     touché, et ses factures ne reçoivent pas de faux identifiant de
 *     plateforme : la synchronisation nocturne interrogerait Super PDP avec ;
 *   - un compte dont l'identité ne correspond pas est refusé avant tout effacement.
 *
 * Imports relatifs seulement : les scripts Node (scripts/semis-*.mjs) lisent ce
 * fichier directement, sans résolution de l'alias « @/ ».
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomInt, randomUUID } from "node:crypto";
import { deduireCategorie } from "./nature-operation.ts";
import { ventilationTva } from "./tva.ts";

const JOUR = 86_400_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const pad3 = (n: number) => String(n).padStart(3, "0");

/** Date AAAA-MM-JJ à Paris (le jour que voit l'utilisateur). */
export function dateParis(t: Date): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
}
const plusJours = (s: string, n: number) => new Date(new Date(`${s}T12:00:00Z`).getTime() + n * JOUR).toISOString().slice(0, 10);

export type Sequence = { doc_type: "invoice" | "proposal"; year: number; last_seq: number };

/** Compteurs au niveau des numéros écrits (« AAAA-NNN » ou « D-AAAA-NNN »). */
function compteurs(numeros: (string | null)[], doc_type: Sequence["doc_type"]): Sequence[] {
  const max = new Map<number, number>();
  for (const n of numeros) {
    const m = n?.match(/(\d{4})-(\d+)$/);
    if (!m) continue;
    const an = Number(m[1]);
    max.set(an, Math.max(max.get(an) ?? 0, Number(m[2])));
  }
  return [...max.entries()].map(([year, last_seq]) => ({ doc_type, year, last_seq }));
}

// =============================================================================
// Atelier Lumière
// =============================================================================

export const ATELIER = {
  id: "ac3abc18-d1ee-4b21-b0ec-bf6f17767e31",
  email: "superpdp-test@getdeviso.fr",
  company_name: "Atelier Lumière",
};
// Compte réel de Selim : jamais, quoi qu'il arrive.
const INTERDITS = new Set(["767be0c3-6978-4a43-a15f-454fa38146e3"]);

type Nature = "goods" | "services";
const CATALOGUE_ATELIER: { name: string; unit: string; unit_price: number; nature: Nature; type?: string }[] = [
  { name: "Reportage mariage - journée complète", unit: "forfait", unit_price: 1800, nature: "services" },
  { name: "Captation vidéo - journée", unit: "forfait", unit_price: 1200, nature: "services" },
  { name: "Captation vidéo événement - demi-journée", unit: "forfait", unit_price: 650, nature: "services" },
  { name: "Photo culinaire - menu restaurant", unit: "forfait", unit_price: 520, nature: "services" },
  { name: "Photographie de produit - lot 20 visuels", unit: "forfait", unit_price: 480, nature: "services" },
  { name: "Montage vidéo - jusqu'à 3 min", unit: "forfait", unit_price: 450, nature: "services" },
  { name: "Prise de vue drone", unit: "forfait", unit_price: 400, nature: "services" },
  { name: "Shooting immobilier / architecture", unit: "forfait", unit_price: 350, nature: "services" },
  { name: "Shooting portrait corporate", unit: "heure", unit_price: 250, nature: "services", type: "hourly" },
  { name: "Retouche photo - lot 10", unit: "forfait", unit_price: 150, nature: "services" },
  // Ventes de biens : objets livrés, pas une prestation.
  { name: "Tirage d'art encadré 40x60", unit: "pièce", unit_price: 180, nature: "goods" },
  { name: "Album photo mariage, 40 pages", unit: "pièce", unit_price: 350, nature: "goods" },
];
function ligneAtelier(nom: string, quantite: number) {
  const o = CATALOGUE_ATELIER.find((x) => x.name === nom);
  if (!o) throw new Error(`offre inconnue : ${nom}`);
  return { id: randomUUID(), description: o.name, quantity: quantite, unit: o.unit, unit_price: o.unit_price, total: r2(quantite * o.unit_price), nature: o.nature };
}

const CLIENTS_ATELIER = [
  { company: "Brasserie des Quais", name: "Brasserie des Quais", email: "contact@brasserie-quais.fr", siren: "978912301", street: "3 quai Richelieu", postcode: "33000", city: "Bordeaux" },
  { company: "Studio Nova SAS", name: "Studio Nova", email: "projets@studionova.fr", siren: "956789101", street: "9 rue Notre-Dame", postcode: "33000", city: "Bordeaux" },
  { company: "Æther Concept", name: "Boutique Æther", email: "contact@aether-concept.fr", siren: "967891201", street: "27 cours de la Libération", postcode: "33400", city: "Talence" },
  { company: "Horizon Immobilier", name: "Agence Horizon Immo", email: "contact@horizon-immo.fr", siren: "945678902", street: "40 avenue Pasteur", postcode: "33600", city: "Pessac" },
  { company: "Le Cèdre SARL", name: "Restaurant Le Cèdre", email: "resa@lecedre-bordeaux.fr", siren: "923456701", street: "18 quai des Chartrons", postcode: "33000", city: "Bordeaux" },
  { company: "Maison Perrin", name: "Maison Perrin", email: "hello@maisonperrin.fr", siren: "934567801", street: "5 avenue de la Libération", postcode: "33700", city: "Mérignac" },
  { company: "Domaine de Valmont SAS", name: "Domaine de Valmont", email: "contact@domaine-valmont.fr", siren: "912345600", street: "2 chemin des Vignes", postcode: "33330", city: "Saint-Émilion" },
  { company: "Lagarde Réceptions", name: "Événements Lagarde", email: "contact@lagarde-receptions.fr", siren: "989123401", street: "11 rue Carnot", postcode: "33130", city: "Bègles" },
];
type ClientAtelier = (typeof CLIENTS_ATELIER)[number];
const champsClient = (c: ClientAtelier) => ({
  client_name: c.name, client_email: c.email, client_company: c.company, client_siren: c.siren,
  client_street: c.street, client_postcode: c.postcode, client_city: c.city, client_country: "FR",
  client_address: `${c.street}, ${c.postcode} ${c.city}`,
});

// Paniers parcourus dans l'ordre : prestations seules, biens seuls (tirages
// vendus à une boutique) et factures mixtes (reportage + album).
const PANIERS: [string, number][][] = [
  [["Shooting portrait corporate", 2]],
  [["Prise de vue drone", 1], ["Shooting immobilier / architecture", 1]],
  [["Reportage mariage - journée complète", 1], ["Album photo mariage, 40 pages", 1]],
  [["Montage vidéo - jusqu'à 3 min", 1]],
  [["Tirage d'art encadré 40x60", 3]],
  [["Photo culinaire - menu restaurant", 1], ["Prise de vue drone", 1]],
  [["Photographie de produit - lot 20 visuels", 1]],
  [["Captation vidéo événement - demi-journée", 1]],
  [["Captation vidéo - journée", 1], ["Montage vidéo - jusqu'à 3 min", 1]],
  [["Retouche photo - lot 10", 2]],
  [["Shooting immobilier / architecture", 1], ["Tirage d'art encadré 40x60", 2]],
  [["Captation vidéo - journée", 1]],
];

// Devis : `cree`, `vu`, `signe` en jours avant aujourd'hui ; `valide` en jours
// après aujourd'hui. Un devis envoyé ou consulté n'est jamais déjà expiré.
const DEVIS_ATELIER = [
  { titre: "Reportage mariage + captation drone + album", client: "Domaine de Valmont SAS", lignes: [["Reportage mariage - journée complète", 1], ["Prise de vue drone", 1], ["Album photo mariage, 40 pages", 1]], statut: "signed", cree: 41, vu: 33, signe: 26, valide: -11 },
  { titre: "Captation vidéo soirée de gala", client: "Lagarde Réceptions", lignes: [["Captation vidéo - journée", 1], ["Montage vidéo - jusqu'à 3 min", 1]], statut: "signed", cree: 29, vu: 27, signe: 23, valide: 1 },
  { titre: "Shooting catalogue produits", client: "Studio Nova SAS", lignes: [["Photographie de produit - lot 20 visuels", 2]], statut: "sent", cree: 18, valide: 12 },
  { titre: "Reportage menu automne", client: "Æther Concept", lignes: [["Photo culinaire - menu restaurant", 1], ["Retouche photo - lot 10", 1]], statut: "viewed", cree: 14, vu: 9, valide: 16 },
  { titre: "Captation inauguration", client: "Brasserie des Quais", lignes: [["Captation vidéo événement - demi-journée", 1]], statut: "sent", cree: 6, valide: 24 },
  { titre: "Portraits équipe dirigeante, tirages pour l'accueil", client: "Maison Perrin", lignes: [["Shooting portrait corporate", 3], ["Tirage d'art encadré 40x60", 2]], statut: "draft", cree: 3, valide: 27 },
] as const;

export type ProfilVendeur = {
  full_name: string | null; company_name: string | null; siret: string | null; tva_number: string | null;
  address_street: string | null; address_postcode: string | null; address_city: string | null;
};

/**
 * Le jeu d'Atelier Lumière à l'instant `maintenant` : douze mois glissants de
 * factures (environ trois par mois, la plus récente en brouillon), six devis,
 * le catalogue, et les compteurs. Pur : aucun accès à la base.
 */
export function jeuAtelier(maintenant: Date, userId: string, profil: ProfilVendeur) {
  const aujourdhui = dateParis(maintenant);
  const [anJ, moisJ] = aujourdhui.split("-").map(Number);

  // Du 1er du même mois l'an dernier à aujourd'hui.
  const dates: string[] = [];
  for (let k = 0; k <= 12; k++) {
    const m0 = moisJ - 1 - 12 + k; // index de mois relatif à janvier de anJ
    const an = anJ + Math.floor(m0 / 12);
    const mois = ((m0 % 12) + 12) % 12;
    for (const j of [5 + (k % 3), 12 + (k % 4), 20 + (k % 3)]) {
      const d = `${an}-${String(mois + 1).padStart(2, "0")}-${String(j).padStart(2, "0")}`;
      if (d <= aujourdhui) dates.push(d);
    }
  }

  const vendeur = {
    seller_name: profil.full_name, seller_company: profil.company_name, seller_siren: (profil.siret ?? "").slice(0, 9) || null,
    seller_tva_number: profil.tva_number ?? null, seller_street: profil.address_street, seller_postcode: profil.address_postcode,
    seller_city: profil.address_city, seller_country: "FR",
  };
  const tot = (ts: string) => (ts > maintenant.toISOString() ? maintenant.toISOString() : ts);
  const parAn = new Map<number, number>();
  const factures = dates.map((d, i) => {
    const derniere = i === dates.length - 1;
    const payee = !derniere && plusJours(d, 30) < aujourdhui;
    const paidAt = payee ? plusJours(d, 15 + (i % 7)) : null;
    let numero: string | null = null;
    if (!derniere) {
      // Un brouillon n'a pas de numéro : il est attribué à l'émission.
      const an = Number(d.slice(0, 4));
      const n = (parAn.get(an) ?? 0) + 1;
      parAn.set(an, n);
      numero = `${an}-${pad3(n)}`;
    }
    const items = PANIERS[i % PANIERS.length].map(([nom, q]) => ligneAtelier(nom, q));
    const v = ventilationTva(items, 20);
    const categorie = deduireCategorie(items).categorie;
    if (!categorie) throw new Error("ligne sans nature");
    return {
      id: randomUUID(),
      user_id: userId,
      created_by: userId,
      invoice_number: numero,
      ...vendeur,
      ...champsClient(CLIENTS_ATELIER[i % CLIENTS_ATELIER.length]),
      items,
      total_ht: v.total_ht,
      tva_rate: 20,
      total_ttc: v.total_ttc,
      type_code: "380",
      invoice_type: "standard",
      operation_category: categorie,
      payment_on_debit: false,
      language: "fr",
      status: derniere ? "draft" : payee ? "paid" : "sent",
      issue_date: d,
      due_date: plusJours(d, 30),
      payment_terms: "30 jours net",
      paid_at: paidAt,
      payment_mode: payee ? (i % 5 === 0 ? "carte" : "virement") : null,
      reminder_count: 0,
      // Jamais après l'instant de la remise à neuf (brouillon du jour, la nuit).
      created_at: tot(`${d}T10:00:00Z`),
      updated_at: tot(`${paidAt ?? d}T10:00:00Z`),
    };
  });

  const ilYa = (j: number) => new Date(maintenant.getTime() - j * JOUR).toISOString();
  const dans = (j: number) => dateParis(new Date(maintenant.getTime() + j * JOUR));
  const parAnDevis = new Map<number, number>();
  const devis = [...DEVIS_ATELIER]
    .sort((a, b) => b.cree - a.cree)
    .map((x) => {
      const items = x.lignes.map(([nom, q]) => ligneAtelier(nom, q));
      const v = ventilationTva(items, 20);
      const an = Number(dateParis(new Date(maintenant.getTime() - x.cree * JOUR)).slice(0, 4));
      const n = (parAnDevis.get(an) ?? 0) + 1;
      parAnDevis.set(an, n);
      const vu = "vu" in x ? x.vu : undefined;
      const signe = "signe" in x ? x.signe : undefined;
      return {
        user_id: userId,
        created_by: userId,
        proposal_number: `D-${an}-${pad3(n)}`,
        title: x.titre,
        ...champsClient(CLIENTS_ATELIER.find((c) => c.company === x.client)!),
        items,
        total_ht: v.total_ht,
        tva_rate: 20,
        total_ttc: v.total_ttc,
        status: x.statut,
        valid_until: dans(x.valide),
        payment_terms: "30% à la commande, solde à la livraison",
        share_token: randomUUID(),
        viewed_at: vu ? ilYa(vu) : null,
        signed_at: signe ? ilYa(signe) : null,
        reminder_count: 0,
        created_at: ilYa(x.cree),
        updated_at: ilYa(signe ?? vu ?? x.cree),
      };
    });

  const catalogue = CATALOGUE_ATELIER.map((o) => ({ user_id: userId, name: o.name, description: null, unit: o.unit, unit_price: o.unit_price, type: o.type ?? "fixed", nature: o.nature }));
  const sequences = [
    ...compteurs(factures.map((f) => f.invoice_number), "invoice"),
    ...compteurs(devis.map((d) => d.proposal_number), "proposal"),
  ];
  return { aujourdhui, factures, devis, catalogue, sequences };
}

type Admin = SupabaseClient;

/**
 * Efface les factures, devis, offres, factures récurrentes et compteurs
 * d'Atelier Lumière (en base seulement), puis ressème le jeu du jour. Ne touche
 * pas : profil, raccordement Super PDP, factures reçues, achats à l'étranger,
 * contacts, rattachement au cabinet.
 */
export async function remettreAtelierLumiere(admin: Admin, maintenant = new Date(), { essai = false } = {}) {
  if (INTERDITS.has(ATELIER.id)) throw new Error("compte interdit");
  const { data: u, error: eU } = await admin.auth.admin.getUserById(ATELIER.id);
  if (eU || !u?.user) throw new Error(`Atelier Lumière introuvable : ${eU?.message ?? "aucun compte"}`);
  const { data: profil } = await admin
    .from("profiles")
    .select("id, company_name, full_name, siret, address_street, address_postcode, address_city, tva_number")
    .eq("id", ATELIER.id)
    .single();
  if (u.user.email !== ATELIER.email || profil?.company_name !== ATELIER.company_name) {
    throw new Error(`Identité inattendue (${u.user.email} / ${profil?.company_name}) : abandon, rien n'a été effacé.`);
  }

  const jeu = jeuAtelier(maintenant, ATELIER.id, profil as ProfilVendeur);
  const resume = {
    factures: jeu.factures.length,
    enRetard: jeu.factures.filter((f) => f.status === "sent" && f.due_date < jeu.aujourdhui).length,
    devis: jeu.devis.length,
    offres: jeu.catalogue.length,
    premiere: jeu.factures[0]?.invoice_number,
    derniere: jeu.factures.filter((f) => f.invoice_number).at(-1)?.invoice_number,
  };
  if (essai) return resume;

  // invoices.proposal_id est en ON DELETE SET NULL : l'ordre est indifférent.
  for (const table of ["invoices", "proposals", "service_catalog", "recurring_invoices", "document_sequences"]) {
    const { error } = await admin.from(table).delete().eq("user_id", ATELIER.id);
    if (error) throw new Error(`purge ${table} : ${error.message}`);
  }
  const { error: eC } = await admin.from("service_catalog").insert(jeu.catalogue);
  if (eC) throw new Error(`catalogue : ${eC.message}`);
  const { error: eF } = await admin.from("invoices").insert(jeu.factures);
  if (eF) throw new Error(`factures : ${eF.message}`);
  const { error: eD } = await admin.from("proposals").insert(jeu.devis);
  if (eD) throw new Error(`devis : ${eD.message}`);
  // Compteurs au niveau de ce qui vient d'être écrit (CLAUDE.md « Un compteur
  // ne sait pas ce qui existe déjà »).
  const { error: eS } = await admin
    .from("document_sequences")
    .upsert(jeu.sequences.map((s) => ({ user_id: ATELIER.id, ...s })), { onConflict: "user_id,doc_type,year" });
  if (eS) throw new Error(`compteurs : ${eS.message}`);
  return resume;
}

// =============================================================================
// Cabinet de démonstration
// =============================================================================

export const JETON_DEMO = "demo-fictif-jamais-utilise"; // = lib/superpdp.ts

export const CABINET_DEMO = {
  email: "deviso-demo-cabinet@example.com",
  full_name: "Claire Lefèvre",
  company_name: "Cabinet Lefèvre Conseil",
  siret: "91234567800029",
  address: "14 cours de l'Intendance, 33000 Bordeaux",
};

export type CleDossier = "boulangerie" | "studio" | "renovation";
export const DOSSIERS_DEMO: {
  cle: CleDossier; email: string; full_name: string; company_name: string; siret: string; address: string;
  tva_periodicite: string; tva_regime: string; raccorde: boolean; trou?: boolean;
}[] = [
  // VERT : raccordée, TVA à trois taux, un avoir.
  { cle: "boulangerie", email: "deviso-demo-boulangerie@example.com", full_name: "Marc Durand", company_name: "Boulangerie Durand", siret: "84123657800016", address: "3 place du Marché, 33850 Léognan", tva_periodicite: "monthly", tva_regime: "reduit", raccorde: true },
  // ORANGE : raccordé, un litige, impayés, inactif depuis deux mois.
  { cle: "studio", email: "deviso-demo-studio@example.com", full_name: "Inès Garnier", company_name: "Studio Lumen", siret: "88765432100017", address: "27 rue Sainte-Catherine, 33000 Bordeaux", tva_periodicite: "quarterly", tva_regime: "normal", raccorde: true },
  // ROUGE : non raccordée, une facture sans SIREN, un trou de numérotation.
  { cle: "renovation", email: "deviso-demo-renovation@example.com", full_name: "Paul Ferrand", company_name: "Ferrand Rénovation", siret: "79345612800024", address: "8 avenue de la Libération, 33600 Pessac", tva_periodicite: "simplified", tva_regime: "intermediaire", raccorde: false, trou: true },
];

type ClientCab = { contact: string; email: string; societe?: string; siren?: string | null; adresse: string };
const HOTEL: ClientCab = { contact: "Sylvie Morin", email: "achats@hotel-medoc.example.com", societe: "Hôtel Le Médoc", siren: "512398741", adresse: "2 allée de Tourny, 33000 Bordeaux" };
const TREILLE: ClientCab = { contact: "Julien Roux", email: "julien@latreille.example.com", societe: "Restaurant La Treille", siren: "830145962", adresse: "11 rue du Pas-Saint-Georges, 33000 Bordeaux" };
const AGENCE: ClientCab = { contact: "Nadia Benali", email: "nadia@agence-cap.example.com", societe: "Agence Cap Ouest", siren: "752190384", adresse: "5 quai des Chartrons, 33000 Bordeaux" };
const VIGNOBLE: ClientCab = { contact: "Henri Castel", email: "contact@chateau-castel.example.com", societe: "Château Castel", siren: "394512876", adresse: "Route des Graves, 33650 Martillac" };
const SCI: ClientCab = { contact: "Gérard Lamy", email: "gerant@sci-tilleuls.example.com", societe: "SCI Les Tilleuls", siren: null, adresse: "40 rue des Tilleuls, 33400 Talence" };
const PARTICULIER: ClientCab = { contact: "Anne Dupuis", email: "anne.dupuis@example.com", adresse: "6 impasse des Lilas, 33170 Gradignan" };
const AGENCE_IMMO: ClientCab = { contact: "Thomas Vidal", email: "t.vidal@immo-graves.example.com", societe: "Immo des Graves", siren: "481236590", adresse: "9 place de la Mairie, 33850 Léognan" };

type LigneCab = [string, number, number, number, Nature];
type Scenario = { jours: number; client: ClientCab; lignes: LigneCab[]; statut: "paid" | "sent"; pa?: string | null; id?: string; avoirDe?: string };

function scenario(cle: CleDossier): Scenario[] {
  const L: Scenario[] = [];
  if (cle === "boulangerie") {
    // Livraisons régulières sur 13 mois, trois taux. Un avoir (geste commercial).
    for (let j = 390, i = 0; j >= 0; j -= 26, i++) {
      const recent = j <= 60;
      L.push({
        jours: j,
        client: i % 2 ? TREILLE : HOTEL,
        lignes: [
          ["Pains et viennoiseries, livraisons du mois", 1, 640 + (i % 4) * 55, 5.5, "goods"],
          // Buffet servi sur place et location : des prestations de services.
          ...(i % 3 === 0 ? [["Buffet traiteur servi, séminaire", 1, 480, 10, "services"] as LigneCab] : []),
          ...(i % 4 === 0 ? [["Location de vaisselle", 1, 90, 20, "services"] as LigneCab] : []),
        ],
        statut: j > 35 ? "paid" : "sent",
        pa: recent ? (j > 35 ? "fr:212" : "fr:203") : null,
        id: i === 9 ? "AVOIR_CIBLE" : undefined,
      });
    }
    L.push({ jours: 100, client: HOTEL, lignes: [["Geste commercial, livraison incomplète", 1, 120, 5.5, "goods"]], statut: "paid", avoirDe: "AVOIR_CIBLE" });
  }
  if (cle === "studio") {
    // Prestations mensuelles jusqu'il y a deux mois, puis plus rien.
    for (let j = 380, i = 0; j >= 62; j -= 31, i++) {
      L.push({
        jours: j,
        client: i % 2 ? AGENCE : VIGNOBLE,
        lignes: [["Identité visuelle et déclinaisons", 1, 1200 + (i % 3) * 300, 20, "services"]],
        statut: j > 90 ? "paid" : "sent",
        pa: j <= 90 ? (j <= 70 ? "fr:207" : "fr:203") : null,
      });
    }
  }
  if (cle === "renovation") {
    for (let j = 370, i = 0; j >= 0; j -= 34, i++) {
      L.push({
        jours: j,
        client: i % 3 === 2 ? PARTICULIER : AGENCE_IMMO,
        lignes: [
          ["Travaux de rénovation, salle d'eau", 1, 2400 + (i % 3) * 400, 10, "services"],
          // Fournitures posées dans le cadre des travaux : accessoires de la
          // prestation, pas une vente de biens distincte.
          ["Fournitures et matériaux posés", 1, 650, 20, "services"],
        ],
        statut: j > 35 ? "paid" : "sent",
      });
    }
    L.push({ jours: 12, client: SCI, lignes: [["Réfection de toiture, lot 2", 1, 3800, 10, "services"]], statut: "sent" });
  }
  return L;
}

export const CATALOGUES_DEMO: Record<CleDossier, { name: string; unit: string; unit_price: number; nature: Nature }[]> = {
  boulangerie: [
    { name: "Pains et viennoiseries, livraison", unit: "livraison", unit_price: 640, nature: "goods" },
    { name: "Buffet traiteur servi", unit: "forfait", unit_price: 480, nature: "services" },
    { name: "Location de vaisselle", unit: "forfait", unit_price: 90, nature: "services" },
  ],
  studio: [
    { name: "Identité visuelle et déclinaisons", unit: "forfait", unit_price: 1200, nature: "services" },
    { name: "Direction artistique, journée", unit: "jour", unit_price: 550, nature: "services" },
  ],
  renovation: [
    { name: "Travaux de rénovation, salle d'eau", unit: "forfait", unit_price: 2400, nature: "services" },
    { name: "Réfection de toiture", unit: "forfait", unit_price: 3800, nature: "services" },
    { name: "Vente de carrelage, sans pose", unit: "m²", unit_price: 38, nature: "goods" },
  ],
};

/**
 * Les factures d'un dossier du cabinet à l'instant `maintenant`. Numérotées
 * comme Deviso (« AAAA-NNN », une série par an partagée par factures et avoirs,
 * ordre chronologique, année du jour à Paris). Ferrand reçoit un trou de
 * numérotation intérieur, dans l'année qui compte le plus de factures : un
 * trou en début ou en fin de série ne serait pas détecté par le cockpit, et
 * l'ancien script le perçait dans l'année en cours, vide en janvier.
 */
export function jeuDossier(cle: CleDossier, maintenant: Date, userId: string) {
  const jourIso = (n: number) => dateParis(new Date(maintenant.getTime() - n * JOUR));
  const tsIso = (n: number) => new Date(maintenant.getTime() - n * JOUR).toISOString();

  const parAn = new Map<number, number>();
  let numerotees = scenario(cle)
    .sort((a, b) => b.jours - a.jours)
    .map((o) => {
      const an = Number(jourIso(o.jours).slice(0, 4));
      const n = (parAn.get(an) ?? 0) + 1;
      parAn.set(an, n);
      return { ...o, an, n };
    });
  if (DOSSIERS_DEMO.find((d) => d.cle === cle)?.trou) {
    const [annee, total] = [...parAn.entries()].sort((a, b) => b[1] - a[1])[0];
    const apres = Math.floor(total / 2);
    numerotees = numerotees.map((o) => (o.an === annee && o.n > apres ? { ...o, n: o.n + 1 } : o));
  }

  const ids = new Map<string, string>();
  for (const o of numerotees) if (o.id) ids.set(o.id, randomUUID());
  const factures = numerotees.map((o) => {
    const items = o.lignes.map(([description, quantity, unit_price, tva_rate, nature]) => ({
      id: randomUUID(), description, quantity, unit: "unité", unit_price, total: r2(quantity * unit_price), tva_rate, nature,
    }));
    const categorie = deduireCategorie(items).categorie;
    // Facture mixte : jamais transmise (la plateforme ne la traite pas).
    const pa = categorie === "mixed" ? null : o.pa ?? null;
    const ht = r2(items.reduce((s, l) => s + l.total, 0));
    const parTaux = new Map<number, number>();
    for (const l of items) parTaux.set(l.tva_rate, (parTaux.get(l.tva_rate) ?? 0) + l.total);
    const tva = r2([...parTaux.entries()].reduce((s, [t, b]) => s + r2((b * t) / 100), 0));
    const estAvoir = !!o.avoirDe;
    return {
      id: o.id ? ids.get(o.id)! : randomUUID(),
      user_id: userId,
      created_by: userId,
      invoice_number: `${o.an}-${pad3(o.n)}`,
      client_name: o.client.contact,
      client_email: o.client.email,
      client_company: o.client.societe ?? null,
      client_siren: o.client.siren ?? null,
      client_address: o.client.adresse,
      client_country: "FR",
      items,
      total_ht: ht,
      tva_rate: items[0].tva_rate,
      total_ttc: r2(ht + tva),
      status: o.statut,
      issue_date: jourIso(o.jours),
      due_date: jourIso(o.jours - 30),
      paid_at: o.statut === "paid" ? tsIso(Math.max(o.jours - 20, 0)) : null,
      payment_terms: "30 jours net",
      invoice_type: estAvoir ? "avoir" : "standard",
      type_code: estAvoir ? "381" : "380",
      linked_invoice_id: o.avoirDe ? ids.get(o.avoirDe)! : null,
      operation_category: categorie,
      payment_on_debit: false,
      reminder_count: 0,
      superpdp_status: pa,
      superpdp_status_date: pa ? tsIso(Math.max(o.jours - 1, 0)) : null,
      created_at: tsIso(o.jours),
      updated_at: tsIso(Math.max(o.jours - 20, 0)),
    };
  });
  return { aujourdhui: dateParis(maintenant), factures, sequences: compteurs(factures.map((f) => f.invoice_number), "invoice") };
}

/** Retrouve un compte du jeu par son adresse ; refuse tout compte qui n'en serait pas un. */
async function compteDemo(admin: Admin, email: string, company_name: string): Promise<string> {
  const { data, error } = await admin.from("profiles").select("id, is_demo, company_name").eq("email", email);
  if (error) throw new Error(`${email} : ${error.message}`);
  if (!data?.length) throw new Error(`${email} introuvable : lancer une fois scripts/semis-cabinet-demo.mjs pour créer les comptes.`);
  if (data.length > 1) throw new Error(`${email} : plusieurs profils, abandon.`);
  const p = data[0];
  if (!p.is_demo || p.company_name !== company_name) throw new Error(`${email} n'est pas un compte de ce jeu de démonstration : abandon.`);
  return p.id as string;
}

/**
 * Remet à neuf le cabinet de démonstration : les factures, offres,
 * raccordements fictifs, compteurs et liens au cabinet des trois dossiers, le
 * code d'invitation en attente, le signalement ouvert et le journal des accès.
 * Les comptes doivent exister (créés par scripts/semis-cabinet-demo.mjs, qui
 * gère leur mot de passe). Atelier Lumière, aussi rattaché au cabinet, n'est
 * pas touché ici.
 */
export async function remettreCabinetDemo(admin: Admin, maintenant = new Date()) {
  const cabinetId = await compteDemo(admin, CABINET_DEMO.email, CABINET_DEMO.company_name);
  const ids = new Map<CleDossier, string>();
  for (const d of DOSSIERS_DEMO) ids.set(d.cle, await compteDemo(admin, d.email, d.company_name));
  const tsIso = (n: number) => new Date(maintenant.getTime() - n * JOUR).toISOString();

  const resume: Record<string, number> = {};
  for (const d of DOSSIERS_DEMO) {
    const userId = ids.get(d.cle)!;
    for (const [table, col] of [["invoices", "user_id"], ["service_catalog", "user_id"], ["superpdp_connections", "user_id"], ["team_members", "owner_id"], ["document_sequences", "user_id"]]) {
      const { error } = await admin.from(table).delete().eq(col, userId);
      if (error) throw new Error(`${d.company_name}, ${table} : ${error.message}`);
    }
    const jeu = jeuDossier(d.cle, maintenant, userId);
    const { error: eF } = await admin.from("invoices").insert(jeu.factures);
    if (eF) throw new Error(`factures ${d.company_name} : ${eF.message}`);
    const { error: eC } = await admin
      .from("service_catalog")
      .insert(CATALOGUES_DEMO[d.cle].map((o) => ({ user_id: userId, description: null, type: "fixed", ...o })));
    if (eC) throw new Error(`catalogue ${d.company_name} : ${eC.message}`);
    const { error: eS } = await admin
      .from("document_sequences")
      .upsert(jeu.sequences.map((s) => ({ user_id: userId, ...s })), { onConflict: "user_id,doc_type,year" });
    if (eS) throw new Error(`compteurs ${d.company_name} : ${eS.message}`);

    if (d.raccorde) {
      const siren = d.siret.slice(0, 9);
      const { error } = await admin.from("superpdp_connections").insert({
        user_id: userId,
        refresh_token: JETON_DEMO,
        session_status: "verified",
        company_number: siren,
        company_number_scheme: "fr_siren",
        company_id: `DEMO-${siren}`,
        directory_id: "demo-annuaire",
        directory_address: `0225:${siren}`,
        connected_at: tsIso(75),
        last_sync_at: maintenant.toISOString(),
        updated_at: maintenant.toISOString(),
      });
      if (error) throw new Error(`raccordement ${d.company_name} : ${error.message}`);
    }
    const { error: eL } = await admin.from("team_members").insert({
      owner_id: userId, member_id: cabinetId, email: CABINET_DEMO.email, role: "comptable", status: "active",
      invited_at: tsIso(90), accepted_at: tsIso(90),
    });
    if (eL) throw new Error(`lien cabinet ${d.company_name} : ${eL.message}`);
    resume[d.company_name] = jeu.factures.length;
  }

  // Un code en attente, pour montrer l'invitation d'un nouveau client.
  await admin.from("cabinet_invitations").delete().eq("cabinet_id", cabinetId);
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bloc = () => Array.from({ length: 4 }, () => A[randomInt(A.length)]).join("");
  const { error: eI } = await admin.from("cabinet_invitations").insert({ cabinet_id: cabinetId, code: `${bloc()}-${bloc()}`, libelle: "Garage Moreau" });
  if (eI) throw new Error(`invitation : ${eI.message}`);

  // Un signalement ouvert : visible sur la fiche côté cabinet ET dans le
  // tableau de bord du client.
  await admin.from("cabinet_signalements").delete().eq("cabinet_id", cabinetId);
  const { error: eSig } = await admin.from("cabinet_signalements").insert({
    cabinet_id: cabinetId,
    client_id: ids.get("studio"),
    message: "Plus aucune facture émise depuis deux mois : est-ce normal, ou des factures restent-elles à établir ?",
  });
  if (eSig) throw new Error(`signalement : ${eSig.message}`);

  // Journal des accès : seules les traces du jeu (dossiers semés ici, actions
  // sans dossier). Atelier Lumière garde les siennes.
  await admin
    .from("cabinet_journal")
    .delete()
    .eq("cabinet_id", cabinetId)
    .or(`client_id.is.null,client_id.in.(${[...ids.values()].join(",")})`);
  const annee = dateParis(maintenant).slice(0, 4);
  const { error: eJ } = await admin.from("cabinet_journal").insert([
    { cabinet_id: cabinetId, client_id: ids.get("boulangerie"), action: "consultation", created_at: tsIso(2) },
    { cabinet_id: cabinetId, client_id: ids.get("boulangerie"), action: "export_fec", details: `${annee} · 1 dossier`, created_at: tsIso(2) },
    { cabinet_id: cabinetId, client_id: ids.get("studio"), action: "consultation", created_at: tsIso(5) },
    { cabinet_id: cabinetId, client_id: null, action: "export_csv", details: `${annee} · 3 dossiers`, created_at: tsIso(1) },
  ]);
  if (eJ) throw new Error(`journal : ${eJ.message}`);
  return resume;
}
