/**
 * Paiement par carte (Stripe Connect), règles et écritures, sans réseau (09/12/2026).
 *
 * 1. Quand la carte est proposée : une seule règle (lib/paiement-carte-regles.ts)
 *    lue par l'écran, les courriels, la page publique et la session Stripe.
 * 2. Le lien public : signé, infalsifiable, propre à chaque facture.
 * 3. Les écritures : règlement au compte d'attente (pas en banque), frais en
 *    charge, versement en banque au montant net, compte d'attente soldé.
 *    Facture payée sans carte : inchangée (banque directement).
 * 4. Les frais annoncés à l'activation : 1,5 % + 0,25 € et 2,8 % + 0,25 €.
 *
 * Lancer : npx -y tsx scripts/e2e/carte.ts
 */
import { verifier, bilan } from "./lib.mjs";

(async () => {
  const R = await import("@/lib/paiement-carte-regles");
  const { fraisEstimes } = await import("@/lib/paiement-carte-tarif");
  const { ecrituresComptables } = await import("@/lib/exports-comptables");
  const { PLAN_PAR_DEFAUT, validerPlan } = await import("@/lib/plan-comptes-fec");

  console.log("── Quand la carte est proposée ────────────────────────────────");
  const compte = { stripe_account_id: "acct_x", livemode: false, charges_enabled: true, carte_active: true, carte_plafond: null };
  const f = { status: "sent", invoice_type: "standard", total_ttc: 1200, carte_retiree: false };
  const ok = (fa: object, co: object | null, reelle = false) => R.carteProposee({ ...f, ...fa }, co === null ? null : { ...compte, ...co }, reelle);
  verifier("facture envoyée, compte prêt : proposée", ok({}, {}).ok === true);
  verifier("sans compte : non", (ok({}, null) as { raison?: string }).raison === "pas_de_compte");
  verifier("compte de test avec la clé réelle : non", (ok({}, {}, true) as { raison?: string }).raison === "autre_mode");
  verifier("compte réel avec la clé de test : non", (ok({}, { livemode: true }, false) as { raison?: string }).raison === "autre_mode");
  verifier("inscription Stripe inachevée : non", (ok({}, { charges_enabled: false }) as { raison?: string }).raison === "compte_incomplet");
  verifier("désactivée par l'utilisateur : non", (ok({}, { carte_active: false }) as { raison?: string }).raison === "carte_desactivee");
  verifier("retirée de cette facture : non", (ok({ carte_retiree: true }, {}) as { raison?: string }).raison === "retiree_de_la_facture");
  verifier("brouillon : non", (ok({ status: "draft" }, {}) as { raison?: string }).raison === "pas_envoyee");
  verifier("déjà payée : non", (ok({ status: "paid" }, {}) as { raison?: string }).raison === "pas_envoyee");
  verifier("avoir : non", (ok({ invoice_type: "avoir" }, {}) as { raison?: string }).raison === "avoir");
  verifier("facture corrigée par un avoir émis : non", (ok({ avoir_emis: true }, {}) as { raison?: string }).raison === "annulee_par_avoir");
  verifier("moins de 0,50 € : non", (ok({ total_ttc: 0.49 }, {}) as { raison?: string }).raison === "montant_nul");
  verifier("au-delà du plafond : non", (ok({ total_ttc: 1200.01 }, { carte_plafond: "1200" }) as { raison?: string }).raison === "au_dela_du_plafond");
  verifier("égal au plafond : oui", ok({ total_ttc: 1200 }, { carte_plafond: 1200 }).ok === true);
  verifier("centimes arrondis (19,999 → 2000)", R.enCentimes(19.999) === 2000 && R.enCentimes("1234.56") === 123456);
  verifier("clé réelle reconnue, clé de test non", R.cleReelle("sk_live_x") && R.cleReelle("rk_live_x") && !R.cleReelle("sk_test_x") && !R.cleReelle(undefined));

  console.log("── Lien public signé ──────────────────────────────────────────");
  const cle = "k".repeat(40);
  const id = "0b6d1d3e-1f2a-4c5b-9d8e-7f6a5b4c3d2e";
  const autre = "1b6d1d3e-1f2a-4c5b-9d8e-7f6a5b4c3d2e";
  const j = R.jetonCarte(id, cle);
  verifier("le jeton se relit", R.lireJetonCarte(j, cle) === id);
  verifier("signature d'une autre facture refusée", R.lireJetonCarte(`${autre}.${j.split(".")[1]}`, cle) === null);
  verifier("signature modifiée refusée", R.lireJetonCarte(j.slice(0, -1) + (j.endsWith("A") ? "B" : "A"), cle) === null);
  verifier("autre secret refusé", R.lireJetonCarte(j, "z".repeat(40)) === null);
  verifier("sans signature refusé", R.lireJetonCarte(id, cle) === null);
  let leve = false;
  const avant = process.env.PAIEMENT_CARTE_SECRET;
  process.env.PAIEMENT_CARTE_SECRET = "court";
  try { R.jetonCarte(id); } catch { leve = true; }
  process.env.PAIEMENT_CARTE_SECRET = avant;
  verifier("secret absent ou court : refus net, pas de lien faible", leve);
  verifier("date de paiement à l'heure de Paris (23 h 30 UTC le 31/12 → 01/01)", R.jourParisDepuisStripe(Date.UTC(2026, 11, 31, 23, 30) / 1000) === "2027-01-01");

  console.log("── Écritures d'une facture payée par carte ────────────────────");
  const ligne = (pu: number) => ({ description: "x", quantity: 1, unit_price: pu, total: pu, tva_rate: 20, nature: "services" });
  const base = { tva_rate: 20, client_siren: "552100554", client_company: "Client Test", operation_category: "services", items: [ligne(1000)], total_ht: 1000, total_ttc: 1200 };
  const factures = [
    { ...base, id: "a", invoice_number: "F-1", issue_date: "2026-03-01", status: "paid", paid_at: "2026-03-10", payment_mode: "carte",
      carte: { frais: 18.25, net: 1181.75, payout_id: "po_1", verse_le: "2026-03-17T00:00:00Z" } },
    { ...base, id: "b", invoice_number: "F-2", issue_date: "2026-03-02", status: "paid", paid_at: "2026-03-11", payment_mode: "carte",
      carte: { frais: 18.25, net: 1181.75, payout_id: "po_1", verse_le: "2026-03-17T00:00:00Z" } },
    // Payée par carte, pas encore versée : l'attente reste ouverte de son net.
    { ...base, id: "c", invoice_number: "F-3", issue_date: "2026-03-03", status: "paid", paid_at: "2026-03-12", payment_mode: "carte",
      carte: { frais: 18.25, net: 1181.75, payout_id: null, verse_le: null } },
    // Payée par virement : banque directement, rien ne change.
    { ...base, id: "d", invoice_number: "F-4", issue_date: "2026-03-04", status: "paid", paid_at: "2026-03-13", payment_mode: "virement" },
  ];
  // Les versements viennent de versements_carte (montant EXACT du virement,
  // période de son arrivée), pas de la somme des paiements exportés : po_1
  // regroupe F-1 et F-2 ; po_2, d'un paiement d'une autre période, ne doit
  // pas être reconstruit à partir des factures.
  const versements = [{ payout_id: "po_1", montant: 2363.5, arrive_le: "2026-03-17T00:00:00Z" }];
  const ec = ecrituresComptables(factures as never, PLAN_PAR_DEFAUT, [], versements);
  const ecSans = ecrituresComptables(factures as never, PLAN_PAR_DEFAUT);
  verifier("sans versement enregistré, aucun versement inventé depuis les factures", !ecSans.some((e) => e.lib === "Versement Stripe"));
  const P = PLAN_PAR_DEFAUT;
  const solde = (compte: string) => Math.round(ec.flatMap((e) => e.lignes).filter((l) => l.compte === compte).reduce((s, l) => s + l.debit - l.credit, 0) * 100) / 100;
  verifier("chaque écriture équilibrée", ec.every((e) => Math.abs(e.lignes.reduce((s, l) => s + l.debit - l.credit, 0)) < 0.005));
  const regl = (ref: string) => ec.find((e) => e.ref === ref && e.lib.startsWith("Reglement"))!;
  verifier("règlement carte : compte d'attente, pas la banque", regl("F-1").lignes.some((l) => l.compte === P.attenteCarte && l.debit === 1200) && !regl("F-1").lignes.some((l) => l.compte === P.banque));
  verifier("règlement carte daté du jour du paiement", regl("F-1").date === "20260310");
  verifier("règlement virement : banque, inchangé", regl("F-4").lignes.some((l) => l.compte === P.banque && l.debit === 1200) && !regl("F-4").lignes.some((l) => l.compte === P.attenteCarte));
  const frais = ec.filter((e) => e.lib.startsWith("Frais carte"));
  verifier("une écriture de frais par paiement carte (3)", frais.length === 3);
  verifier("frais en charge (627800) au jour du paiement", frais.every((e) => e.lignes.some((l) => l.compte === P.fraisCarte && l.debit === 18.25)) && frais[0].date === "20260310");
  const vers = ec.filter((e) => e.lib === "Versement Stripe");
  verifier("un seul versement pour les deux paiements versés ensemble", vers.length === 1);
  verifier("versement en banque au montant exact du virement (2 363,50)", vers[0]?.lignes.some((l) => l.compte === P.banque && l.debit === 2363.5));
  verifier("versement daté de l'arrivée en banque", vers[0]?.date === "20260317");
  verifier("compte d'attente = net du seul paiement non versé (1 181,75)", solde(P.attenteCarte) === 1181.75);
  verifier("banque = virement F-4 + versement Stripe", solde(P.banque) === 1200 + 2363.5);
  verifier("frais totaux 54,75", solde(P.fraisCarte) === 54.75);
  verifier("client soldé", solde(P.clients) === 0);

  console.log("── Plan de comptes ────────────────────────────────────────────");
  verifier("comptes par défaut 511200 et 627800", P.attenteCarte === "511200" && P.fraisCarte === "627800");
  verifier("attente = banque refusé", "erreur" in validerPlan({ attenteCarte: "512000" }));
  verifier("frais hors classe 62 refusé", "erreur" in validerPlan({ fraisCarte: "706000" }));
  verifier("plan ancien (sans ces comptes) complété par défaut", (validerPlan({ banque: "512100" }) as { plan: typeof P }).plan.attenteCarte === "511200");

  console.log("── Frais annoncés ─────────────────────────────────────────────");
  verifier("1 000 € particulier : 15,25 €", fraisEstimes(1000, "particulier") === 15.25);
  verifier("1 000 € professionnelle : 28,25 €", fraisEstimes(1000, "professionnelle") === 28.25);
  verifier("100 € particulier : 1,75 €", fraisEstimes(100, "particulier") === 1.75);

  bilan();
})();
