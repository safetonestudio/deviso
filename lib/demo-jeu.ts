/**
 * Jeu de données de la démonstration publique (« Voir la démo »), calculé à
 * partir du jour de connexion du visiteur (07/12/2026).
 *
 * Pourquoi un module à part. Les dates étaient déjà relatives, mais les
 * numéros (« FAC-2025-001 » émise en 2026), les libellés (« Maintenance, Juin
 * 2026 » sur un brouillon de décembre) et les références (Chorus, marché
 * public, factures fournisseurs) avaient été écrits en dur en juin 2026 : la
 * démo vieillissait d'un mois par mois. Et `now` était une constante du module,
 * figée au démarrage d'une instance serveur restée chaude.
 *
 * Ici, tout se déduit de `maintenant` : dates, numéros (format réel de
 * l'application : « AAAA-NNN », « AC-AAAA-NNN », « D-AAAA-NNN », une série par
 * an, dans l'ordre chronologique, sans trou), compteurs de numérotation remis
 * au niveau de ce qui est écrit, libellés de mois. Fonction pure : le garde
 * `test:demo-jeu` la rejoue sur chaque jour d'une année et refuse plus de
 * trois factures en retard, une date future, un numéro hors de son année.
 */
import { resolveAddress } from "@/lib/address";
import { deduireCategorie, natureDepuisCatalogue, type NatureLigne } from "@/lib/nature-operation";


/**
 * Adresses structurees (rue, code postal, ville, pays), derivees par la MEME
 * fonction que la creation d une vraie facture. Le 18/10/2026, la demo ne
 * portait que l adresse en une ligne : depuis la mise en production de la
 * Plateforme Agreee, ses 16 factures affichaient « Transmission impossible ».
 */
export function avecAdressesStructurees<T extends { seller_address?: string | null; client_address?: string | null }>(factures: T[]) {
  return factures.map((f) => {
    const v = resolveAddress({}, f.seller_address);
    const c = resolveAddress({}, f.client_address);
    return {
      ...f,
      seller_street: v.street, seller_postcode: v.postcode, seller_city: v.city, seller_country: v.country,
      client_street: c.street, client_postcode: c.postcode, client_city: c.city, client_country: c.country,
    };
  });
}

/**
 * Nature (bien / prestation) des offres du catalogue de démonstration
 * (23/11/2026). Studio Créatif MD vend des prestations de design ; une seule
 * vente de biens, l'impression de cartes de visite, pour que le catalogue et
 * le devis mixte montrent les deux natures.
 */
const NATURES_CATALOGUE_DEMO: { name: string; nature: NatureLigne }[] = [
  { name: "Création logo + charte graphique", nature: "services" },
  { name: "Audit UX complet", nature: "services" },
  { name: "Landing page complète", nature: "services" },
  { name: "Maquettes Figma (wireframes → haute fidélité)", nature: "services" },
  { name: "Refonte UI site web", nature: "services" },
  { name: "Droits de cession (web + print + réseaux)", nature: "services" },
  { name: "Consulting UX / design", nature: "services" },
  { name: "Formation design (intra-entreprise)", nature: "services" },
  { name: "Retouches et révisions", nature: "services" },
  { name: "Impression cartes de visite (500 ex.)", nature: "goods" },
];
export const natureDemo = (n: string): NatureLigne => NATURES_CATALOGUE_DEMO.find((o) => o.name === n)?.nature ?? "services";

/**
 * Chaque ligne semée porte sa nature : celle de l'offre du catalogue dont elle
 * porte le nom, sinon « prestation », ce que sont toutes les autres lignes de
 * ce jeu (design, conseil, formation, maintenance). Sur une facture, la nature
 * de l'opération est DÉDUITE des lignes, comme le fait la route de création.
 */
export function avecNatures<T extends { items?: { description: string }[]; operation_category?: string }>(docs: T[]): T[] {
  return docs.map((d) => {
    if (!d.items) return d;
    const items = d.items.map((it) => ({ ...it, nature: natureDepuisCatalogue(it.description, NATURES_CATALOGUE_DEMO) ?? "services" }));
    const out = { ...d, items } as T;
    if ("operation_category" in d) {
      const deduite = deduireCategorie(items).categorie;
      if (deduite) (out as { operation_category?: string }).operation_category = deduite;
    }
    return out;
  });
}

const JOUR = 86_400_000;
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/** Date du jour à Paris (AAAA-MM-JJ), la même que `date_paris()` en base. */
export function dateParis(t: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
}

/** Décalages en jours à partir d'un instant donné, jamais d'une constante de module. */
export function horloge(maintenant: Date) {
  const t = maintenant.getTime();
  return {
    daysAgo: (d: number) => dateParis(new Date(t - d * JOUR)),
    daysFromNow: (d: number) => dateParis(new Date(t + d * JOUR)),
    tsAgo: (d: number) => new Date(t - d * JOUR).toISOString(),
  };
}

/** « juin 2026 » pour une date AAAA-MM-JJ. */
export const moisAnnee = (iso: string) => `${MOIS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
/** « novembre–décembre 2026 », ou « décembre 2026–janvier 2027 » : le mois de la date et le précédent. */
export function deuxMois(iso: string): string {
  const a = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1;
  const [ap, mp] = m === 0 ? [a - 1, 11] : [a, m - 1];
  return ap === a ? `${MOIS[mp]}–${MOIS[m]} ${a}` : `${MOIS[mp]} ${ap}–${MOIS[m]} ${a}`;
}
const majuscule = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type Vendeur = {
  seller_name: string;
  seller_company: string;
  seller_siren: string;
  seller_address: string;
};

export type Sequence = { doc_type: "invoice" | "invoice_acompte" | "proposal"; year: number; last_seq: number };

const EMISES = new Set(["sent", "paid"]);
const pad = (n: number) => String(n).padStart(3, "0");

/**
 * Numérote comme l'application : une série par an et par type, dans l'ordre
 * des dates. Factures et avoirs partagent la série « AAAA-NNN » ; les
 * acomptes ont la leur ; les brouillons de facture n'ont pas de numéro (il
 * est attribué à l'émission, 01/12/2026). Les devis sont numérotés à la
 * création, brouillons compris.
 */
function numeroter(
  factures: Record<string, unknown>[],
  devis: Record<string, unknown>[],
): Sequence[] {
  const compteurs = new Map<string, Sequence>();
  const tirer = (doc_type: Sequence["doc_type"], year: number) => {
    const cle = `${doc_type}|${year}`;
    const s = compteurs.get(cle) ?? { doc_type, year, last_seq: 0 };
    s.last_seq += 1;
    compteurs.set(cle, s);
    return s.last_seq;
  };

  const emises = factures
    .filter((f) => EMISES.has(String(f.status)))
    .sort((a, b) => String(a.issue_date).localeCompare(String(b.issue_date)) || String(a.created_at).localeCompare(String(b.created_at)));
  for (const f of factures) if (!EMISES.has(String(f.status))) f.invoice_number = null;
  for (const f of emises) {
    const annee = Number(String(f.issue_date).slice(0, 4));
    f.invoice_number = f.invoice_type === "acompte"
      ? `AC-${annee}-${pad(tirer("invoice_acompte", annee))}`
      : `${annee}-${pad(tirer("invoice", annee))}`;
  }

  const parDate = [...devis].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  for (const d of parDate) {
    const annee = Number(dateParis(new Date(String(d.created_at))).slice(0, 4));
    d.proposal_number = `D-${annee}-${pad(tirer("proposal", annee))}`;
  }
  return [...compteurs.values()];
}

/**
 * Devis et factures de Studio Créatif MD, au jour `maintenant`.
 * Douze mois d'activité qui se terminent aujourd'hui : seize factures payées,
 * une seule en retard (relancée), un acompte à venir, un brouillon du mois.
 */
export function jeuDemo(maintenant: Date, userId: string, seller: Vendeur) {
  const { daysAgo, daysFromNow, tsAgo } = horloge(maintenant);
  const aujourdhui = daysAgo(0);
  const an = (iso: string) => iso.slice(0, 4);

  const devis = avecNatures([
    // ── Signé avec e-signature ────────────────────────────────
    {
      user_id: userId,
      created_by: userId,
      proposal_number: "", // attribué par numeroter(), selon la date
      title: "Refonte identité visuelle complète, Agence Lumière",
      client_name: "Sophie Martin",
      client_email: "contact@agence-lumiere.fr",
      client_company: "Agence Lumière",
      client_address: "45 avenue des Arts, 69001 Lyon",
      client_siren: "812345678",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX complet", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Création logo + charte graphique", quantity: 1, unit: "forfait", unit_price: 1800, total: 1800 },
        { id: crypto.randomUUID(), description: "Maquettes Figma (wireframes → haute fidélité)", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + print + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      total_ht: 4400, tva_rate: 0, total_ttc: 4400,
      status: "signed",
      valid_until: daysAgo(45),
      payment_terms: "30% à la commande, 70% à la livraison, Pénalités de retard : 3× taux légal (art. L441-10 C.Com.)",
      notes: "Livraison en 5 semaines. Inclut 2 cycles de révisions. Fichiers sources livrés à réception du solde.",
      share_token: crypto.randomUUID(),
      signed_at: tsAgo(52),
      signer_name: "Sophie Martin",
      viewed_at: tsAgo(58),
      reminder_count: 0,
      created_at: tsAgo(65),
      updated_at: tsAgo(52),
    },
    // ── Signé B2G (Chorus Pro) ────────────────────────────────
    {
      user_id: userId,
      created_by: userId,
      proposal_number: "", // attribué par numeroter(), selon la date
      title: "Audit UX + maquettes portail citoyen",
      client_name: "Thomas Lefebvre",
      client_email: "numerique@saint-cloud.fr",
      client_company: "Mairie de Saint-Cloud",
      client_address: "2 place Charles de Gaulle, 92210 Saint-Cloud",
      client_siren: "219202100",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX complet du portail citoyen", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Maquettes Figma (wireframes → haute fidélité)", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
        { id: crypto.randomUUID(), description: "Consulting UX, Comité de pilotage (4 séances)", quantity: 4, unit: "heure", unit_price: 150, total: 600 },
      ],
      total_ht: 2600, tva_rate: 0, total_ttc: 2600,
      status: "signed",
      valid_until: daysAgo(28),
      payment_terms: "Paiement à 30 jours fin de mois, Facturation via Chorus Pro",
      notes: `Marché public. Numéro d'engagement : MP-${an(daysAgo(56))}-041.`,
      share_token: crypto.randomUUID(),
      signed_at: tsAgo(46),
      signer_name: "Thomas Lefebvre",
      viewed_at: tsAgo(50),
      reminder_count: 0,
      created_at: tsAgo(56),
      updated_at: tsAgo(46),
    },
    // ── Envoyé + relancé (showcase relances) ──────────────────
    {
      user_id: userId,
      created_by: userId,
      proposal_number: "", // attribué par numeroter(), selon la date
      title: "Refonte UI site web + landing page",
      client_name: "Lucas Petit",
      client_email: "hello@startupx.io",
      client_company: "StartupX",
      client_address: "12 rue du Faubourg, 75011 Paris",
      client_siren: "903456712",
      items: [
        { id: crypto.randomUUID(), description: "Refonte UI site web (8 pages clés)", quantity: 1, unit: "forfait", unit_price: 2000, total: 2000 },
        { id: crypto.randomUUID(), description: "Landing page complète (page acquisition)", quantity: 1, unit: "forfait", unit_price: 1500, total: 1500 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      total_ht: 4100, tva_rate: 0, total_ttc: 4100,
      status: "sent",
      valid_until: daysFromNow(12),
      payment_terms: "40% à la commande, 60% à la livraison, Pénalités : 3× taux légal",
      notes: "Délai de réalisation : 4 semaines. Hébergement non inclus.",
      share_token: crypto.randomUUID(),
      signed_at: null,
      signer_name: null,
      viewed_at: tsAgo(8),
      reminder_count: 1,
      last_reminder_sent_at: tsAgo(5),
      created_at: tsAgo(18),
      updated_at: tsAgo(5),
    },
    // ── Vu (en attente de signature) ───────────────────────────
    {
      user_id: userId,
      created_by: userId,
      proposal_number: "", // attribué par numeroter(), selon la date
      title: "Refonte e-commerce Boutique Élégance",
      client_name: "Camille Rousseau",
      client_email: "contact@boutique-elegance.fr",
      client_company: "Boutique Élégance",
      client_address: "22 rue du Commerce, 31000 Toulouse",
      client_siren: "754321896",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX complet boutique en ligne", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Refonte UI site web (12 pages clés)", quantity: 1, unit: "forfait", unit_price: 2000, total: 2000 },
        { id: crypto.randomUUID(), description: "Maquettes Figma desktop + mobile", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      total_ht: 4600, tva_rate: 0, total_ttc: 4600,
      status: "viewed",
      valid_until: daysFromNow(22),
      payment_terms: "30% à la commande, 40% mi-projet, 30% à la livraison",
      notes: "Intégration Shopify incluse. Délai : 6 semaines. Option maintenance disponible.",
      share_token: crypto.randomUUID(),
      signed_at: null,
      signer_name: null,
      viewed_at: tsAgo(3),
      reminder_count: 0,
      created_at: tsAgo(12),
      updated_at: tsAgo(3),
    },
    // ── Brouillon (showcase draft) ────────────────────────────
    {
      user_id: userId,
      created_by: userId,
      proposal_number: "", // attribué par numeroter(), selon la date
      title: "Formation UX/UI, 2 jours, Cabinet Martin",
      client_name: "Pierre Bernard",
      client_email: "contact@cabinetmartin.fr",
      client_company: "Cabinet Martin & Associés",
      client_address: "8 place de la Bourse, 33000 Bordeaux",
      client_siren: "442198735",
      items: [
        { id: crypto.randomUUID(), description: "Formation design intra-entreprise, 2 journées × 7h", quantity: 14, unit: "heure", unit_price: 200, total: 2800 },
        { id: crypto.randomUUID(), description: "Supports de cours personnalisés (création)", quantity: 1, unit: "forfait", unit_price: 400, total: 400 },
      ],
      total_ht: 3200, tva_rate: 0, total_ttc: 3200,
      status: "draft",
      valid_until: daysFromNow(30),
      payment_terms: "100% à la commande, Annulation possible jusqu'à J-7",
      notes: "Dates à confirmer. Présentiel à Bordeaux ou distanciel.",
      share_token: crypto.randomUUID(),
      signed_at: null,
      signer_name: null,
      viewed_at: null,
      reminder_count: 0,
      created_at: tsAgo(2),
      updated_at: tsAgo(2),
    },
    // ── Brouillon mixte : prestation + vente de biens ─────────
    {
      user_id: userId,
      created_by: userId,
      proposal_number: "", // attribué par numeroter(), selon la date
      title: "Logo et cartes de visite, Boutique Élégance",
      client_name: "Camille Rousseau",
      client_email: "contact@boutique-elegance.fr",
      client_company: "Boutique Élégance",
      client_address: "22 rue du Commerce, 31000 Toulouse",
      client_siren: "754321896",
      items: [
        { id: crypto.randomUUID(), description: "Création logo + charte graphique", quantity: 1, unit: "forfait", unit_price: 1800, total: 1800 },
        { id: crypto.randomUUID(), description: "Impression cartes de visite (500 ex.)", quantity: 2, unit: "lot", unit_price: 95, total: 190 },
      ],
      total_ht: 1990, tva_rate: 0, total_ttc: 1990,
      status: "draft",
      valid_until: daysFromNow(30),
      payment_terms: "30% à la commande, solde à la livraison",
      notes: "Devis mixte : une prestation de design et une vente de biens (impression). La facture en déduira une opération mixte.",
      share_token: crypto.randomUUID(),
      signed_at: null,
      signer_name: null,
      viewed_at: null,
      reminder_count: 0,
      created_at: tsAgo(1),
      updated_at: tsAgo(1),
    },
  ]);

  const factures = avecNatures(avecAdressesStructurees([

    // ── 1 800 € HT ─────────────────────────────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Sophie Martin",
      client_email: "contact@agence-lumiere.fr",
      client_company: "Agence Lumière",
      client_address: "45 avenue des Arts, 69001 Lyon",
      client_siren: "812345678",
      items: [
        { id: crypto.randomUUID(), description: "Création logo + charte graphique", quantity: 1, unit: "forfait", unit_price: 1800, total: 1800 },
      ],
      total_ht: 1800, tva_rate: 0, total_ttc: 1800,
      status: "paid",
      issue_date: daysAgo(365), due_date: daysAgo(335),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(365), updated_at: tsAgo(336),
    },

    // ── 1 800 € HT (consulting) ───────────────────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Lucas Petit",
      client_email: "hello@startupx.io",
      client_company: "StartupX",
      client_address: "12 rue du Faubourg, 75011 Paris",
      client_siren: "903456712",
      items: [
        { id: crypto.randomUUID(), description: `Consulting UX / design, ${majuscule(deuxMois(daysAgo(335)))}`, quantity: 12, unit: "heure", unit_price: 150, total: 1800 },
      ],
      total_ht: 1800, tva_rate: 0, total_ttc: 1800,
      status: "paid",
      issue_date: daysAgo(335), due_date: daysAgo(305),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(335), updated_at: tsAgo(306),
    },

    // ── 2 000 € HT (audit + maquettes) ──────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Pierre Bernard",
      client_email: "contact@cabinetmartin.fr",
      client_company: "Cabinet Martin & Associés",
      client_address: "8 place de la Bourse, 33000 Bordeaux",
      client_siren: "442198735",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX complet site cabinet", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Maquettes Figma (wireframes → haute fidélité)", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
      ],
      total_ht: 2000, tva_rate: 0, total_ttc: 2000,
      status: "paid",
      issue_date: daysAgo(305), due_date: daysAgo(275),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(305), updated_at: tsAgo(276),
    },
    // ── 1 500 € HT (landing page) ────────────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Sophie Martin",
      client_email: "contact@agence-lumiere.fr",
      client_company: "Agence Lumière",
      client_address: "45 avenue des Arts, 69001 Lyon",
      client_siren: "812345678",
      items: [
        { id: crypto.randomUUID(), description: "Landing page complète (refonte page services)", quantity: 1, unit: "forfait", unit_price: 1500, total: 1500 },
      ],
      total_ht: 1500, tva_rate: 0, total_ttc: 1500,
      status: "paid",
      issue_date: daysAgo(290), due_date: daysAgo(260),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(290), updated_at: tsAgo(261),
    },

    // ── 2 600 € HT (refonte UI boutique) ───────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Camille Rousseau",
      client_email: "contact@boutique-elegance.fr",
      client_company: "Boutique Élégance",
      client_address: "22 rue du Commerce, 31000 Toulouse",
      client_siren: "754321896",
      items: [
        { id: crypto.randomUUID(), description: "Refonte UI boutique en ligne (8 pages clés)", quantity: 1, unit: "forfait", unit_price: 2000, total: 2000 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      total_ht: 2600, tva_rate: 0, total_ttc: 2600,
      status: "paid",
      issue_date: daysAgo(274), due_date: daysAgo(244),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(274), updated_at: tsAgo(245),
    },
    // ── 2 000 € HT (refonte UI StartupX) ──────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Lucas Petit",
      client_email: "hello@startupx.io",
      client_company: "StartupX",
      client_address: "12 rue du Faubourg, 75011 Paris",
      client_siren: "903456712",
      items: [
        { id: crypto.randomUUID(), description: "Refonte UI site web StartupX (6 pages)", quantity: 1, unit: "forfait", unit_price: 2000, total: 2000 },
      ],
      total_ht: 2000, tva_rate: 0, total_ttc: 2000,
      status: "paid",
      issue_date: daysAgo(260), due_date: daysAgo(230),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(260), updated_at: tsAgo(231),
    },

    // ── 1 600 € HT (formation design) ─────────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Sophie Martin",
      client_email: "contact@agence-lumiere.fr",
      client_company: "Agence Lumière",
      client_address: "45 avenue des Arts, 69001 Lyon",
      client_siren: "812345678",
      items: [
        { id: crypto.randomUUID(), description: "Formation design intra-entreprise, 8h", quantity: 8, unit: "heure", unit_price: 200, total: 1600 },
      ],
      total_ht: 1600, tva_rate: 0, total_ttc: 1600,
      status: "paid",
      issue_date: daysAgo(244), due_date: daysAgo(214),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(244), updated_at: tsAgo(215),
    },
    // ── 1 500 € HT (consulting Cabinet) ──────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Pierre Bernard",
      client_email: "contact@cabinetmartin.fr",
      client_company: "Cabinet Martin & Associés",
      client_address: "8 place de la Bourse, 33000 Bordeaux",
      client_siren: "442198735",
      items: [
        { id: crypto.randomUUID(), description: `Consulting UX / design, ${majuscule(deuxMois(daysAgo(230)))}`, quantity: 10, unit: "heure", unit_price: 150, total: 1500 },
      ],
      total_ht: 1500, tva_rate: 0, total_ttc: 1500,
      status: "paid",
      issue_date: daysAgo(230), due_date: daysAgo(200),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(230), updated_at: tsAgo(201),
    },

    // ── 1 800 € HT (maquettes + droits) ──────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Lucas Petit",
      client_email: "hello@startupx.io",
      client_company: "StartupX",
      client_address: "12 rue du Faubourg, 75011 Paris",
      client_siren: "903456712",
      items: [
        { id: crypto.randomUUID(), description: "Maquettes Figma nouvelle app (wireframes → haute fidélité)", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      total_ht: 1800, tva_rate: 0, total_ttc: 1800,
      status: "paid",
      issue_date: daysAgo(213), due_date: daysAgo(183),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(213), updated_at: tsAgo(184),
    },


    // ── 1 500 € HT (landing page Boutique) ─────────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Camille Rousseau",
      client_email: "contact@boutique-elegance.fr",
      client_company: "Boutique Élégance",
      client_address: "22 rue du Commerce, 31000 Toulouse",
      client_siren: "754321896",
      items: [
        { id: crypto.randomUUID(), description: "Landing page complète, nouvelle collection", quantity: 1, unit: "forfait", unit_price: 1500, total: 1500 },
      ],
      total_ht: 1500, tva_rate: 0, total_ttc: 1500,
      status: "paid",
      issue_date: daysAgo(180), due_date: daysAgo(150),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(180), updated_at: tsAgo(151),
    },

    // ── 1 700 € HT (audit + consulting Cabinet) ───────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Pierre Bernard",
      client_email: "contact@cabinetmartin.fr",
      client_company: "Cabinet Martin & Associés",
      client_address: "8 place de la Bourse, 33000 Bordeaux",
      client_siren: "442198735",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX complet site cabinet (refonte partielle)", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Consulting UX / design, Suivi recommandations", quantity: 6, unit: "heure", unit_price: 150, total: 900 },
      ],
      total_ht: 1700, tva_rate: 0, total_ttc: 1700,
      status: "paid",
      issue_date: daysAgo(149), due_date: daysAgo(119),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(149), updated_at: tsAgo(120),
    },

    // ── 3 500 € HT (refonte UI + landing Agence) ──────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Sophie Martin",
      client_email: "contact@agence-lumiere.fr",
      client_company: "Agence Lumière",
      client_address: "45 avenue des Arts, 69001 Lyon",
      client_siren: "812345678",
      items: [
        { id: crypto.randomUUID(), description: "Refonte UI site web Agence Lumière", quantity: 1, unit: "forfait", unit_price: 2000, total: 2000 },
        { id: crypto.randomUUID(), description: "Landing page complète (page cas clients)", quantity: 1, unit: "forfait", unit_price: 1500, total: 1500 },
      ],
      total_ht: 3500, tva_rate: 0, total_ttc: 3500,
      status: "paid",
      issue_date: daysAgo(120), due_date: daysAgo(90),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(120), updated_at: tsAgo(91),
    },

    // ── 2 200 € HT (formation + consulting StartupX) ─────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Lucas Petit",
      client_email: "hello@startupx.io",
      client_company: "StartupX",
      client_address: "12 rue du Faubourg, 75011 Paris",
      client_siren: "903456712",
      items: [
        { id: crypto.randomUUID(), description: "Formation design intra-entreprise, 8h", quantity: 8, unit: "heure", unit_price: 200, total: 1600 },
        { id: crypto.randomUUID(), description: "Consulting UX / design, Workshop produit", quantity: 4, unit: "heure", unit_price: 150, total: 600 },
      ],
      total_ht: 2200, tva_rate: 0, total_ttc: 2200,
      status: "paid",
      issue_date: daysAgo(90), due_date: daysAgo(60),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(90), updated_at: tsAgo(61),
    },

    // ── 1 800 € HT (maquettes + droits Boutique) ───────────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Camille Rousseau",
      client_email: "contact@boutique-elegance.fr",
      client_company: "Boutique Élégance",
      client_address: "22 rue du Commerce, 31000 Toulouse",
      client_siren: "754321896",
      items: [
        { id: crypto.randomUUID(), description: "Maquettes Figma nouvelle collection, desktop + mobile", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
        { id: crypto.randomUUID(), description: "Droits de cession (web + réseaux)", quantity: 1, unit: "forfait", unit_price: 600, total: 600 },
      ],
      total_ht: 1800, tva_rate: 0, total_ttc: 1800,
      status: "paid",
      issue_date: daysAgo(60), due_date: daysAgo(30),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(60), updated_at: tsAgo(31),
    },
    // ── 2 600 € HT, B2G Mairie Saint-Cloud (Chorus Pro) ───────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Thomas Lefebvre",
      client_email: "numerique@saint-cloud.fr",
      client_company: "Mairie de Saint-Cloud",
      client_address: "2 place Charles de Gaulle, 92210 Saint-Cloud",
      client_siren: "219202100",
      items: [
        { id: crypto.randomUUID(), description: "Audit UX portail citoyen", quantity: 1, unit: "forfait", unit_price: 800, total: 800 },
        { id: crypto.randomUUID(), description: "Maquettes Figma portail citoyen (wireframes → haute fidélité)", quantity: 1, unit: "forfait", unit_price: 1200, total: 1200 },
        { id: crypto.randomUUID(), description: "Consulting UX, Comité de pilotage (4 séances)", quantity: 4, unit: "heure", unit_price: 150, total: 600 },
      ],
      total_ht: 2600, tva_rate: 0, total_ttc: 2600,
      status: "paid",
      issue_date: daysAgo(55), due_date: daysAgo(25),
      payment_terms: "30 jours fin de mois, Chorus Pro",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      chorus_pro_ref: `CHR-${an(daysAgo(55))}-0048372`,
      chorus_pro_submitted_at: tsAgo(55),
      reminder_count: 0,
      created_at: tsAgo(55), updated_at: tsAgo(26),
    },

    // ── 1 800 € HT, payée (logo client référencé) ───────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Sophie Martin",
      client_email: "contact@agence-lumiere.fr",
      client_company: "Agence Lumière",
      client_address: "45 avenue des Arts, 69001 Lyon",
      client_siren: "812345678",
      items: [
        { id: crypto.randomUUID(), description: "Création logo + charte graphique (client référencé Agence Lumière)", quantity: 1, unit: "forfait", unit_price: 1800, total: 1800 },
      ],
      total_ht: 1800, tva_rate: 0, total_ttc: 1800,
      status: "paid",
      issue_date: daysAgo(22), due_date: daysAgo(8),
      payment_terms: "14 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(22), updated_at: tsAgo(2),
    },
    // ── 660 € HT, envoyée en retard (showcase relances) ──────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Pierre Bernard",
      client_email: "contact@cabinetmartin.fr",
      client_company: "Cabinet Martin & Associés",
      client_address: "8 place de la Bourse, 33000 Bordeaux",
      client_siren: "442198735",
      items: [
        { id: crypto.randomUUID(), description: "Retouches et révisions, Charte graphique", quantity: 4, unit: "heure", unit_price: 90, total: 360 },
        { id: crypto.randomUUID(), description: "Consulting UX, Bilan semestriel", quantity: 2, unit: "heure", unit_price: 150, total: 300 },
      ],
      total_ht: 660, tva_rate: 0, total_ttc: 660,
      status: "sent",
      issue_date: daysAgo(18), due_date: daysAgo(4), // échéance dépassée → relance active
      payment_terms: "14 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 1,
      last_reminder_sent_at: tsAgo(3),
      created_at: tsAgo(18), updated_at: tsAgo(3),
    },
    // ── acompte 30% envoyé (showcase feature acompte) ─────────
    {
      user_id: userId,
      invoice_number: null as string | null, // attribué par numeroter()
      ...seller,
      client_name: "Camille Rousseau",
      client_email: "contact@boutique-elegance.fr",
      client_company: "Boutique Élégance",
      client_address: "22 rue du Commerce, 31000 Toulouse",
      client_siren: "754321896",
      items: [
        { id: crypto.randomUUID(), description: "Refonte e-commerce Boutique Élégance, Acompte 30%", quantity: 1, unit: "forfait", unit_price: 1380, total: 1380 },
      ],
      total_ht: 1380, tva_rate: 0, total_ttc: 1380,
      status: "sent",
      issue_date: daysAgo(10), due_date: daysFromNow(20),
      payment_terms: "30 jours net",
      invoice_type: "acompte", deposit_percentage: 30,
      type_code: "380", operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: tsAgo(10), updated_at: tsAgo(10),
    },
    // ── brouillon maintenance récurrente ──────────────────────
    // Sans numéro : un brouillon n'en reçoit qu'à l'émission (01/12/2026).
    {
      user_id: userId,
      invoice_number: null,
      ...seller,
      client_name: "Lucas Petit",
      client_email: "hello@startupx.io",
      client_company: "StartupX",
      client_address: "12 rue du Faubourg, 75011 Paris",
      client_siren: "903456712",
      items: [
        { id: crypto.randomUUID(), description: `Maintenance et support technique, ${majuscule(moisAnnee(aujourdhui))}`, quantity: 1, unit: "forfait", unit_price: 400, total: 400 },
      ],
      total_ht: 400, tva_rate: 0, total_ttc: 400,
      status: "draft",
      issue_date: daysAgo(0), due_date: daysFromNow(30),
      payment_terms: "30 jours net",
      invoice_type: "standard", type_code: "380",
      operation_category: "services", payment_on_debit: false,
      reminder_count: 0,
      created_at: maintenant.toISOString(), updated_at: maintenant.toISOString(),
    },
  ]));
  // Livre des recettes : une facture payée porte une date et un mode
  // d'encaissement, comme dans la vraie vie, sinon la démo affiche un livre
  // rempli de dates « estimées ».
  for (const [i, f] of (factures as unknown as Record<string, unknown>[]).entries()) {
    if (f.status !== "paid") continue;
    if (!f.paid_at) f.paid_at = String(f.updated_at ?? f.issue_date).slice(0, 10);
    if (!f.payment_mode) f.payment_mode = i % 3 === 0 ? "carte" : "virement";
  }

  // Les factures portent leur auteur, comme les devis : la vue Équipe agrège
  // le CA encaissé par auteur et affichait 0 € pour la propriétaire (07/12/2026).
  for (const f of factures) (f as { created_by?: string }).created_by = userId;

  const sequences = numeroter(
    factures as unknown as Record<string, unknown>[],
    devis as unknown as Record<string, unknown>[],
  );

  // Devis attribués aux membres de l'équipe (voir la route) : l'envoyé et le vu
  // à Emma, le premier brouillon à Thomas. Repérés par leur place, le numéro
  // dépendant désormais de la date.
  const numDevis = (i: number) => String((devis[i] as { proposal_number?: string }).proposal_number);
  const auteurs = { emma: [numDevis(2), numDevis(3)], thomas: [numDevis(4)] };

  const mairie = factures.find((f) => f.client_company === "Mairie de Saint-Cloud");

  return {
    aujourdhui,
    devis,
    factures,
    sequences,
    auteurs,
    numeroFactureMairie: mairie?.invoice_number ?? null,
  };
}
