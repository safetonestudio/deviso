/**
 * Fin du régime simplifié de TVA au 1er janvier 2027 (art. 38 LF 2025,
 * vérifié le 20/11/2026) : les dossiers au RSI passent d'office au
 * trimestriel ; la dernière CA12 (année 2026) est due au plus tard le
 * 4 mai 2027. Ce test fixe ce que montrent le calendrier du cabinet et
 * l'échéance du tableau de bord client.
 *
 * Lancer : npx -y tsx scripts/e2e/tva-2027.ts
 */
import { verifier, bilan } from "./lib.mjs";

(async () => {
  const { echeanceDossier } = await import("@/lib/cabinet-tva-calendrier");
  const { prochaineDeclarationTva } = await import("@/lib/statut-entreprise");
  const d = (s: string) => new Date(`${s}T12:00:00Z`);
  const e = (per: "monthly" | "quarterly" | "simplified", s: string) => echeanceDossier(per, [], d(s));

  console.log("── Régime simplifié, avant et après 2027 ──────────────────────");
  const dec26 = e("simplified", "2026-12-10");
  verifier("décembre 2026 : CA12 de 2025 à déclarer, 2026 en cours", dec26.aDeclarer.cle === "2025" && dec26.enCours.cle === "2026");
  const fev27 = e("simplified", "2027-02-15");
  verifier("février 2027 : 2026 reste à déclarer (dernière CA12)", fev27.aDeclarer.cle === "2026", fev27.aDeclarer.cle);
  verifier("février 2027 : le 1er trimestre 2027 est en cours", fev27.enCours.cle === "2027-T1", fev27.enCours.cle);
  verifier("échéance client : au plus tard le 4 mai 2027", prochaineDeclarationTva("simplified", d("2027-02-15")).depot === "au plus tard le 4 mai 2027");
  const juil27 = e("simplified", "2027-07-15");
  verifier("juillet 2027 : rythme trimestriel (2e trimestre à déclarer)", juil27.aDeclarer.cle === "2027-T2" && juil27.enCours.cle === "2027-T3");
  verifier("juillet 2027 : échéance client trimestrielle", prochaineDeclarationTva("simplified", d("2027-07-15")).depot === prochaineDeclarationTva("quarterly", d("2027-07-15")).depot);


  console.log("── TVA à déclarer : exigible, pas facturée (CGI 269-2) ─────────");
  // Décembre 2026, mensuel : novembre est la période à déclarer.
  const L = (pu: number, taux = 20, nature?: string) => ({ description: "x", quantity: 1, unit_price: pu, total: pu, tva_rate: taux, ...(nature ? { nature } : {}) });
  const F = (o: Record<string, unknown>) => ({ id: String(Math.random()), user_id: "u", invoice_number: "X", due_date: null, invoice_type: null, type_code: null, client_name: "c", client_company: null, client_siren: null, client_country: "FR", superpdp_status: null, superpdp_error: null, paid_at: null, superpdp_invoice_id: null, tva_rate: 20, payment_on_debit: false, ...o });
  const presta = F({ issue_date: "2026-11-28", status: "sent", total_ht: 10000, total_ttc: 12000, items: [L(10000)], operation_category: "services" });
  const prestaOctPayeeNov = F({ issue_date: "2026-10-15", status: "paid", paid_at: "2026-11-20T10:00:00+00:00", total_ht: 1000, total_ttc: 1200, items: [L(1000)], operation_category: "services" });
  const bienNovImpaye = F({ issue_date: "2026-11-05", status: "sent", total_ht: 500, total_ttc: 600, items: [L(500)], operation_category: "goods" });
  const prestaDebits = F({ issue_date: "2026-11-10", status: "sent", total_ht: 300, total_ttc: 360, items: [L(300)], operation_category: "services", payment_on_debit: true });
  const avoirPrestaRembNov = F({ issue_date: "2026-09-01", status: "paid", paid_at: "2026-11-03", invoice_type: "avoir", type_code: "381", total_ht: 100, total_ttc: 120, items: [L(100)], operation_category: "services" });
  const mixteNovPayeeDec = F({ issue_date: "2026-11-12", status: "paid", paid_at: "2026-12-02", total_ht: 300, total_ttc: 360, items: [L(100, 20, "goods"), L(200, 20, "services")], operation_category: "mixed" });
  const nov = (fs: unknown[]) => echeanceDossier("monthly", fs as never, d("2026-12-10")).aDeclarer;
  verifier("prestation de novembre impayée : 0 € exigible en novembre", nov([presta]).tva === 0, String(nov([presta]).tva));
  verifier("prestation d'octobre payée en novembre : 200 € en novembre", nov([prestaOctPayeeNov]).tva === 200 && nov([prestaOctPayeeNov]).base_ht === 1000, JSON.stringify(nov([prestaOctPayeeNov])));
  verifier("vente de biens de novembre impayée : 100 € en novembre", nov([bienNovImpaye]).tva === 100);
  verifier("prestation avec option débits : exigible à la facture", nov([prestaDebits]).tva === 60);
  verifier("avoir de prestation remboursé en novembre : -20 € en novembre", nov([avoirPrestaRembNov]).tva === -20);
  verifier("facture mixte : biens en novembre (20 €), prestations au paiement en décembre", nov([mixteNovPayeeDec]).tva === 20 && nov([mixteNovPayeeDec]).base_ht === 100);
  const dec = echeanceDossier("monthly", [mixteNovPayeeDec] as never, d("2026-12-10")).enCours;
  verifier("… et 40 € de prestations dans décembre en cours", dec.tva === 40 && dec.base_ht === 200, JSON.stringify(dec));
  const sansDate = F({ issue_date: "2026-08-29", status: "paid", paid_at: null, updated_at: "2026-11-26T10:00:00+00:00", total_ht: 500, total_ttc: 600, items: [L(500)], operation_category: "services" });
  verifier("payée sans date de paiement : comptée au mois de sa dernière modification, comme le FEC", nov([sansDate]).tva === 100, String(nov([sansDate]).tva));
  const tout = nov([presta, prestaOctPayeeNov, bienNovImpaye, prestaDebits, avoirPrestaRembNov, mixteNovPayeeDec]);
  verifier("ensemble : 200 + 100 + 60 - 20 + 20 = 360 € en novembre", tout.tva === 360, String(tout.tva));

  console.log("── Les autres périodicités ne bougent pas ─────────────────────");
  verifier("trimestriel inchangé", e("quarterly", "2027-02-15").aDeclarer.cle === "2026-T4");
  verifier("mensuel inchangé", e("monthly", "2027-02-15").aDeclarer.cle === "2027-01");

  bilan();
})();
