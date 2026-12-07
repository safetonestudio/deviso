/**
 * Garde des comptes de démonstration « à rendez-vous » (07/12/2026) : Atelier
 * Lumière et le cabinet de démonstration, remis à neuf par le bouton de /admin
 * (lib/demo-comptes.ts). Quel que soit le jour du clic, le résultat doit être
 * celui qu'on veut montrer.
 *
 * Né d'un constat : deux semaines après le semis, Atelier Lumière comptait 37
 * factures en retard et la boulangerie, censée être le dossier impeccable,
 * passait « À surveiller ».
 *
 * Les jeux sont rejoués pour chaque jour de deux années, à midi et juste avant
 * minuit (heure de Paris), passages d'année compris. Refusé :
 *   Atelier Lumière
 *   - plus de 3 factures en retard ;
 *   - une date d'émission, de création ou d'encaissement dans le futur, un
 *     encaissement avant l'émission, une facture de plus de 13 mois ;
 *   - un brouillon numéroté, un numéro hors format (AAAA-NNN, D-AAAA-NNN),
 *     d'une autre année que son document, une série hors ordre ou trouée ;
 *   - un compteur qui ne vaut pas le dernier numéro écrit ;
 *   - un devis envoyé ou consulté déjà expiré.
 *   Cabinet
 *   - mêmes règles de numéros, de dates et de compteurs pour chaque dossier ;
 *   - Boulangerie Durand (vert) : une facture échue, un trou, ou plus de 45 jours sans facture ;
 *   - Studio Lumen (orange) : aucun impayé, ou une facture émise depuis moins de 45 jours ;
 *   - Ferrand Rénovation (rouge) : pas exactement un trou intérieur, ou aucune
 *     facture à une entreprise sans SIREN ;
 *   - un avoir qui ne pointe pas sur une facture du même dossier.
 */
import { jeuAtelier, jeuDossier, dateParis, type CleDossier } from "@/lib/demo-comptes";
import { trousNumerotation, JOURS_INACTIVITE, type FactureCabinet } from "@/lib/cabinet-dossiers";

const JOUR = 86_400_000;
const PROFIL = { full_name: "Lucie Martin", company_name: "Atelier Lumière", siret: "12345678900011", tva_number: null, address_street: "1 rue", address_postcode: "33000", address_city: "Bordeaux" };
type F = Record<string, unknown>;

/** Numéros d'une série : format, année du document, ordre des dates, sans trou (sauf `trouAdmis`). */
function serie(docs: F[], champNum: string, champDate: string, prefixe: string, out: string[], quoi: string) {
  const parAn = new Map<string, F[]>();
  for (const d of docs) {
    const n = String(d[champNum]);
    const re = new RegExp(`^${prefixe}(\\d{4})-(\\d{3})$`);
    const m = n.match(re);
    if (!m) { out.push(`${quoi} ${n} : format`); continue; }
    const anDoc = champDate === "created_at" ? dateParis(new Date(String(d[champDate]))).slice(0, 4) : String(d[champDate]).slice(0, 4);
    if (m[1] !== anDoc) out.push(`${quoi} ${n} : année ${m[1]} pour un document de ${anDoc}`);
    parAn.set(m[1], [...(parAn.get(m[1]) ?? []), d]);
  }
  for (const [an, liste] of parAn) {
    const tri = [...liste].sort((a, b) => String(a[champDate]).localeCompare(String(b[champDate])));
    const nums = tri.map((d) => Number(String(d[champNum]).slice(-3)));
    for (let i = 1; i < nums.length; i++) if (nums[i] <= nums[i - 1]) out.push(`${quoi} ${an} : série hors ordre des dates`);
  }
}

function compteursJustes(docs: F[], champNum: string, seq: { doc_type: string; year: number; last_seq: number }[], doc_type: string, out: string[], quoi: string) {
  const max = new Map<number, number>();
  for (const d of docs) {
    const m = String(d[champNum] ?? "").match(/(\d{4})-(\d+)$/);
    if (m) max.set(Number(m[1]), Math.max(max.get(Number(m[1])) ?? 0, Number(m[2])));
  }
  for (const [an, n] of max) {
    const s = seq.find((x) => x.doc_type === doc_type && x.year === an);
    if (s?.last_seq !== n) out.push(`${quoi} : compteur ${doc_type} ${an} = ${s?.last_seq ?? "absent"}, attendu ${n}`);
  }
}

function datesPlausibles(factures: F[], maintenant: Date, auj: string, out: string[], quoi: string, ageMax: number) {
  const limite = dateParis(new Date(maintenant.getTime() - ageMax * JOUR));
  for (const f of factures) {
    const n = String(f.invoice_number ?? "brouillon");
    const emis = String(f.issue_date);
    if (emis > auj) out.push(`${quoi} ${n} émise dans le futur`);
    if (emis < limite) out.push(`${quoi} ${n} émise il y a plus de ${ageMax} jours`);
    if (String(f.created_at) > maintenant.toISOString()) out.push(`${quoi} ${n} créée dans le futur`);
    if (f.status === "paid") {
      const p = String(f.paid_at).slice(0, 10);
      if (p > auj) out.push(`${quoi} ${n} encaissée dans le futur`);
      if (p < emis) out.push(`${quoi} ${n} encaissée avant émission`);
    }
  }
}

const echues = (fs: F[], auj: string) => fs.filter((f) => f.status === "sent" && f.invoice_type !== "avoir" && String(f.due_date) < auj);
const joursDepuis = (iso: string, auj: string) => Math.round((Date.parse(auj) - Date.parse(iso)) / JOUR);

function anomalies(maintenant: Date): string[] {
  const out: string[] = [];

  // -- Atelier Lumière --------------------------------------------------------
  const a = jeuAtelier(maintenant, "atelier", PROFIL);
  const fa = a.factures as unknown as F[];
  const auj = a.aujourdhui;
  if (echues(fa, auj).length > 3) out.push(`Atelier : ${echues(fa, auj).length} factures en retard (3 au plus)`);
  if (fa.length < 30) out.push(`Atelier : ${fa.length} factures seulement`);
  datesPlausibles(fa, maintenant, auj, out, "Atelier", 400);
  for (const f of fa) if (f.status === "draft" && f.invoice_number) out.push(`Atelier : brouillon numéroté ${f.invoice_number}`);
  const emisesA = fa.filter((f) => f.status !== "draft");
  serie(emisesA, "invoice_number", "issue_date", "", out, "Atelier facture");
  if (trousNumerotation(emisesA as unknown as FactureCabinet[]).length) out.push("Atelier : trou de numérotation");
  compteursJustes(emisesA, "invoice_number", a.sequences, "invoice", out, "Atelier");
  const da = a.devis as unknown as F[];
  serie(da, "proposal_number", "created_at", "D-", out, "Atelier devis");
  compteursJustes(da, "proposal_number", a.sequences, "proposal", out, "Atelier");
  for (const d of da) {
    if ((d.status === "sent" || d.status === "viewed") && String(d.valid_until) < auj) out.push(`Atelier devis ${d.proposal_number} envoyé et déjà expiré`);
    if (String(d.created_at) > maintenant.toISOString()) out.push(`Atelier devis ${d.proposal_number} créé dans le futur`);
  }

  // -- Cabinet ----------------------------------------------------------------
  for (const cle of ["boulangerie", "studio", "renovation"] as CleDossier[]) {
    const j = jeuDossier(cle, maintenant, cle);
    const fs = j.factures as unknown as F[];
    const q = `Cabinet ${cle}`;
    datesPlausibles(fs, maintenant, auj, out, q, 400);
    serie(fs, "invoice_number", "issue_date", "", out, q);
    compteursJustes(fs, "invoice_number", j.sequences, "invoice", out, q);
    for (const f of fs) if (f.linked_invoice_id && !fs.some((x) => x.id === f.linked_invoice_id)) out.push(`${q} : avoir ${f.invoice_number} sans facture d'origine`);
    const trous = trousNumerotation(fs as unknown as FactureCabinet[]);
    const nbTrous = trous.reduce((s, t) => s + t.manquants.length, 0);
    const derniere = fs.map((f) => String(f.issue_date)).sort().at(-1)!;
    const inactif = joursDepuis(derniere, auj);
    if (cle === "boulangerie") {
      if (echues(fs, auj).length) out.push(`${q} (vert) : ${echues(fs, auj).length} facture(s) échue(s)`);
      if (nbTrous) out.push(`${q} (vert) : trou de numérotation`);
      if (inactif > JOURS_INACTIVITE) out.push(`${q} (vert) : ${inactif} jours sans facture`);
    }
    if (cle === "studio") {
      if (!echues(fs, auj).length) out.push(`${q} (orange) : aucun impayé`);
      if (inactif <= JOURS_INACTIVITE) out.push(`${q} (orange) : actif il y a ${inactif} jours`);
    }
    if (cle === "renovation") {
      if (nbTrous !== 1) out.push(`${q} (rouge) : ${nbTrous} numéro(s) manquant(s), 1 attendu`);
      if (!fs.some((f) => f.client_company && !f.client_siren)) out.push(`${q} (rouge) : aucune facture sans SIREN`);
    }
  }
  return out;
}

const depart = Date.UTC(2026, 11, 1);
const instants: Date[] = [];
for (let k = 0; k < 731; k++) {
  instants.push(new Date(depart + k * JOUR + 11 * 3_600_000)); // midi à Paris (hiver)
  instants.push(new Date(depart + k * JOUR + 22 * 3_600_000 + 59 * 60_000)); // 23 h 59 à Paris (hiver)
}
const echecs = new Map<string, string[]>();
for (const t of instants) {
  const a = anomalies(t);
  if (a.length) echecs.set(t.toISOString(), a);
}
if (echecs.size) {
  const [premier, liste] = [...echecs.entries()][0];
  console.error(`✗ ${echecs.size}/${instants.length} instants refusés. Premier : ${premier}`);
  for (const l of liste.slice(0, 15)) console.error(`   - ${l}`);
  process.exitCode = 1;
} else {
  console.log(`✓ Comptes de démonstration (Atelier Lumière, cabinet) plausibles à ${instants.length} instants sur deux ans`);
}
