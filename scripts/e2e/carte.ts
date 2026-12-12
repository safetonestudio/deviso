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
  const ec = ecrituresComptables(factures as never, PLAN_PAR_DEFAUT, [], undefined, versements);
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

  console.log("── Remboursement, double paiement : l'attente se solde ───────");
  {
    const { paiementPrincipal } = await import("@/lib/paiement-carte-export");
    const pay = (id: string, montant: number, paye_le: string, extra = {}) => ({ id, invoice_id: "fA", montant, frais: 1.75, net: montant - 1.75, payout_id: null, verse_le: null, paye_le, rembourse_montant: 0, rembourse_le: null, ...extra });
    const fA = { id: "fA", status: "paid", payment_mode: "carte", total_ttc: 100 };
    const p1 = pay("p1", 100, "2026-06-01T10:00:00Z"), p2 = pay("p2", 100, "2026-06-01T10:05:00Z"), p0 = pay("p0", 90, "2026-05-31T10:00:00Z");
    verifier("principal : premier paiement au montant exact", paiementPrincipal(fA, [p2, p0, p1])?.id === "p1");
    verifier("principal : aucun si payée autrement (virement)", paiementPrincipal({ ...fA, payment_mode: "virement" }, [p1]) === null);
    verifier("principal : aucun si la facture n'est pas payée", paiementPrincipal({ ...fA, status: "sent" }, [p1]) === null);
    verifier("principal : aucun si aucun paiement au bon montant", paiementPrincipal(fA, [p0]) === null);
    verifier("principal : montants en texte (numeric) comparés au centime", paiementPrincipal({ ...fA, total_ttc: "100.00" }, [{ ...p1, montant: "100.00" }])?.id === "p1");

    // Scénario complet : F-9 (100 €) payée par carte (frais 1,75), le client
    // paie une 2e fois (doublon, frais 1,75), le doublon est remboursé
    // (100 €), puis Stripe verse : 100 - 1,75 + 100 - 1,75 - 100 = 96,50.
    const f9 = { invoice_number: "F-9", issue_date: "2026-06-01", status: "paid", paid_at: "2026-06-01", payment_mode: "carte", total_ht: 100, total_ttc: 100, tva_rate: 0, items: [{ description: "x", quantity: 1, unit_price: 100, total: 100, tva_rate: 0 }], operation_category: "services", client_company: "Client Neuf", client_siren: "552100554", carte: { frais: 1.75, net: 98.25, payout_id: "po_9", verse_le: "2026-06-05T00:00:00Z" } };
    const mouvements = [
      { nature: "paiement_non_affecte" as const, date: "2026-06-01T10:05:00Z", montant: 100, frais: 1.75, ref: "F-9", client_company: "Client Neuf", client_siren: "552100554" },
      { nature: "remboursement" as const, date: "2026-06-02T09:00:00Z", montant: 100, ref: "F-9", client_company: "Client Neuf", client_siren: "552100554" },
      { payout_id: "po_9", montant: 96.5, arrive_le: "2026-06-05T00:00:00Z" },
    ];
    const e9 = ecrituresComptables([f9] as never, PLAN_PAR_DEFAUT, [], undefined, mouvements);
    const s9 = (c: string) => Math.round(e9.flatMap((e) => e.lignes).filter((l) => l.compte === c).reduce((t, l) => t + l.debit - l.credit, 0) * 100) / 100;
    verifier("double paiement + remboursement + versement : chaque écriture équilibrée", e9.every((e) => Math.abs(e.lignes.reduce((t, l) => t + l.debit - l.credit, 0)) < 0.005));
    verifier("compte d'attente 511200 soldé à zéro", s9(P.attenteCarte) === 0, String(s9(P.attenteCarte)));
    verifier("client soldé (doublon reçu puis rendu)", s9(P.clients) === 0, String(s9(P.clients)));
    verifier("banque = versement exact 96,50", s9(P.banque) === 96.5);
    verifier("frais des deux paiements en charge (3,50)", s9(P.fraisCarte) === 3.5);
    verifier("doublon : écriture « Paiement carte non affecte » au client", e9.some((e) => e.lib === "Paiement carte non affecte F-9" && e.lignes.some((l) => l.compte === P.clients && l.credit === 100)));
    verifier("remboursement daté du jour du remboursement", e9.find((e) => e.lib === "Remboursement carte F-9")?.date === "20260602");

    // Remboursement total de la facture, corrigée ensuite par un avoir :
    // le client et l'attente se soldent, le CA est annulé.
    const av9 = { ...f9, invoice_number: "AV-9", invoice_type: "avoir", type_code: "381", status: "sent", payment_mode: null, carte: null, issue_date: "2026-06-03" };
    const eAv = ecrituresComptables([f9, av9] as never, PLAN_PAR_DEFAUT, [], undefined, [
      { nature: "remboursement" as const, date: "2026-06-03T09:00:00Z", montant: 100, ref: "F-9", client_company: "Client Neuf", client_siren: "552100554" },
    ]);
    const sAv = (c: string) => Math.round(eAv.flatMap((e) => e.lignes).filter((l) => l.compte === c).reduce((t, l) => t + l.debit - l.credit, 0) * 100) / 100;
    verifier("remboursement + avoir : client soldé", sAv(P.clients) === 0, String(sAv(P.clients)));
    verifier("remboursement + avoir : attente = - frais (Stripe les garde)", sAv(P.attenteCarte) === -1.75 + 0, String(sAv(P.attenteCarte)));
    verifier("remboursement + avoir : chiffre d'affaires annulé", sAv(P.ventesServices) === 0);
  }

  console.log("── Ni deux fois, ni au-delà de ce que Stripe accepte ─────────");
  verifier("paiement carte déjà reçu : plus proposée (raison deja_payee_carte)", (ok({ deja_payee_carte: true }, {}) as { raison?: string }).raison === "deja_payee_carte");
  verifier("999 999,99 € : proposée", ok({ total_ttc: 999999.99 }, {}).ok === true);
  verifier("1 000 000 € : refusée (maximum Stripe)", ok({ total_ttc: 1000000 }, {}).ok === false);
  verifier("0,50 € : proposée ; 0,49 € : non", ok({ total_ttc: 0.5 }, {}).ok === true && ok({ total_ttc: 0.49 }, {}).ok === false);
  verifier("montant en texte « 1200.00 » : proposée", ok({ total_ttc: "1200.00" }, {}).ok === true);
  verifier("annulée / payée / brouillon : non", ["cancelled", "paid", "draft", "overdue"].every((st) => ok({ status: st }, {}).ok === false));
  verifier("centimes : 0,1 + 0,2 = 30 centimes, « 19.99 » = 1999, 1234567.89 exact", R.enCentimes(0.1 + 0.2) === 30 && R.enCentimes("19.99") === 1999 && R.enCentimes("1234567.89") === 123456789);
  {
    // Avoir remboursé par carte dans Stripe : sortie du compte d'attente.
    const fC = { invoice_number: "F-C", issue_date: "2026-07-01", status: "paid", paid_at: "2026-07-01", payment_mode: "carte", total_ht: 50, total_ttc: 50, tva_rate: 0, items: [{ description: "x", quantity: 1, unit_price: 50, total: 50, tva_rate: 0 }], operation_category: "services", client_company: "C", client_siren: "552100554", carte: { frais: 1, net: 49, payout_id: null, verse_le: null } };
    const avC = { ...fC, invoice_number: "AV-C", invoice_type: "avoir", type_code: "381", carte: null, rembourse_par_carte: true, paid_at: "2026-07-02" };
    const eC = ecrituresComptables([fC, avC] as never, PLAN_PAR_DEFAUT);
    const sC = (c: string) => Math.round(eC.flatMap((e) => e.lignes).filter((l) => l.compte === c).reduce((t, l) => t + l.debit - l.credit, 0) * 100) / 100;
    verifier("avoir remboursé par carte : aucune ligne de banque", sC(P.banque) === 0, String(sC(P.banque)));
    verifier("avoir remboursé par carte : attente = - frais, client soldé", sC(P.attenteCarte) === -1 && sC(P.clients) === 0, `${sC(P.attenteCarte)} ${sC(P.clients)}`);
    const avPaypal = { ...avC, rembourse_par_carte: false };
    const eP = ecrituresComptables([{ ...fC, carte: null, payment_mode: "carte" }, avPaypal] as never, PLAN_PAR_DEFAUT);
    verifier("avoir « carte / en ligne » sans remboursement Stripe (PayPal) : banque, comme avant", eP.some((e) => e.lib === "Remboursement AV-C" && e.lignes.some((l) => l.compte === P.banque)));
  }

  console.log("── Exercice : émise une année, réglée l'autre ─────────────────");
  {
    const { periodeAnnee } = await import("@/lib/exports-comptables");
    const base = { issue_date: "2026-12-20", status: "paid", paid_at: "2027-01-05", total_ht: 100, total_ttc: 120, tva_rate: 20, items: [{ description: "x", quantity: 1, unit_price: 100, total: 100, tva_rate: 20 }], operation_category: "services", client_company: "C", client_siren: "552100554" };
    const fD = { ...base, invoice_number: "F-DEC" };
    const fV = { ...base, invoice_number: "F-VIR", paid_at: "2026-12-28" };
    const e26 = ecrituresComptables([fD, fV] as never, PLAN_PAR_DEFAUT, [], periodeAnnee(2026));
    const e27 = ecrituresComptables([fD, fV] as never, PLAN_PAR_DEFAUT, [], periodeAnnee(2027));
    const s = (e: typeof e26, c: string) => Math.round(e.flatMap((x) => x.lignes).filter((l) => l.compte === c).reduce((t, l) => t + l.debit - l.credit, 0) * 100) / 100;
    verifier("2026 : vente de F-DEC, sans son règlement de 2027", e26.some((e) => e.lib === "Facture F-DEC") && !e26.some((e) => e.lib === "Reglement F-DEC"));
    verifier("2026 : F-VIR payée en 2026, vente et règlement", e26.some((e) => e.lib === "Reglement F-VIR"));
    verifier("2026 : aucune écriture datée de 2027", e26.every((e) => e.date.startsWith("2026")), e26.map((e) => e.date).join(","));
    verifier("2026 : client dû de 120 € en fin d'exercice (F-DEC)", s(e26, P.clients) === 120, String(s(e26, P.clients)));
    verifier("2027 : règlement seul de F-DEC, daté de janvier", e27.length === 1 && e27[0].lib === "Reglement F-DEC" && e27[0].date === "20270105", JSON.stringify(e27.map((e) => [e.lib, e.date])));
    verifier("2027 : pas de lettre sans sa contrepartie", e27.flatMap((e) => e.lignes).every((l) => !l.lettrage));
    verifier("deux exercices réunis : clients soldés, banque 240 (deux règlements)", Math.round((s(e26, P.clients) + s(e27, P.clients)) * 100) === 0 && s(e26, P.banque) + s(e27, P.banque) === 240, `${s(e26, P.clients) + s(e27, P.clients)} ${s(e26, P.banque) + s(e27, P.banque)}`);
  }

  console.log("── « Je reçois déjà la banque » et paiements par carte ────────");
  {
    const { periodeAnnee, genererCsvReglements, genererFec } = await import("@/lib/exports-comptables");
    const { genererQuadra } = await import("@/lib/export-quadra");
    const { jourParis } = await import("@/lib/paiement-carte-export");
    const ligne = [{ description: "x", quantity: 1, unit_price: 100, total: 100, tva_rate: 20, nature: "services" }];
    const base = { issue_date: "2026-05-04", status: "paid", total_ht: 100, total_ttc: 120, tva_rate: 20, items: ligne, operation_category: "services" };
    // Client SANS SIREN, accentué : le compte auxiliaire vient du nom seul.
    const fCb = { ...base, invoice_number: "2026-101", paid_at: "2026-05-10", payment_mode: "carte", client_company: "Éléonore Façades", carte: { frais: 2.05, net: 117.95, payout_id: "po_a", verse_le: "2026-05-14" } };
    const fVir = { ...base, invoice_number: "2026-102", paid_at: "2026-05-11", payment_mode: "virement", client_company: "Autre Client" };
    const mvts = [
      { nature: "paiement_non_affecte" as const, date: "2026-05-12", montant: 120, frais: 2.05, ref: "2026-101", client_company: "Éléonore Façades" },
      { nature: "remboursement" as const, date: "2026-05-13", montant: 120, ref: "2026-101", client_company: "Éléonore Façades" },
      { payout_id: "po_000000000001", montant: 115.9, arrive_le: "2026-05-14" },
    ];
    const P26 = periodeAnnee(2026), SB = { ...PLAN_PAR_DEFAUT, sansBanque: true };
    const avec = ecrituresComptables([fCb, fVir] as never, PLAN_PAR_DEFAUT, [], P26, mvts);
    const sans = ecrituresComptables([fCb, fVir] as never, SB, [], P26, mvts);
    const solde = (e: typeof avec, c: string, aux?: string) => Math.round(e.flatMap((x) => x.lignes).filter((l) => l.compte === c && (!aux || l.auxNum === aux)).reduce((t, l) => t + l.debit - l.credit, 0) * 100) / 100;
    const auxDe = (e: typeof avec, lib: string) => e.find((x) => x.lib === lib)?.lignes.find((l) => l.compte === P.clients)?.auxNum;
    const auxCb = auxDe(avec, "Facture 2026-101")!;
    verifier("doublon et remboursement sur le MÊME compte client que la facture (sans SIREN)", auxDe(avec, "Paiement carte non affecte 2026-101") === auxCb && auxDe(avec, "Remboursement carte 2026-101") === auxCb, auxCb);
    verifier("avec la banque : attente soldée par le versement, banque = 120 + 115,90", solde(avec, P.attenteCarte) === 0 && solde(avec, P.banque) === 235.9, `${solde(avec, P.attenteCarte)} ${solde(avec, P.banque)}`);
    verifier("sans la banque : ni compte ni journal de banque", sans.every((e) => e.journal !== P.journalBanque && e.lignes.every((l) => l.compte !== P.banque)));
    verifier("sans la banque : le règlement par carte reste, en opérations diverses", sans.some((e) => e.lib === "Reglement 2026-101" && e.journal === P.journalOd));
    verifier("sans la banque : le règlement par virement sort (le relevé l'apporte)", !sans.some((e) => e.lib === "Reglement 2026-102"));
    verifier("sans la banque : client carte soldé, client virement encore dû", solde(sans, P.clients, auxCb) === 0 && solde(sans, P.clients) === 120, `${solde(sans, P.clients, auxCb)} ${solde(sans, P.clients)}`);
    verifier("sans la banque : attente = exactement le versement que montrera le relevé", solde(sans, P.attenteCarte) === 115.9, String(solde(sans, P.attenteCarte)));
    verifier("sans la banque : mêmes frais, mêmes TVA qu'avec", [P.fraisCarte, P.tvaCollectee, P.tvaNonExigible].every((c) => solde(sans, c) === solde(avec, c)) && solde(sans, P.tvaCollectee) === -40);
    verifier("sans la banque : facture carte lettrée, facture virement non", sans.some((e) => e.ref === "2026-101" && e.lignes.some((l) => l.lettrage)) && sans.filter((e) => e.ref === "2026-102").every((e) => e.lignes.every((l) => !l.lettrage)));
    const csv = genererCsvReglements([fCb, fVir] as never, P26).split("\r\n");
    verifier("liste jointe : la facture carte est signalée déjà écrite, pas le virement", /2026-101.*Par carte \(Stripe\)/.test(csv.find((l) => l.includes("2026-101")) ?? "") && !/Stripe/.test(csv.find((l) => l.includes("2026-102")) ?? "Stripe"));
    for (const [nom, plan] of [["avec", PLAN_PAR_DEFAUT], ["sans", SB]] as const) {
      const eFec = genererFec([fCb, fVir] as never, plan, [], P26, mvts).split("\r\n").length - 1;
      const eQ = genererQuadra([fCb, fVir] as never, { plan, periode: P26 }, [], mvts).split("\r\n").filter((l) => l.startsWith("M")).length;
      verifier(`${nom} la banque : Quadra porte les mêmes lignes que le FEC`, eFec === eQ && eFec > 0, `${eFec} ${eQ}`);
    }
    // Nouvel An, heure de Paris : 23 h 30 UTC le 31 = 0 h 30 le 1er.
    verifier("1er janvier 0 h 30 à Paris : daté du 1er janvier", jourParis("2026-12-31T23:30:00Z") === "2027-01-01" && jourParis("2026-12-31T22:30:00Z") === "2026-12-31");
    const hors = [{ ...mvts[0], date: "2027-01-01" }, { ...mvts[1], date: "2025-12-31" }, { payout_id: "po_000000000002", montant: 5, arrive_le: "2027-01-02" }];
    verifier("aucun mouvement carte d'une autre année dans l'export", ecrituresComptables([], PLAN_PAR_DEFAUT, [], P26, hors as never).length === 0);
  }

  console.log("── Frais annoncés ─────────────────────────────────────────────");
  verifier("1 000 € particulier : 15,25 €", fraisEstimes(1000, "particulier") === 15.25);
  verifier("1 000 € professionnelle : 28,25 €", fraisEstimes(1000, "professionnelle") === 28.25);
  verifier("100 € particulier : 1,75 €", fraisEstimes(100, "particulier") === 1.75);

  bilan();
})();
