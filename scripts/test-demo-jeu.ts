/**
 * Garde de la démonstration publique : quel que soit le jour où un prospect
 * clique sur « Voir la démo », ce qu'il voit doit être plausible (07/12/2026).
 *
 * Né d'un constat de Selim : la démo « n'était pas à jour ». Les dates
 * suivaient le jour de connexion, mais les numéros (« FAC-2025-001 » émise en
 * 2026), les libellés (« Maintenance, Juin 2026 » en décembre) et les
 * références étaient restés à juin 2026.
 *
 * Le jeu (lib/demo-jeu.ts) est rejoué pour chaque jour de deux années, à midi
 * et juste avant minuit (heure de Paris), passages d'année et 29 février
 * compris. Refusé :
 *   - plus de 3 factures en retard, ou aucune (la relance n'aurait rien à montrer) ;
 *   - une date d'émission, de création ou d'encaissement dans le futur ;
 *   - un encaissement avant l'émission, une échéance avant l'émission ;
 *   - une facture hors des 12 derniers mois ;
 *   - un numéro hors format de l'application (AAAA-NNN, AC-AAAA-NNN,
 *     D-AAAA-NNN), d'une autre année que son document, une série qui ne suit
 *     pas l'ordre des dates ou qui a un trou ;
 *   - un compteur (document_sequences) qui ne vaut pas le dernier numéro écrit ;
 *   - un libellé qui cite un mois postérieur à la facture, ou vieux de plus de deux mois ;
 *   - un devis envoyé dont la validité est déjà dépassée.
 */
import { jeuDemo, dateParis } from "@/lib/demo-jeu";

const VENDEUR = {
  seller_name: "Marie Durand",
  seller_company: "Studio Créatif MD",
  seller_siren: "82134756100018",
  seller_address: "12 rue de la Paix, 75001 Paris",
};
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const JOUR = 86_400_000;

type F = Record<string, unknown> & { items?: { description: string }[] };

function anomalies(maintenant: Date): string[] {
  const jeu = jeuDemo(maintenant, "00000000-0000-0000-0000-000000000000", VENDEUR);
  const auj = jeu.aujourdhui;
  const out: string[] = [];
  const factures = jeu.factures as unknown as F[];
  const devis = jeu.devis as unknown as F[];
  const ilYa366 = dateParis(new Date(maintenant.getTime() - 366 * JOUR));

  const enRetard = factures.filter((f) => f.status === "sent" && String(f.due_date) < auj);
  if (enRetard.length > 3) out.push(`${enRetard.length} factures en retard (3 au plus)`);
  if (enRetard.length === 0) out.push("aucune facture en retard : la relance n'a rien à montrer");

  for (const f of factures) {
    const n = String(f.invoice_number ?? "brouillon");
    const emis = String(f.issue_date);
    if (emis > auj) out.push(`${n} émise dans le futur (${emis})`);
    if (emis < ilYa366) out.push(`${n} émise il y a plus d'un an (${emis})`);
    if (String(f.created_at) > maintenant.toISOString()) out.push(`${n} créée dans le futur`);
    if (f.due_date && String(f.due_date) < emis) out.push(`${n} échue avant son émission`);
    if (f.status === "paid") {
      const p = String(f.paid_at);
      if (p > auj) out.push(`${n} encaissée dans le futur (${p})`);
      if (p < emis) out.push(`${n} encaissée avant son émission`);
    }
    if (f.status === "draft" && f.invoice_number) out.push(`brouillon numéroté ${n}`);
    if (!f.created_by) out.push(`${n} sans auteur : la vue Équipe compterait 0 € pour la propriétaire`);
    if (f.status !== "draft") {
      const m = n.match(/^(AC-)?(\d{4})-(\d{3})$/);
      if (!m) out.push(`${n} : format de l'application attendu (AAAA-NNN ou AC-AAAA-NNN)`);
      else {
        if (m[2] !== emis.slice(0, 4)) out.push(`${n} émise en ${emis.slice(0, 4)}`);
        if (Boolean(m[1]) !== (f.invoice_type === "acompte")) out.push(`${n} dans la mauvaise série`);
      }
    }
    // Libellés : un mois cité n'est ni postérieur à la facture ni vieux de plus de deux mois.
    for (const it of f.items ?? []) {
      for (const [, mot, a] of it.description.toLowerCase().matchAll(new RegExp(`(${MOIS.join("|")})(?:[^0-9]{0,30}?)(\\d{4})`, "g"))) {
        const cite = Number(a) * 12 + MOIS.indexOf(mot);
        const ref = Number(emis.slice(0, 4)) * 12 + Number(emis.slice(5, 7)) - 1;
        if (cite > ref || ref - cite > 2) out.push(`${n} : « ${it.description} » ne correspond pas à son émission (${emis})`);
      }
    }
  }

  // Séries : dans l'ordre des dates, sans trou, compteur au dernier numéro.
  const series = new Map<string, { num: number; date: string }[]>();
  const ajouter = (cle: string, num: number, date: string) => series.set(cle, [...(series.get(cle) ?? []), { num, date }]);
  for (const f of factures) {
    const m = String(f.invoice_number ?? "").match(/^(AC-)?(\d{4})-(\d{3})$/);
    if (m) ajouter(`${m[1] ? "invoice_acompte" : "invoice"}|${m[2]}`, Number(m[3]), String(f.issue_date));
  }
  for (const d of devis) {
    const n = String(d.proposal_number);
    const m = n.match(/^D-(\d{4})-(\d{3})$/);
    const cree = String(d.created_at);
    if (!m) { out.push(`devis ${n} : format D-AAAA-NNN attendu`); continue; }
    if (m[1] !== dateParis(new Date(cree)).slice(0, 4)) out.push(`devis ${n} créé en ${cree.slice(0, 4)}`);
    if (cree > maintenant.toISOString()) out.push(`devis ${n} créé dans le futur`);
    if (["sent", "viewed"].includes(String(d.status)) && String(d.valid_until) < auj) out.push(`devis ${n} envoyé mais expiré`);
    ajouter(`proposal|${m[1]}`, Number(m[2]), cree);
  }
  for (const [cle, docs] of series) {
    const tries = [...docs].sort((a, b) => a.num - b.num);
    tries.forEach((d, i) => {
      if (d.num !== i + 1) out.push(`${cle} : numéro ${d.num} à la place ${i + 1} (trou ou doublon)`);
      if (i && d.date < tries[i - 1].date) out.push(`${cle} : le numéro ${d.num} précède le ${tries[i - 1].num} dans le temps`);
    });
    const [doc_type, year] = cle.split("|");
    const seq = jeu.sequences.find((q) => q.doc_type === doc_type && q.year === Number(year));
    if (seq?.last_seq !== tries.length) out.push(`compteur ${cle} à ${seq?.last_seq ?? "absent"}, ${tries.length} documents écrits`);
  }
  if (!jeu.numeroFactureMairie) out.push("la facture de la mairie, citée par le cabinet, n'a pas de numéro");
  return out;
}

let echecs = 0;
let jours = 0;
const debut = Date.UTC(2026, 11, 1); // passe deux 1er janvier et le 29/02/2028
for (let j = 0; j < 2 * 366 + 60; j++) {
  for (const heure of [11, 22.99]) { // midi et 23 h 59 à Paris (UTC+1 / +2)
    const t = new Date(debut + j * JOUR + heure * 3_600_000);
    const a = anomalies(t);
    jours++;
    if (a.length) {
      echecs++;
      if (echecs <= 5) console.log(`✗ ${t.toISOString()} :\n  - ${a.slice(0, 6).join("\n  - ")}`);
    }
  }
}
console.log(`\n${echecs === 0 ? `test:demo-jeu, tout passe (${jours} instants rejoués)` : `test:demo-jeu, ${echecs} instant(s) en échec sur ${jours}`}`);
process.exit(echecs ? 1 : 0);
