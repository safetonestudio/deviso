/**
 * Le FEC, jugé sur ce qu'il produit (20/11/2026).
 *
 * check:comptable lit la forme du code ; ce test exécute genererFec sur des
 * factures types et vérifie ce qu'un logiciel de cabinet vérifierait à
 * l'import : équilibre de chaque écriture, ordre chronologique, numérotation
 * continue par journal, lettrage facture / règlement, TVA sur encaissements
 * passée par le compte d'attente 44574 puis virée au 44571, ventes de biens au
 * 707 et TVA directement exigible, avoir en sens inverse, compte client stable
 * même si le client change de nom.
 *
 * Lancer : npx -y tsx scripts/e2e/fec.ts
 */
import { verifier, bilan } from "./lib.mjs";

(async () => {
  const { genererFec, genererCsvReglements, nomFichierFec, periodeAnnee } = await import("@/lib/exports-comptables");
  const { genererQuadra } = await import("@/lib/export-quadra");
  const { validerPlan, PLAN_PAR_DEFAUT } = await import("@/lib/plan-comptes-fec");
  const ligne = (pu: number, taux: number) => ({ description: "x", quantity: 1, unit_price: pu, total: pu, tva_rate: taux });

  const base = { tva_rate: 20, client_siren: "552100554", client_company: "Mairie Test" };
  const factures = [
    // 1. Prestation payée, TVA sur encaissements (défaut des services).
    { ...base, invoice_number: "F-1", issue_date: "2026-03-10", status: "paid", paid_at: "2026-04-02", total_ht: 1000, total_ttc: 1200, items: [ligne(1000, 20)], operation_category: "services" },
    // 2. Vente de biens, non payée : 707 et TVA exigible tout de suite.
    { ...base, invoice_number: "F-2", issue_date: "2026-03-05", status: "sent", total_ht: 500, total_ttc: 600, items: [ligne(500, 20)], operation_category: "goods", client_company: "Autre Nom" },
    // 3. Avoir sur la facture 1, remboursé.
    { ...base, invoice_number: "AV-1", issue_date: "2026-05-01", status: "paid", paid_at: "2026-05-03", total_ht: 100, total_ttc: 120, items: [ligne(100, 20)], invoice_type: "avoir", type_code: "381", operation_category: "services" },
    // 4. Prestation avec option pour les débits : TVA directement en 44571.
    { ...base, invoice_number: "F-3", issue_date: "2026-02-01", status: "paid", paid_at: "2026-02-20", total_ht: 200, total_ttc: 240, items: [ligne(200, 20)], operation_category: "services", payment_on_debit: true },
  ];

  const fec = genererFec(factures as never);
  const lignes = fec.split("\r\n").slice(1).map((l) => l.split("\t"));
  const C = { journal: 0, num: 2, date: 3, compte: 4, aux: 6, ref: 8, debit: 11, credit: 12, let: 13, dateLet: 14, valid: 15 };
  const n = (s: string) => Number(s.replace(",", "."));

  console.log("── Structure ──────────────────────────────────────────────────");
  verifier("18 colonnes sur chaque ligne", lignes.every((l) => l.length === 18));
  const parEcriture = new Map<string, string[][]>();
  for (const l of lignes) parEcriture.set(l[C.num], [...(parEcriture.get(l[C.num]) ?? []), l]);
  verifier(
    "chaque écriture est équilibrée (débit = crédit)",
    [...parEcriture.values()].every((ls) => Math.abs(ls.reduce((s, l) => s + n(l[C.debit]) - n(l[C.credit]), 0)) < 0.005),
  );
  const dates = lignes.map((l) => l[C.valid]);
  verifier("écritures dans l'ordre chronologique de validation", dates.every((d, i) => i === 0 || dates[i - 1] <= d), dates.join(" "));
  for (const j of ["VT", "BQ"]) {
    const nums = [...new Set(lignes.filter((l) => l[C.journal] === j).map((l) => l[C.num]))];
    verifier(`numérotation continue du journal ${j}`, nums.every((x, i) => x === `${j}${String(i + 1).padStart(6, "0")}`), nums.join(" "));
  }

  console.log("── Lettrage ───────────────────────────────────────────────────");
  const client411 = (ref: string) => lignes.filter((l) => l[C.ref] === ref && l[C.compte] === "411000");
  const f1 = client411("F-1");
  verifier("facture payée : ses deux lignes client portent la même lettre", f1.length === 2 && f1[0][C.let] !== "" && f1[0][C.let] === f1[1][C.let]);
  verifier("la date de lettrage est la date d'encaissement", f1.every((l) => l[C.dateLet] === "20260402"));
  verifier("facture non payée : pas de lettre", client411("F-2").every((l) => l[C.let] === ""));
  const lettres = ["F-1", "AV-1", "F-3"].map((r) => client411(r)[0][C.let]);
  verifier("une lettre différente par règlement", new Set(lettres).size === 3, lettres.join(" "));

  console.log("── TVA ────────────────────────────────────────────────────────");
  const sur = (ref: string, compte: string) => lignes.filter((l) => l[C.ref] === ref && l[C.compte] === compte);
  verifier("prestation : TVA d'abord en 44574 (non exigible)", sur("F-1", "445740").some((l) => l[C.journal] === "VT" && n(l[C.credit]) === 200));
  verifier(
    "au paiement : 44574 soldé et TVA virée au 44571",
    sur("F-1", "445740").some((l) => l[C.journal] === "BQ" && n(l[C.debit]) === 200) &&
      sur("F-1", "445710").some((l) => l[C.journal] === "BQ" && n(l[C.credit]) === 200),
  );
  const solde44574 = lignes.filter((l) => l[C.compte] === "445740" && ["F-1", "AV-1"].includes(l[C.ref])).reduce((s, l) => s + n(l[C.debit]) - n(l[C.credit]), 0);
  verifier("44574 soldé pour les documents payés", Math.abs(solde44574) < 0.005, String(solde44574));
  verifier("bien vendu : 707 et TVA directement en 44571", sur("F-2", "707000").length === 1 && sur("F-2", "445710").length === 1 && sur("F-2", "445740").length === 0);
  verifier("option pour les débits : TVA directement en 44571", sur("F-3", "445710").length === 1 && sur("F-3", "445740").length === 0);

  console.log("── Avoir et compte client ─────────────────────────────────────");
  verifier("avoir : le client est crédité, le produit débité", client411("AV-1").some((l) => l[C.journal] === "VT" && n(l[C.credit]) === 120) && sur("AV-1", "706000").some((l) => n(l[C.debit]) === 100));
  verifier("même SIREN, même compte client, même si le nom change", new Set(lignes.filter((l) => l[C.compte] === "411000").map((l) => l[C.aux])).size === 1);
  verifier("le compte client vient du SIREN", client411("F-1")[0][C.aux] === "C552100554");
  const accent = genererFec([{ ...factures[1], client_company: "Atelier 2030 Sète" }] as never).split("\r\n")[1].split("\t")[7];
  verifier("nom du client : accents retirés, lettres et chiffres gardés", accent === "ATELIER 2030 SETE", accent);


  console.log("── Exercice : chaque écriture sur sa propre date ──────────────");
  // Facture de décembre encaissée en janvier : sa vente est dans l'exercice
  // N, son règlement (et le virement 44574 -> 44571) dans l'exercice N+1.
  const aCheval = { ...base, invoice_number: "F-12", issue_date: "2026-12-15", status: "paid", paid_at: "2027-01-10T09:00:00+00:00", total_ht: 1000, total_ttc: 1200, items: [ligne(1000, 20)], operation_category: "services" };
  const lire = (fec: string) => fec.split("\r\n").slice(1).map((l) => l.split("\t"));
  const fec2026 = lire(genererFec([...factures, aCheval] as never, undefined, [], periodeAnnee(2026)));
  const fec2027 = lire(genererFec([aCheval] as never, undefined, [], periodeAnnee(2027)));
  verifier("FEC 2026 : aucune écriture datée hors de 2026", fec2026.every((l) => l[C.date] >= "20260101" && l[C.date] <= "20261231"), [...new Set(fec2026.map((l) => l[C.date]))].join(","));
  verifier("FEC 2026 : la vente de décembre y est, TVA en attente (44574)", fec2026.some((l) => l[C.ref] === "F-12" && l[C.journal] === "VT" && l[C.compte] === "445740"));
  verifier("FEC 2026 : son règlement de janvier n'y est pas", !fec2026.some((l) => l[C.ref] === "F-12" && l[C.journal] === "BQ"));
  verifier("FEC 2026 : la facture reste ouverte (pas de lettre ni de date de lettrage)", fec2026.filter((l) => l[C.ref] === "F-12" && l[C.compte] === "411000").every((l) => !l[C.let] && !l[C.dateLet]));
  verifier("FEC 2027 : le règlement y est, daté du 10/01/2027", fec2027.some((l) => l[C.ref] === "F-12" && l[C.journal] === "BQ" && l[C.date] === "20270110"));
  verifier("FEC 2027 : la TVA passe de 44574 à 44571 en 2027", fec2027.some((l) => l[C.compte] === "445740" && n(l[C.debit]) === 200) && fec2027.some((l) => l[C.compte] === "445710" && n(l[C.credit]) === 200));
  verifier("FEC 2027 : la vente de 2026 n'y est pas répétée", !fec2027.some((l) => l[C.journal] === "VT"));
  verifier("FEC 2027 : numérotation qui commence à BQ000001", fec2027[0]?.[C.num] === "BQ000001");
  verifier("sans exercice : tout sort, comme avant", lire(genererFec([aCheval] as never)).length === 7);
  const quadra2026 = genererQuadra([aCheval] as never, { periode: periodeAnnee(2026) });
  verifier("Quadra suit le même exercice (aucune date 2027)", !quadra2026.split("\r\n").some((l) => l.startsWith("M") && l.slice(14, 20).endsWith("27")));

  console.log("── Suite de l'audit : lettrage stable, comptes, acomptes ──────");
  const payee = (num: string, d: string) => ({ ...base, invoice_number: num, issue_date: d, status: "paid", paid_at: d, total_ht: 10, total_ttc: 12, items: [ligne(10, 20)], operation_category: "services" });
  const lettreDe = (fec: string, num: string) => lire(fec).find((l) => l[C.ref] === num && l[C.compte] === "411000")?.[C.let];
  const janv = genererFec([payee("2026-010", "2026-01-05")] as never);
  const fevr = genererFec([payee("2026-030", "2026-02-05")] as never);
  const tout2 = genererFec([payee("2026-010", "2026-01-05"), payee("2026-030", "2026-02-05")] as never);
  verifier("deux exports mensuels : deux lettres différentes sur le même compte client", lettreDe(janv, "2026-010") !== lettreDe(fevr, "2026-030"), `${lettreDe(janv, "2026-010")} / ${lettreDe(fevr, "2026-030")}`);
  verifier("une facture garde sa lettre d'un export à l'autre", lettreDe(janv, "2026-010") === lettreDe(tout2, "2026-010"));
  const av = genererFec([{ ...payee("AC-2026-010", "2026-03-01"), invoice_type: "avoir", type_code: "381" }, payee("2026-010", "2026-01-05")] as never);
  verifier("un avoir et une facture de même numéro n'ont pas la même lettre", lettreDe(av, "AC-2026-010") !== lettreDe(av, "2026-010"));
  const particulier = (nom: string) => lire(genererFec([{ ...payee("2026-001", "2026-01-05"), client_siren: null, client_company: null, client_name: nom }] as never))[0][C.aux];
  verifier("deux particuliers différents (« Paul Richard », « Léa Richard ») : deux comptes", particulier("Paul Richard") !== particulier("Léa Richard"), `${particulier("Paul Richard")} / ${particulier("Léa Richard")}`);
  verifier("compte d'un particulier : stable et sur 8 caractères", particulier("Paul Richard") === particulier("Paul Richard") && particulier("Paul Richard").length === 8);
  const acompteBiens = lire(genererFec([{ ...base, invoice_number: "2026-050", invoice_type: "acompte", issue_date: "2026-03-01", status: "sent", total_ht: 300, total_ttc: 360, items: [{ ...ligne(300, 20), nature: "goods" }], operation_category: "goods" }] as never));
  verifier("acompte sur une vente de biens, non payé : TVA en attente (44574), pas exigible", acompteBiens.some((l) => l[C.compte] === "445740" && n(l[C.credit]) === 60) && !acompteBiens.some((l) => l[C.compte] === "445710"));
  const venteBiens = lire(genererFec([{ ...base, invoice_number: "2026-051", issue_date: "2026-03-01", status: "sent", total_ht: 300, total_ttc: 360, items: [{ ...ligne(300, 20), nature: "goods" }], operation_category: "goods" }] as never));
  verifier("vente de biens ordinaire : TVA toujours exigible à la facture", venteBiens.some((l) => l[C.compte] === "445710" && n(l[C.credit]) === 60));

  console.log("── Sans la banque : le cabinet a déjà le relevé ───────────────");
  const sansBanque = { ...PLAN_PAR_DEFAUT, sansBanque: true };
  const sb = lire(genererFec([...factures, aCheval] as never, sansBanque, [], periodeAnnee(2026)));
  const surSb = (ref: string, compte: string) => sb.filter((l) => l[C.ref] === ref && l[C.compte] === compte);
  verifier("aucune écriture de banque : ni journal BQ, ni compte 512", !sb.some((l) => l[C.journal] === "BQ" || l[C.compte] === "512000"));
  verifier("facture payée : le client reste débiteur, le relevé du cabinet le soldera", surSb("F-1", "411000").length === 1 && n(surSb("F-1", "411000")[0][C.debit]) === 1200);
  verifier("aucune lettre orpheline : le cabinet lettre avec son relevé", sb.every((l) => l[C.let] === "" && l[C.dateLet] === ""));
  verifier(
    "prestation payée : la TVA passe de 44574 à 44571 en opérations diverses, à la date du paiement",
    surSb("F-1", "445740").some((l) => l[C.journal] === "OD" && n(l[C.debit]) === 200 && l[C.date] === "20260402") &&
      surSb("F-1", "445710").some((l) => l[C.journal] === "OD" && n(l[C.credit]) === 200),
  );
  verifier("avoir remboursé : le virement de TVA est en sens inverse", surSb("AV-1", "445740").some((l) => l[C.journal] === "OD" && n(l[C.credit]) === 20));
  verifier("option débits, vente impayée : rien en opérations diverses", !sb.some((l) => l[C.journal] === "OD" && ["F-2", "F-3"].includes(l[C.ref])));
  verifier("payée l'année suivante : sa TVA reste en attente dans l'exercice", !sb.some((l) => l[C.journal] === "OD" && l[C.ref] === "F-12"));
  const soldeTva = (ls: string[][], compte: string) => Math.round(ls.filter((l) => l[C.compte] === compte).reduce((s, l) => s + n(l[C.debit]) - n(l[C.credit]), 0) * 100);
  verifier("même TVA exigible et en attente qu'avec la banque", ["445710", "445740"].every((x) => soldeTva(sb, x) === soldeTva(fec2026, x)));
  const csv = genererCsvReglements([...factures, aCheval] as never, periodeAnnee(2026)).split("\r\n").slice(1).map((l) => l.split(";"));
  verifier("liste des règlements : les trois documents payés en 2026, par date", csv.map((l) => l[1]).join() === "F-3,F-1,AV-1", csv.map((l) => l[1]).join());
  verifier("liste des règlements : date du paiement, montant signé", csv[1][0] === "02/04/2026" && csv[1][5] === "1200,00" && csv[2][5] === "-120,00");
  const csv2027 = genererCsvReglements([{ ...aCheval, paid_at: null, updated_at: "2027-01-10T09:00:00+00:00", issue_date: "2026-12-15" }] as never, periodeAnnee(2027)).split("\r\n")[1].split(";");
  verifier("liste des règlements : code de paiement présent, date non saisie signalée", csv2027[6].startsWith("RF") && csv2027[7].includes("à vérifier"), csv2027.join(";"));
  const reglage = validerPlan({ sansBanque: true });
  verifier("le réglage est gardé par la validation du plan", "plan" in reglage && reglage.plan.sansBanque === true);
  verifier("contre-épreuve : un réglage qui n'est pas oui ou non est refusé", "erreur" in validerPlan({ sansBanque: "oui" }));
  verifier("contre-épreuve : journal OD déjà pris, refusé sans la banque", "erreur" in validerPlan({ sansBanque: true, journalAchats: "OD" }));
  verifier("un ancien plan qui utilise « OD » reste valide avec la banque", "plan" in validerPlan({ journalAchats: "OD" }));

  console.log("── Nom de fichier ─────────────────────────────────────────────");
  verifier("nom réglementaire SIREN + FEC + clôture", nomFichierFec("552 100 554 00010", "2026", "x") === "552100554FEC20261231.txt");
  verifier("sans SIREN : nom lisible", nomFichierFec(null, "2026", "Atelier") === "FEC_2026_Atelier.txt");

  console.log("── Plan de comptes du cabinet ─────────────────────────────────");
  const perso = validerPlan({ journalVentes: "ve", clients: "4110000", ventesServices: "706100", tvaNonExigible: "445741" });
  verifier("un plan personnalisé valide est accepté (journal mis en majuscules)", "plan" in perso && perso.plan.journalVentes === "VE");
  if ("plan" in perso) {
    const fecPerso = genererFec(factures as never, perso.plan).split("\r\n").slice(1).map((l) => l.split("\t"));
    verifier("le FEC utilise les comptes du cabinet", fecPerso.some((l) => l[C.compte] === "4110000") && fecPerso.some((l) => l[C.compte] === "706100") && fecPerso.some((l) => l[C.compte] === "445741"));
    verifier("le FEC utilise ses codes journaux", fecPerso.some((l) => l[C.journal] === "VE") && !fecPerso.some((l) => l[C.journal] === "VT"));
    verifier("plus aucun compte par défaut remplacé", !fecPerso.some((l) => ["411000", "706000", "445740"].includes(l[C.compte])));
  }
  verifier("contre-épreuve : un compte de TVA hors classe 4457 est refusé", "erreur" in validerPlan({ tvaCollectee: "601000" }));
  verifier("contre-épreuve : deux journaux identiques sont refusés", "erreur" in validerPlan({ journalVentes: "BQ" }));
  verifier("contre-épreuve : un compte non numérique est refusé", "erreur" in validerPlan({ banque: "51A" }));

  bilan();
})();
