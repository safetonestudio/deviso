/**
 * Calculs de l'Accueil et de l'Activité (lib/tableau-de-bord.ts), 04/12/2026.
 *
 * Fixe la règle du chiffre d'affaires (date du PAIEMENT, hors taxes, avoirs
 * retranchés), les délais de paiement, l'encours, le flux par semaine, les
 * devis et le fil d'activité sur un jeu de factures écrit à la main, dont
 * chaque résultat attendu se recalcule de tête.
 *
 * Lancer : npx -y tsx scripts/e2e/tableau-de-bord.ts
 */
import { verifier, bilan } from "./lib.mjs";

(async () => {
  const tb = await import("@/lib/tableau-de-bord");
  const { lignesRecettes } = await import("@/lib/recettes");
  type F = import("@/lib/tableau-de-bord").FactureTb;
  type D = import("@/lib/tableau-de-bord").DevisTb;

  const AUJ = "2026-12-03";
  const f = (o: Partial<F>): F => ({
    id: o.id ?? Math.random().toString(36).slice(2), invoice_number: "FAC-1", client_name: "Client", client_company: null,
    status: "paid", invoice_type: "standard", total_ht: 1000, total_ttc: 1200, paid_at: null, issue_date: "2026-01-10",
    due_date: null, created_at: "2026-01-10T10:00:00Z", proposal_id: null, last_reminder_sent_at: null, reminder_count: 0, ...o,
  } as F);
  const d = (o: Partial<D>): D => ({
    id: o.id ?? Math.random().toString(36).slice(2), title: "Site", client_name: "Client", client_company: null, status: "sent",
    total_ht: 1000, total_ttc: 1200, created_at: "2026-11-01T10:00:00Z", viewed_at: null, signed_at: null, valid_until: null, reminder_count: 0, ...o,
  } as D);

  const factures: F[] = [
    // Émise en mars, payée en avril : appartient à avril.
    f({ id: "a", client_company: "Agence", issue_date: "2026-03-20", paid_at: "2026-04-05", due_date: "2026-04-19", total_ht: 2000, total_ttc: 2400 }),
    // Payée sans date de paiement : retombe sur l'émission, n'entre pas dans les délais.
    f({ id: "b", client_name: "Lucas", issue_date: "2026-06-10", paid_at: null, total_ht: 500, total_ttc: 600 }),
    // Avoir payé : se retranche.
    f({ id: "c", client_company: "Agence", invoice_type: "avoir", issue_date: "2026-05-02", paid_at: "2026-05-02", total_ht: 300, total_ttc: 360 }),
    // Année précédente.
    f({ id: "d", client_company: "Agence", issue_date: "2025-02-01", paid_at: "2025-02-15", due_date: "2025-03-03", total_ht: 800, total_ttc: 960 }),
    // En retard (échéance le 29/11), relancée le 2/12.
    f({ id: "e", client_name: "Pierre", status: "sent", issue_date: "2026-10-30", due_date: "2026-11-29", total_ht: 550, total_ttc: 660, last_reminder_sent_at: "2026-12-02T08:00:00Z", invoice_number: "FAC-8" }),
    // À venir le 23/12.
    f({ id: "g", client_name: "Camille", status: "sent", issue_date: "2026-11-23", due_date: "2026-12-23", total_ht: 1150, total_ttc: 1380 }),
    // Brouillon : ne compte nulle part.
    f({ id: "h", status: "draft", invoice_number: null, total_ht: 9999, total_ttc: 9999 }),
    // Payée cette semaine (lundi 30/11), 4 jours avant l'échéance.
    f({ id: "i", client_name: "Lucas", issue_date: "2026-11-05", paid_at: "2026-12-01", due_date: "2026-12-05", total_ht: 400, total_ttc: 480, invoice_number: "FAC-11" }),
  ];
  const lignes = lignesRecettes(factures);

  console.log("── Chiffre d'affaires : date du paiement, HT, avoirs ─────────");
  const c26 = tb.cumulAnnee(lignes, 2026, AUJ);
  verifier("CA 2026 = 2000 + 500 - 300 + 400 = 2600 HT", c26.total === 2600, String(c26.total));
  verifier("année en cours arrêtée à aujourd'hui (337 jours au 3 décembre)", c26.jours.length === 337, String(c26.jours.length));
  verifier("facture émise en mars, payée en avril : rien en mars", c26.jours[tb.rangDansAnnee("2026-03-31")] === 0);
  verifier("... et 2000 au 5 avril", c26.jours[tb.rangDansAnnee("2026-04-05")] === 2000);
  verifier("l'avoir du 2 mai se retranche", c26.jours[tb.rangDansAnnee("2026-05-02")] === 1700);
  const c25 = tb.cumulAnnee(lignes, 2025);
  verifier("année précédente complète (365 jours), 800 HT", c25.jours.length === 365 && c25.total === 800);
  verifier("brouillon ignoré", !lignes.some((l) => l.id === "h"));

  console.log("── Fin d'année prévue ─────────────────────────────────────────");
  const prev = tb.previsionFinAnnee(factures, c26.total, AUJ);
  verifier("prévision = CA + factures dues d'ici le 31/12, hors retard (2600 + 1150)", prev.montant === 3750 && prev.factures === 1, JSON.stringify(prev));

  console.log("── Ce que les clients doivent (TTC) ──────────────────────────");
  const du = tb.encours(factures, AUJ);
  verifier("encours 660 + 1380 = 2040, dont 660 en retard", du.total === 2040 && du.enRetard === 660 && du.aVenir === 1380, JSON.stringify(du));
  verifier("retard de 4 jours, relance du 2 décembre", du.creances[0].retard === 4 && du.creances[0].derniereRelance === "2026-12-02");

  console.log("── Flux par semaine (HT) ─────────────────────────────────────");
  const s = tb.fluxSemaines(lignes, factures, AUJ);
  verifier("16 semaines, la 8e commence le lundi 30 novembre", s.length === 16 && s[7].debut === "2026-11-30", s[7].debut);
  verifier("encaissé de la semaine en cours : 400", s[7].encaisse === 400);
  verifier("retard posé sur la 1re semaine à venir : 550", s[8].enRetard === 550);
  verifier("attendu le 23/12 sur la semaine du 21 : 1150", s.find((x) => x.debut === "2026-12-21")?.attendu === 1150);

  console.log("── Délais de paiement ────────────────────────────────────────");
  const p12 = tb.periode("12m", AUJ);
  verifier("période de 12 mois : du 4 décembre 2025 au 3 décembre 2026", p12.debut === "2025-12-04" && p12.fin === AUJ, p12.debut);
  const dl = tb.delaisPaiement(factures, p12);
  // a : 16 jours (20/03 -> 05/04) ; i : 26 jours (05/11 -> 01/12). b sans date de paiement, c avoir : exclus.
  verifier("délai moyen (16 + 26) / 2 = 21 jours, sur 2 factures", dl.moyen === 21 && dl.factures === 2, JSON.stringify(dl));
  verifier("délai accordé le plus courant : 30 jours", dl.delaiCourant === 30, String(dl.delaiCourant));
  const agence = dl.clients.find((x) => x.client === "Agence");
  verifier("Agence a payé 14 jours avant l'échéance", agence?.retardMoyen === -14, JSON.stringify(agence));

  console.log("── Devis ─────────────────────────────────────────────────────");
  const devis: D[] = [
    d({ id: "d1", status: "signed", total_ht: 3000, viewed_at: "2026-11-19T10:00:00Z", signed_at: "2026-11-24T10:00:00Z", client_company: "Cabinet Martin", title: "Formation" }),
    d({ id: "d2", status: "viewed", viewed_at: "2026-12-02T09:00:00Z", client_company: "Boutique", valid_until: "2027-01-08" }),
    d({ id: "d3", status: "sent", reminder_count: 1, created_at: "2026-11-10T10:00:00Z" }),
    d({ id: "d4", status: "draft", total_ht: 99999 }),
  ];
  const pc = tb.parcoursDevis(devis, p12);
  verifier("3 envoyés (brouillon exclu), 2 ouverts, 1 signé", pc.envoyes === 3 && pc.ouverts === 2 && pc.signes === 1, JSON.stringify(pc));
  verifier("montants HT : 5000 envoyés, 3000 signés", pc.htEnvoyes === 5000 && pc.htSignes === 3000);
  verifier("devis moyen signé 3000 HT", pc.moyenSigneHt === 3000);

  console.log("── Fil d'activité ────────────────────────────────────────────");
  const fil = tb.filActivite(factures, devis, AUJ);
  verifier("événements du plus récent au plus ancien", fil.map((e) => e.date).join() === [...fil.map((e) => e.date)].sort().reverse().join());
  const paiement = fil.find((e) => e.genre === "paiement");
  verifier("Lucas a payé, 4 jours avant l'échéance, lien vers la facture", paiement?.long === "Lucas a payé sa facture FAC-11" && paiement.detail.includes("4 jours avant l'échéance") && paiement.lien === "/invoices/i", JSON.stringify(paiement));
  verifier("« Boutique a ouvert son devis », hier", fil.some((e) => e.genre === "ouverture" && e.court === "Boutique a ouvert son devis" && e.detail[1] === "hier"));
  verifier("signature : 5 jours après l'avoir ouvert", fil.some((e) => e.genre === "signature" && e.detail.includes("5 jours après l'avoir ouvert") && e.lien === "/proposals/d1"));
  verifier("retard de Pierre, relance mentionnée", fil.some((e) => e.genre === "retard" && e.detail.includes("relance envoyée le 2 déc.")));

  console.log("── À faire, à venir ──────────────────────────────────────────");
  const af = tb.aFaire(factures, devis, AUJ);
  verifier("1re action : relancer Pierre, vers sa facture", af.actions[0].titre === "Relancer Pierre" && af.actions[0].lien === "/invoices/e");
  verifier("devis signé non facturé : lien de facturation depuis le devis", af.actions.some((a) => a.lien === "/invoices/new?from_proposal=d1"));
  verifier("devis envoyé depuis 23 jours sans ouverture", af.actions.some((a) => a.titre === "Client n'a pas ouvert votre devis"));
  const av = tb.aVenir(factures, devis, AUJ);
  verifier("à venir : facture du 23/12 puis devis qui expire le 8/01", av.map((e) => e.date).join() === "2026-12-23,2027-01-08", av.map((e) => e.date).join());
  verifier("échéance URSSAF de décembre : 31 janvier", tb.echeanceUrssaf(AUJ) === "2027-01-31" && tb.echeanceUrssaf("2027-01-10") === "2027-01-31" && tb.echeanceUrssaf("2027-02-01") === "2027-04-30");

  console.log("── Qui fait le chiffre d'affaires ────────────────────────────");
  const pcl = tb.partClients(lignes, p12);
  verifier("Agence 2000 - 300 = 1700, Lucas 500 + 400 = 900", pcl[0].client === "Agence" && pcl[0].montant === 1700 && pcl[1].montant === 900, JSON.stringify(pcl));

  bilan();
})();
