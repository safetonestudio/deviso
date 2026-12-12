/**
 * Écarts légaux des comptes réels (lib/veille/ecarts.ts) et points montrés au
 * titulaire (lib/points-titulaire.ts), 12/12/2026. Fonctions pures, sur des
 * factures écrites à la main : aucune base, aucun réseau.
 *
 * L'enjeu est double : voir un vrai défaut, et ne JAMAIS crier pour rien. Une
 * veille qui crie à tort finit ignorée.
 *
 * Lancer : npx -y tsx scripts/e2e/ecarts.ts
 */
import { verifier, bilan } from "./lib.mjs";

process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://localhost";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "x";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= "x";
process.env.RESEND_API_KEY ||= "x";

(async () => {
  const { trouverEcarts } = await import("@/lib/veille/ecarts");
  const { pointsTitulaire } = await import("@/lib/points-titulaire");
  type F = import("@/lib/veille/ecarts").FactureVeille;
  type A = import("@/lib/veille/ecarts").AchatVeille;

  const T = new Date("2027-03-20T05:15:00Z");
  const compte = [{ id: "u", nom: "Atelier" }];
  const f = (n: string | null, date: string, o: Partial<F> = {}): F => ({
    id: n ?? "x", user_id: "u", invoice_number: n, issue_date: date, status: "sent", paid_at: null, operation_category: "services",
    payment_on_debit: false, superpdp_invoice_id: null, superpdp_encaisse_at: null, superpdp_status: null, superpdp_status_date: null, superpdp_emission_debutee_at: null, ...o,
  });
  const voir = (fs: F[], t = T, achats: A[] = []) => trouverEcarts(compte, fs, achats, t);
  const details = (fs: F[], t = T) => voir(fs, t).resultats.map((r) => `${r.libelle} ${r.detail}`).join(" | ");

  console.log("── Numérotation ──────────────────────────────────────────────");
  const suite = [f("2027-010", "2027-03-01"), f("2027-011", "2027-03-05"), f("2027-012", "2027-03-05"), f("AC-2027-001", "2027-03-06"), f("AC-2027-002", "2027-03-07")];
  verifier("série continue, deux séries mêlées : silence", voir(suite).resultats.length === 0, details(suite));
  verifier("un numéro manque : signalé, avec ses voisins", /entre 2027-010 et 2027-012/.test(details(suite.filter((x) => x.invoice_number !== "2027-011"))));
  verifier("numéro attribué deux fois : signalé", /deux fois/.test(details([...suite, f("2027-011", "2027-03-05", { id: "bis" })])));
  verifier("date qui recule : signalée", /datée d'avant/.test(details([f("2027-010", "2027-03-05"), f("2027-011", "2027-03-01")])));
  verifier("brouillon numéroté ou facture annulée occupent leur numéro", voir([f("2027-010", "2027-03-01"), f("2027-011", "2027-03-02", { status: "cancelled" }), f("2027-012", "2027-03-03")]).resultats.length === 0);
  verifier("facture ancienne payée récemment, seule de son époque : pas de faux trou", voir([f("2027-002", "2027-01-04", { status: "paid", paid_at: "2027-03-10" }), ...suite]).resultats.length === 0);
  verifier("trous d'avant le 01/12/2026 (brouillons supprimés) : connus, silence", voir([f("2026-001", "2026-11-03"), f("2026-009", "2026-11-28")], new Date("2026-12-12T05:15:00Z")).resultats.length === 0);
  verifier("série qui commence à 010 : pas un trou", voir([f("2027-010", "2027-03-01")]).resultats.length === 0);
  const vieux = [f("2027-010", "2027-02-01"), f("2027-012", "2027-02-02")];
  verifier("trou de plus de trente jours : oublié en silence, pas « réparé »", voir(vieux).resultats.length === 0 && voir(vieux).horsSurveillance.length === 1);
  verifier("compte non suivi (essai, démo) : jamais lu", trouverEcarts([], suite.slice(0, 1), [], T).resultats.length === 0);

  console.log("── Plateforme ────────────────────────────────────────────────");
  const paye = { status: "paid", paid_at: "2027-03-05", superpdp_invoice_id: "9", superpdp_status: "fr:202" };
  verifier("prestation payée il y a 15 jours, encaissement jamais parti : signalé", /Encaissement non déclaré/.test(details([f("2027-010", "2027-03-01", paye)])));
  verifier("payée il y a 3 jours : le rattrapage est en cours, silence", voir([f("2027-010", "2027-03-01", { ...paye, paid_at: "2027-03-17" })]).resultats.length === 0);
  verifier("encaissement parti, biens, ou TVA sur les débits : silence", voir([f("2027-010", "2027-03-01", { ...paye, superpdp_encaisse_at: "2027-03-05" }), f("2027-011", "2027-03-01", { ...paye, operation_category: "goods" }), f("2027-012", "2027-03-01", { ...paye, payment_on_debit: true })]).resultats.length === 0);
  verifier("rejet technique (fr:213) : signalé", /rejetée par la plateforme/.test(details([f("2027-010", "2027-03-01", { superpdp_status: "fr:213", superpdp_status_date: "2027-03-18T10:00:00Z" })])));
  verifier("refus du client (fr:210), même payé ensuite : pas une panne de Deviso", voir([f("2027-010", "2027-03-01", { ...paye, superpdp_status: "fr:210" })]).resultats.length === 0);
  verifier("transmission commencée hier, jamais confirmée : signalée", /Transmission inachevée/.test(details([f("2027-010", "2027-03-01", { superpdp_emission_debutee_at: "2027-03-19T10:00:00Z" })])));
  verifier("transmission commencée il y a dix minutes : silence", voir([f("2027-010", "2027-03-01", { superpdp_emission_debutee_at: "2027-03-20T05:05:00Z" })]).resultats.length === 0);
  const achat = (s: string): A => ({ id: "a", user_id: "u", numero: "DE-1", transmission_status: s, transmission_error: "refus", updated_at: "2027-03-18T00:00:00Z" });
  verifier("achat étranger en échec : signalé ; en attente : silence", voir([], T, [achat("echec")]).resultats.length === 1 && voir([], T, [achat("en_attente")]).resultats.length === 0);

  console.log("── Ce que voit le titulaire ──────────────────────────────────");
  const p = pointsTitulaire([
    { niveau: "orange", code: "siret_invalide", libelle: "SIRET invalide" },
    { niveau: "rouge", code: "non_raccorde", libelle: "Non raccordé" },
    { niveau: "orange", libelle: "Aucune facture émise depuis 60 jours" },
    { niveau: "rouge", code: "echec_plateforme", nb: 0, libelle: "1 facture refusée, ancienne" },
    { niveau: "rouge", code: "tva_en_franchise", nb: 2, libelle: "2 factures avec TVA" },
  ]);
  verifier("le rouge en tête, le reste à la fin", p.urgents.map((a) => a.titre).join() === "Raccorder votre entreprise,2 factures portent de la TVA" && p.autres.map((a) => a.titre).join() === "Corriger votre SIRET", JSON.stringify(p));
  verifier("un point sans action possible ou trop ancien n'est pas montré", p.urgents.length + p.autres.length === 3);
  verifier("chaque point mène à un réglage ou à une liste", [...p.urgents, ...p.autres].every((a) => /^\/(profil#(raccordement|statut-tva|legal)|invoices)$/.test(a.lien)));
  verifier("vouvoiement, sans tiret cadratin", [...p.urgents, ...p.autres].every((a) => !/\b(tu|ton|ta|tes)\b|\u2014/i.test(a.titre + " " + a.detail)));

  console.log("── Ménage des démos : jamais un compte qui vient de naître ──");
  const { purgeExpiredDemoAccounts } = await import("@/lib/demo-cleanup");
  const partis: string[] = [];
  const ilYA = (min: number) => new Date(Date.now() - min * 60000).toISOString();
  const requete: Record<string, unknown> = {
    select: () => requete, eq: () => requete, in: () => requete, delete: () => requete,
    gte: () => Promise.resolve({ data: [{ id: "vivant" }], error: null }),
    then: (suite: (r: unknown) => unknown) => suite({ data: [], error: null }),
  };
  const users = [
    { id: "neuf", email: "a@deviso.internal", created_at: ilYA(0) },
    { id: "vivant", email: "b@deviso.internal", created_at: ilYA(60) },
    { id: "parti", email: "c@deviso.internal", created_at: ilYA(60) },
    { id: "client", email: "d@example.fr", created_at: ilYA(9999) },
  ];
  await purgeExpiredDemoAccounts({
    from: () => requete,
    auth: { admin: { listUsers: async () => ({ data: { users }, error: null }), deleteUser: async (id: string) => { partis.push(id); return { error: null }; } } },
  } as never);
  verifier("seule la démo quittée part : ni la neuve, ni la vivante, ni un vrai client", partis.join() === "parti", partis.join());

  process.exit(bilan() > 0 ? 1 : 0);
})();
