/**
 * Tests de propriétés des EXPORTS COMPTABLES : des milliers de dossiers tirés
 * au hasard, passés au vrai FEC et au vrai Quadra, et sur chacun des règles
 * qui doivent tenir au centime près.
 *
 * Pourquoi (01/12/2026). Le FEC et Quadra sont ce que le cabinet reçoit. Ils
 * étaient testés sur une poignée de cas écrits à la main (scripts/e2e/fec.ts,
 * quadra.ts). Un écart d'un centime qui n'apparaît qu'avec un avoir, un
 * paiement, une ligne de biens au milieu de prestations et deux taux réunis,
 * personne ne l'aurait écrit. Ici on tire les cas, et on vérifie des RÈGLES.
 * Tirage déterministe (graine fixe) : un échec se rejoue à l'identique.
 *
 * Les factures sont construites comme le serveur les construit : lignes au
 * produit exact (totalLigne), totaux par la ventilation (ventilationTva),
 * nature déduite des lignes (resoudreCategorie).
 *
 * VENTES (FEC et Quadra)
 *   V1  l'export ne refuse jamais un dossier valide (aucune exception)
 *   V2  chaque écriture est équilibrée, dans le FEC et dans le fichier Quadra
 *   V3  produits (706 + 707) = Σ HT des factures − Σ HT des avoirs
 *   V4  TVA collectée (44571 + 44574) = Σ TVA des factures − Σ TVA des avoirs
 *   V5  chaque vente débite (avoir : crédite) le client de son TTC exact
 *   V6  document payé : son compte client est soldé, sa TVA en attente aussi
 *   V7  banque = Σ TTC encaissés − Σ TTC remboursés
 *   V8  TVA en attente restante (44574) = TVA sur encaissements des impayés
 *   V9  Quadra = FEC : mêmes soldes par compte, au centime
 *   V10 numérotation continue par journal, dates dans l'ordre
 *   V11 export sans la banque : ni 512 ni lettre, client dû de son TTC,
 *       mêmes produits et même TVA (exigible, en attente) qu'avec la banque,
 *       FEC et Quadra équilibrés, numérotation continue
 * ACHATS
 *   A1  aucune exception, chaque écriture équilibrée (FEC et Quadra)
 *   A2  achat ordinaire : fournisseur = TTC, charge = HT, TVA déductible = TVA
 *   A3  autoliquidation : TVA due = TVA déductible, fournisseur = HT
 *   A4  acompte puis solde : avance (4091) soldée, TVA déduite une seule fois
 *   A5  conversion d'une facture en devise : Σ TVA par taux = TVA totale,
 *       TTC en euros à 1 centime au plus de arrondi(TTC devise / cours)
 *
 * Contre-épreuve : --contre fabrique des fautes (un centime glissé d'un compte
 * à l'autre dans des écritures qui restent équilibrées, deux numéros
 * d'écriture permutés, une ligne déséquilibrée, un montant Quadra et une
 * ventilation convertie faussés) sur des COPIES des fichiers. Il EXIGE que
 * chacune des familles V2 à V11 et A1 à A5 échoue, et sort en code 1 en
 * nommant celles qui n'ont pas été détectées : un test qui ne voit pas une
 * faute fabriquée est aveugle sur cette famille.
 *
 * Usage : npx tsx scripts/test-proprietes-comptables.ts [nombre] [--contre]   (défaut 3000)
 */
import { ecrituresComptables, genererFec, ventilationParNature, type FactureExport, type AchatExport } from "@/lib/exports-comptables";
import { genererQuadra } from "@/lib/export-quadra";
import { convertirRecue, type Recue } from "@/lib/achats-export";
import { ventilationTva } from "@/lib/tva";
import { totalLigne } from "@/lib/lignes-document";
import { resoudreCategorie } from "@/lib/nature-operation";
import { tvaSurBase } from "@/lib/montants";
import { PLAN_PAR_DEFAUT as P } from "@/lib/plan-comptes-fec";

const N = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a))) || 3000;
const CONTRE = process.argv.includes("--contre") || process.env.CONTRE === "1";

let graine = 20261202;
const alea = () => {
  graine |= 0; graine = (graine + 0x6d2b79f5) | 0;
  let t = Math.imul(graine ^ (graine >>> 15), 1 | graine);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const choix = <T,>(xs: T[]): T => xs[Math.floor(alea() * xs.length)];
const entier = (a: number, b: number) => a + Math.floor(alea() * (b - a + 1));
const c = (n: number) => Math.round(n * 100); // en centimes, pour comparer exactement

// ── Bilan ───────────────────────────────────────────────────────────────────
const echecs = new Map<string, { n: number; exemple: string }>();
let controles = 0;
function regle(nom: string, ok: boolean, detail: () => string) {
  controles++;
  if (ok) return;
  const e = echecs.get(nom) ?? { n: 0, exemple: detail() };
  e.n++;
  echecs.set(nom, e);
}

// ── Tirage d'un dossier de ventes ───────────────────────────────────────────
const TAUX = [20, 10, 5.5, 2.1, 0];
const QTE = [1, 2, 3, 0.5, 1.5, 0.25, 7, 0.75, 2.5, 12, 1.333];
function lignes(tauxFacture: number) {
  const n = entier(1, 5);
  const multi = alea() < 0.4;
  return Array.from({ length: n }, () => {
    const q = choix(QTE);
    const pu = Math.round(alea() * 250000) / 100;
    const l = {
      description: "x", quantity: q, unit: "u", unit_price: pu, total: 0,
      nature: alea() < 0.25 ? ("goods" as const) : ("services" as const),
      ...(multi ? { tva_rate: choix(TAUX) } : {}),
    };
    return { ...l, total: totalLigne(l) };
  }).map((l) => (tauxFacture === 0 ? { ...l, tva_rate: 0 } : l));
}
type Doc = FactureExport & { _id: number; _tva: number };
function dossier(): Doc[] {
  const docs: Doc[] = [];
  const nb = entier(1, 12);
  for (let i = 0; i < nb; i++) {
    const franchise = alea() < 0.1;
    const taux = franchise ? 0 : choix([20, 20, 10, 5.5]);
    const items = lignes(taux);
    const cat = resoudreCategorie(items);
    if (!cat.ok) throw new Error("tirage : nature non résolue");
    const v = ventilationTva(items, taux);
    const jour = `2026-${String(entier(1, 12)).padStart(2, "0")}-${String(entier(1, 28)).padStart(2, "0")}`;
    const payee = alea() < 0.55;
    const base: Doc = {
      _id: docs.length, _tva: (c(v.total_ttc) - c(v.total_ht)) / 100,
      invoice_number: `2026-${String(docs.length + 1).padStart(3, "0")}`,
      issue_date: jour, client_name: choix(["Atelier Été", "Société Ça & Là", "Durand"]),
      client_company: alea() < 0.5 ? "Client SAS" : null, client_siren: alea() < 0.6 ? choix(["552100554", "732829320"]) : null,
      status: payee ? "paid" : "sent", total_ht: v.total_ht, total_ttc: v.total_ttc, tva_rate: taux, items,
      invoice_type: choix(["standard", "standard", "acompte", "solde"]), type_code: "380",
      operation_category: cat.categorie, payment_on_debit: alea() < 0.2,
      paid_at: payee ? `2026-12-${String(entier(1, 28)).padStart(2, "0")}T10:00:00Z` : null,
    };
    docs.push(base);
    // Un avoir sur une facture sur cinq : même contenu, sens inverse.
    if (alea() < 0.2) {
      const payeAv = alea() < 0.5;
      docs.push({
        ...base, _id: docs.length, invoice_number: `2026-${String(docs.length + 1).padStart(3, "0")}`,
        invoice_type: "avoir", type_code: "381", status: payeAv ? "paid" : "sent",
        paid_at: payeAv ? "2026-12-29T10:00:00Z" : null,
      });
    }
  }
  return docs;
}

// ── Lecture des fichiers produits ───────────────────────────────────────────
type L = { journal: string; num: string; date: string; compte: string; aux: string; ref: string; debit: number; credit: number; lettre: string };
function lireFec(fec: string): L[] {
  return fec.trim().split("\r\n").slice(1).map((r) => {
    const x = r.split("\t");
    const n = (s: string) => c(Number(s.replace(",", ".")) || 0);
    return { journal: x[0], num: x[2], date: x[3], compte: x[4], aux: x[6], ref: x[8], debit: n(x[11]), credit: n(x[12]), lettre: x[13] };
  });
}
type Q = { compte: string; journal: string; date: string; sens: string; montant: number; ref: string };
function lireQuadra(q: string): Q[] {
  return q.split("\r\n").filter((r) => r.startsWith("M")).map((r) => ({
    compte: r.slice(1, 9).trim(), journal: r.slice(9, 11).trim(), date: r.slice(14, 20),
    sens: r[41], montant: Number(r.slice(43, 55)), ref: r.slice(231, 251).trim(),
  }));
}
/** Contre-épreuve : +1 centime au crédit d'une ligne `de`, −1 au crédit d'une ligne `vers` de la même écriture. */
function glisserUnCentime(fec: string, de: string[], vers: string[]): string {
  const rangs = fec.split("\r\n").map((r) => r.split("\t"));
  const montant = (s: string) => Number(s.replace(",", "."));
  const ecrire = (n: number) => n.toFixed(2).replace(".", ",");
  for (let i = 1; i < rangs.length; i++) {
    if (!de.includes(rangs[i][4]) || montant(rangs[i][12]) <= 0) continue;
    const j = rangs.findIndex((r, k) => k > 0 && r[2] === rangs[i][2] && vers.includes(r[4]) && (montant(r[12]) > 0.01 || montant(r[11]) > 0.01));
    if (j < 0) continue;
    rangs[i][12] = ecrire(montant(rangs[i][12]) + 0.01);
    if (montant(rangs[j][12]) > 0.01) rangs[j][12] = ecrire(montant(rangs[j][12]) - 0.01);
    else rangs[j][11] = ecrire(montant(rangs[j][11]) + 0.01);
    return rangs.map((r) => r.join("\t")).join("\r\n");
  }
  return fec;
}
const montantFec = (s: string) => Number(s.replace(",", "."));
const ecrireFec = (n: number) => n.toFixed(2).replace(".", ",");
/** Ajoute `delta` au crédit net d'une ligne FEC (le débit se réduit si la ligne est au débit). */
function ajusterCredit(r: string[], delta: number) {
  const net = Math.round((montantFec(r[12]) - montantFec(r[11])) * 100) / 100 + delta;
  r[11] = ecrireFec(net < 0 ? -net : 0);
  r[12] = ecrireFec(net > 0 ? net : 0);
}
/**
 * Contre-épreuve, sur une copie : un centime quitte une ligne `de` pour une
 * ligne `vers` de la même écriture, qui reste équilibrée. `filtre` choisit la
 * ligne `de`. Sans écriture éligible, le fichier est rendu inchangé.
 */
function deplacerUnCentime(fec: string, de: string[], vers: string[], filtre: (r: string[]) => boolean = () => true): string {
  const rangs = fec.split("\r\n").map((r) => r.split("\t"));
  for (let i = 1; i < rangs.length; i++) {
    if (!de.includes(rangs[i][4]) || !filtre(rangs[i])) continue;
    const j = rangs.findIndex((r, k) => k > 0 && k !== i && r[2] === rangs[i][2] && vers.includes(r[4]));
    if (j < 0) continue;
    ajusterCredit(rangs[i], -0.01);
    ajusterCredit(rangs[j], 0.01);
    return rangs.map((r) => r.join("\t")).join("\r\n");
  }
  return fec;
}
/** Contre-épreuve : échange les numéros des deux premières écritures d'un même journal. */
function permuterDeuxNumeros(fec: string): string {
  const rangs = fec.split("\r\n").map((r) => r.split("\t"));
  const vus: Record<string, string[]> = {};
  for (let i = 1; i < rangs.length; i++) {
    const l = (vus[rangs[i][0]] ??= []);
    if (!l.includes(rangs[i][2])) l.push(rangs[i][2]);
  }
  const j = Object.values(vus).find((nums) => nums.length >= 2);
  if (!j) return fec;
  const [a, b] = j;
  for (const r of rangs.slice(1)) { if (r[2] === a) r[2] = b; else if (r[2] === b) r[2] = a; }
  return rangs.map((r) => r.join("\t")).join("\r\n");
}
/** Contre-épreuve : un centime de plus au débit de la première ligne débitrice. */
function desequilibrerUneLigne(fec: string): string {
  const rangs = fec.split("\r\n").map((r) => r.split("\t"));
  const i = rangs.findIndex((r, k) => k > 0 && montantFec(r[11]) > 0);
  if (i < 0) return fec;
  rangs[i][11] = ecrireFec(montantFec(rangs[i][11]) + 0.01);
  return rangs.map((r) => r.join("\t")).join("\r\n");
}
const solde = (ls: L[], f: (l: L) => boolean) => ls.filter(f).reduce((s, l) => s + l.debit - l.credit, 0);

// ── VENTES ──────────────────────────────────────────────────────────────────
for (let k = 0; k < N; k++) {
  const docs = dossier();
  let fec: string, quadra: string;
  try {
    fec = genererFec(docs);
    quadra = genererQuadra(docs);
    if (CONTRE) {
      // Contre-épreuve : un centime glissé d'un compte à l'autre DANS une
      // écriture qui reste équilibrée (la garde de l'export ne le voit pas),
      // et un montant Quadra faux d'un centime. V3 à V9 doivent le voir.
      fec = glisserUnCentime(fec, [P.ventesServices, P.ventesBiens], [P.tvaCollectee, P.tvaNonExigible, P.clients]);
      quadra = quadra.replace(/^(M.{40}[DC]\+)(\d{12})/m, (_, a, n) => a + String(Number(n) + 1).padStart(12, "0"));
      // Fautes ciblées (sur des copies, écritures restant équilibrées) :
      // V4 un centime de 706/707 vers 44571 ; V7 un centime de 512 vers 411
      // dans une écriture de banque ; V8 un centime de 44574 vers 44571 dans
      // la vente d'un impayé ; V10 deux numéros d'écriture permutés.
      const impayes = new Set(docs.filter((d) => d.status !== "paid").map((d) => d.invoice_number));
      fec = deplacerUnCentime(fec, [P.ventesServices, P.ventesBiens], [P.tvaCollectee]);
      fec = deplacerUnCentime(fec, [P.banque], [P.clients]);
      fec = deplacerUnCentime(fec, [P.tvaNonExigible], [P.tvaCollectee], (r) => r[0] === P.journalVentes && impayes.has(r[8]));
      fec = permuterDeuxNumeros(fec);
    }
  } catch (e) {
    regle("V1 export sans exception", false, () => `${(e as Error).message} · ${JSON.stringify(docs).slice(0, 400)}`);
    continue;
  }
  regle("V1 export sans exception", true, () => "");
  const ls = lireFec(fec);
  const ecr = new Map<string, L[]>();
  for (const l of ls) ecr.set(l.num, [...(ecr.get(l.num) ?? []), l]);
  for (const [num, e] of ecr) regle("V2 écriture FEC équilibrée", solde(e, () => true) === 0, () => `${num} écart ${solde(e, () => true)} c`);

  const sens = (d: Doc) => (d.invoice_type === "avoir" ? -1 : 1);
  const htAttendu = docs.reduce((s, d) => s + sens(d) * c(d.total_ht ?? 0), 0);
  const produits = -solde(ls, (l) => l.compte === P.ventesServices || l.compte === P.ventesBiens);
  regle("V3 produits = Σ HT", produits === htAttendu, () => `706+707 ${produits} c / attendu ${htAttendu} c`);

  const tvaAttendue = docs.reduce((s, d) => s + sens(d) * (c(d.total_ttc ?? 0) - c(d.total_ht ?? 0)), 0);
  const tvaFec = -solde(ls, (l) => l.compte === P.tvaCollectee || l.compte === P.tvaNonExigible);
  regle("V4 TVA collectée = Σ TVA", tvaFec === tvaAttendue, () => `44571+44574 ${tvaFec} c / attendu ${tvaAttendue} c`);

  for (const d of docs) {
    const vente = ls.filter((l) => l.journal === P.journalVentes && l.ref === d.invoice_number && l.compte === P.clients);
    const montant = vente.reduce((s, l) => s + l.debit - l.credit, 0);
    regle("V5 client débité du TTC exact", montant === sens(d) * c(d.total_ttc ?? 0), () => `${d.invoice_number} : ${montant} c / ${sens(d) * c(d.total_ttc ?? 0)} c`);
    if (d.status === "paid") {
      const tous = ls.filter((l) => l.ref === d.invoice_number);
      regle("V6 payé : client soldé", solde(tous, (l) => l.compte === P.clients) === 0, () => `${d.invoice_number}`);
      regle("V6 payé : TVA en attente soldée", solde(tous, (l) => l.compte === P.tvaNonExigible) === 0, () => `${d.invoice_number} reste ${solde(tous, (l) => l.compte === P.tvaNonExigible)} c`);
      const lettres = new Set(tous.filter((l) => l.compte === P.clients).map((l) => l.lettre));
      regle("V6 payé : facture et règlement lettrés ensemble", lettres.size === 1 && !lettres.has(""), () => `${d.invoice_number} ${[...lettres]}`);
    }
  }
  const banque = solde(ls, (l) => l.compte === P.banque);
  const banqueAttendue = docs.filter((d) => d.status === "paid").reduce((s, d) => s + sens(d) * c(d.total_ttc ?? 0), 0);
  regle("V7 banque = Σ TTC encaissés", banque === banqueAttendue, () => `${banque} / ${banqueAttendue}`);

  // V8 : ce qui reste en 44574 ne vient que des impayés, et y est en entier.
  const attenteRestante = -solde(ls, (l) => l.compte === P.tvaNonExigible);
  // Attendu calculé sur les DOCUMENTS (ventilation par nature), pas relu dans
  // le FEC : relu du FEC, il suivait toute erreur de l'écriture de vente.
  const attenteImpayes = docs.filter((d) => d.status !== "paid")
    .reduce((s, d) => s + sens(d) * ventilationParNature(d).tvas.reduce((t, x) => t + c(x.attente), 0), 0);
  regle("V8 TVA en attente = celle des impayés", attenteRestante === attenteImpayes, () => `${attenteRestante} / ${attenteImpayes}`);

  // V9 : Quadra dit la même chose que le FEC, compte par compte.
  const q = lireQuadra(quadra);
  const parPiece = new Map<string, number>();
  for (const m of q) {
    const cle = `${m.journal}|${m.date}|${m.ref}`;
    parPiece.set(cle, (parPiece.get(cle) ?? 0) + (m.sens === "D" ? m.montant : -m.montant));
  }
  for (const [cle, ecart] of parPiece) regle("V2 pièce Quadra équilibrée", ecart === 0, () => `${cle} écart ${ecart} c`);
  const collectifs = (compte: string) => (compte.startsWith("C") ? P.clients.slice(0, 6) : compte.slice(0, 6));
  const soldesQ = new Map<string, number>();
  for (const m of q) soldesQ.set(collectifs(m.compte), (soldesQ.get(collectifs(m.compte)) ?? 0) + (m.sens === "D" ? m.montant : -m.montant));
  const soldesF = new Map<string, number>();
  for (const l of ls) soldesF.set(l.compte.slice(0, 6), (soldesF.get(l.compte.slice(0, 6)) ?? 0) + l.debit - l.credit);
  for (const cle of new Set([...soldesQ.keys(), ...soldesF.keys()])) {
    regle("V9 Quadra = FEC par compte", (soldesQ.get(cle) ?? 0) === (soldesF.get(cle) ?? 0), () => `${cle} : Quadra ${soldesQ.get(cle)} c, FEC ${soldesF.get(cle)} c`);
  }

  // V11 : sans les écritures de banque, tout le reste est identique.
  try {
    const plan = { ...P, sansBanque: true };
    let fecSb = genererFec(docs, plan);
    if (CONTRE) fecSb = deplacerUnCentime(fecSb, [P.tvaCollectee], [P.tvaNonExigible], (r) => r[0] === P.journalOd);
    const sb = lireFec(fecSb);
    const qSb = lireQuadra(genererQuadra(docs, { plan }));
    regle("V11 sans banque : ni 512 ni lettre", !sb.some((l) => l.compte === P.banque || l.journal === P.journalBanque || l.lettre), () => "écriture de banque ou lettre");
    regle("V11 sans banque : client = Σ TTC", solde(sb, (l) => l.compte === P.clients) === docs.reduce((s, d) => s + sens(d) * c(d.total_ttc ?? 0), 0), () => "solde 411");
    for (const x of [P.ventesServices, P.ventesBiens, P.tvaCollectee, P.tvaNonExigible]) {
      regle("V11 sans banque : mêmes produits et TVA", solde(sb, (l) => l.compte === x) === solde(lireFec(genererFec(docs)), (l) => l.compte === x), () => `${x}`);
    }
    for (const num of new Set(sb.map((l) => l.num))) regle("V11 sans banque : écriture équilibrée", solde(sb, (l) => l.num === num) === 0, () => num);
    regle("V11 sans banque : Quadra équilibré, sans 512", qSb.reduce((s, m) => s + (m.sens === "D" ? m.montant : -m.montant), 0) === 0 && !qSb.some((m) => m.compte.startsWith(P.banque)), () => "Quadra");
    const ods = [...new Set(sb.filter((l) => l.journal === P.journalOd).map((l) => l.num))];
    regle("V11 sans banque : numérotation continue", ods.every((x, i) => x === `${P.journalOd}${String(i + 1).padStart(6, "0")}`), () => ods.join(" "));
  } catch (e) {
    regle("V11 sans banque : export sans exception", false, () => (e as Error).message);
  }

  // V10 : numéros continus par journal, dans l'ordre des dates. Lu dans le FEC
  // produit, puis dans l'ordre calculé par l'export.
  const fecParJournal = new Map<string, { num: string; date: string }[]>();
  for (const l of ls) {
    const es = fecParJournal.get(l.journal) ?? [];
    if (!es.some((e) => e.num === l.num)) es.push({ num: l.num, date: l.date });
    fecParJournal.set(l.journal, es);
  }
  for (const [j, es] of fecParJournal) {
    regle("V10 numérotation continue", es.every((e, i) => e.num === `${j}${String(i + 1).padStart(6, "0")}`), () => `FEC ${j} : ${es.map((e) => e.num).join(" ")}`);
    regle("V10 dates dans l'ordre", es.every((e, i) => i === 0 || es[i - 1].date <= e.date), () => `FEC ${j}`);
  }
  const ordre = ecrituresComptables(docs);
  const parJournal = new Map<string, typeof ordre>();
  for (const e of ordre) parJournal.set(e.journal, [...(parJournal.get(e.journal) ?? []), e]);
  for (const [j, es] of parJournal) {
    regle("V10 numérotation continue", es.every((e, i) => e.num === `${j}${String(i + 1).padStart(6, "0")}`), () => j);
    regle("V10 dates dans l'ordre", es.every((e, i) => i === 0 || es[i - 1].date <= e.date), () => j);
  }
}

// ── ACHATS ──────────────────────────────────────────────────────────────────
function tvas(ht: number, multi: boolean) {
  if (!multi) { const t = choix([20, 10, 5.5]); return [{ taux: t, montant: tvaSurBase(ht, t) }]; }
  const part = Math.round(ht * alea() * 100) / 100;
  return [{ taux: 20, montant: tvaSurBase(part, 20) }, { taux: 5.5, montant: tvaSurBase(Math.round((ht - part) * 100) / 100, 5.5) }];
}
for (let k = 0; k < N; k++) {
  const achats: AchatExport[] = [];
  const attendus: { ref: string; four: number; charge: number; deductible: number; due: number }[] = [];
  const nb = entier(1, 8);
  for (let i = 0; i < nb; i++) {
    const ht = Math.round(alea() * 500000) / 100 + 1;
    const ref = `A-${i}`;
    const type = choix(["ordinaire", "ordinaire", "autoliq", "franchise", "acompte"]);
    if (type === "ordinaire") {
      const t = tvas(ht, alea() < 0.4);
      const tva = t.reduce((s, x) => s + c(x.montant), 0);
      achats.push({ ref, date: "2026-03-10", fournisseur: "Fournisseur", siren: "552100554", ht, tvas: t, categorie: choix(["biens", "services"]) });
      attendus.push({ ref, four: c(ht) + tva, charge: c(ht), deductible: tva, due: 0 });
    } else if (type === "autoliq") {
      const t = tvas(ht, false);
      const tva = c(t[0].montant);
      achats.push({ ref, date: "2026-04-10", fournisseur: "GmbH", tvaIntra: "DE123456789", ht, tvas: t, autoliquidation: true, origineAutoliq: choix(["ue", "hors_ue"]) as AchatExport["origineAutoliq"] });
      attendus.push({ ref, four: c(ht), charge: c(ht), deductible: tva, due: tva });
    } else if (type === "franchise") {
      const t = tvas(ht, alea() < 0.4);
      const tva = t.reduce((s, x) => s + c(x.montant), 0);
      achats.push({ ref, date: "2026-05-10", fournisseur: "Fournisseur", siren: "732829320", ht, tvas: t, nonDeductible: true });
      attendus.push({ ref, four: c(ht) + tva, charge: c(ht) + tva, deductible: 0, due: 0 });
    } else {
      // Acompte puis solde chez le même fournisseur : la facture de solde
      // porte le total de l'opération et reprend l'acompte (BT-113).
      const htA = Math.round(ht * (0.2 + alea() * 0.5) * 100) / 100;
      const tA = [{ taux: 20, montant: tvaSurBase(htA, 20) }];
      const tS = [{ taux: 20, montant: tvaSurBase(ht, 20) }];
      const ttcA = (c(htA) + c(tA[0].montant)) / 100;
      achats.push({ ref: `${ref}-AC`, date: "2026-06-01", fournisseur: "Fournisseur", siren: "552100554", ht: htA, tvas: tA, acompte: true });
      achats.push({ ref, date: "2026-07-01", fournisseur: "Fournisseur", siren: "552100554", ht, tvas: tS, imputations: [{ ref: `${ref}-AC`, ht: htA, ttc: ttcA, tvas: tA }] });
      attendus.push({ ref: `__paire_${ref}`, four: c(ht) + c(tS[0].montant), charge: c(ht), deductible: c(tS[0].montant), due: 0 });
    }
  }
  let ls: L[], q: Q[];
  try {
    let fecA = genererFec([], undefined, achats);
    if (CONTRE) {
      fecA = glisserUnCentime(fecA, [P.tvaDeductible, P.tvaDeductibleAutoliq, P.fournisseurs, P.avancesFournisseurs], [P.fournisseurs, P.tvaAutoliquidee, P.tvaAutoliquideeHorsUe, P.achatsBiens, P.achatsServices]);
      // A4 : un centime de 4091 vers 401 dans l'écriture du solde (4091 au crédit) ;
      // A1 : une ligne déséquilibrée.
      fecA = deplacerUnCentime(fecA, [P.avancesFournisseurs], [P.fournisseurs], (r) => montantFec(r[12]) > 0);
      fecA = desequilibrerUneLigne(fecA);
    }
    ls = lireFec(fecA);
    q = lireQuadra(genererQuadra([], {}, achats));
  } catch (e) {
    regle("A1 export des achats sans exception", false, () => `${(e as Error).message} · ${JSON.stringify(achats).slice(0, 300)}`);
    continue;
  }
  regle("A1 export des achats sans exception", true, () => "");
  const ecr = new Map<string, L[]>();
  for (const l of ls) ecr.set(l.num, [...(ecr.get(l.num) ?? []), l]);
  for (const [num, e] of ecr) regle("A1 écriture d'achat équilibrée", solde(e, () => true) === 0, () => `${num} écart ${solde(e, () => true)} c`);
  const parPiece = new Map<string, number>();
  for (const m of q) parPiece.set(`${m.journal}|${m.date}|${m.ref}`, (parPiece.get(`${m.journal}|${m.date}|${m.ref}`) ?? 0) + (m.sens === "D" ? m.montant : -m.montant));
  for (const [cle, ecart] of parPiece) regle("A1 pièce Quadra d'achat équilibrée", ecart === 0, () => `${cle} écart ${ecart} c`);

  for (const a of attendus) {
    const paire = a.ref.startsWith("__paire_");
    const refs = paire ? [a.ref.slice(8), `${a.ref.slice(8)}-AC`] : [a.ref];
    const de = ls.filter((l) => refs.includes(l.ref));
    const four = -solde(de, (l) => l.compte === P.fournisseurs);
    const charge = solde(de, (l) => l.compte === P.achatsBiens || l.compte === P.achatsServices);
    const deductible = solde(de, (l) => l.compte === P.tvaDeductible || l.compte === P.tvaDeductibleAutoliq);
    const due = -solde(de, (l) => [P.tvaAutoliquidee, P.tvaAutoliquideeHorsUe, P.tvaAutoliquideeFrance].includes(l.compte));
    const nom = paire ? "A4 acompte puis solde" : due ? "A3 autoliquidation" : "A2 achat ordinaire";
    regle(`${nom} : fournisseur`, four === a.four, () => `${a.ref} ${four} / ${a.four} c`);
    regle(`${nom} : charge`, charge === a.charge, () => `${a.ref} ${charge} / ${a.charge} c`);
    regle(`${nom} : TVA déductible`, deductible === a.deductible, () => `${a.ref} ${deductible} / ${a.deductible} c`);
    regle(`${nom} : TVA due`, due === a.due, () => `${a.ref} ${due} / ${a.due} c`);
    if (paire) regle("A4 avance soldée", solde(de, (l) => l.compte === P.avancesFournisseurs) === 0, () => `${a.ref} 4091 ${solde(de, (l) => l.compte === P.avancesFournisseurs)} c`);
  }
}

// ── A5 : conversion d'une facture reçue en devise ───────────────────────────
for (let k = 0; k < N; k++) {
  const groupes = Array.from({ length: entier(1, 3) }, (_, i) => {
    const base = Math.round(alea() * 300000) / 100;
    const taux = [20, 10, 5.5][i];
    return { vat_category_rate: taux, vat_category_taxable_amount: base.toFixed(2), vat_category_tax_amount: tvaSurBase(base, taux).toFixed(2), vat_category_code: "S" };
  });
  const ht = groupes.reduce((s, g) => s + c(Number(g.vat_category_taxable_amount)), 0) / 100;
  const tva = groupes.reduce((s, g) => s + c(Number(g.vat_category_tax_amount)), 0) / 100;
  const avecBt111 = alea() < 0.3;
  const cours = choix([1.0812, 0.8573, 162.37, 1.4521, 7.4602, 0.9437]);
  const brute: Recue = {
    id: k, number: `R-${k}`, issue_date: "2026-03-10", seller_name: "Supplier Ltd",
    total_without_vat: ht, total_vat: tva, total_with_vat: Math.round((ht + tva) * 100) / 100,
    last_status_code: null, currency_code: "USD",
    en_invoice: {
      currency_code: "USD", vat_break_down: groupes,
      ...(avecBt111 ? { vat_accounting_currency_code: "EUR", totals: { total_vat_amount_accounting_currency: { value: (Math.round((tva / cours) * 100) / 100).toFixed(2) } } } : { totals: {} }),
    },
  };
  const f = convertirRecue(brute, cours);
  if (CONTRE) {
    // Contre-épreuve : l'ancienne conversion, sans ramener les taux au total.
    const g0 = (f.en_invoice as { vat_break_down: Record<string, unknown>[] }).vat_break_down[0];
    g0.vat_category_tax_amount = (Number(g0.vat_category_tax_amount) + 0.01).toFixed(2);
  }
  const vb = ((f.en_invoice as { vat_break_down: Record<string, unknown>[] }).vat_break_down);
  const sommeGroupes = vb.reduce((s, g) => s + c(Number(g.vat_category_tax_amount)), 0);
  regle("A5 conversion : Σ TVA par taux = TVA totale", sommeGroupes === c(Number(f.total_vat)), () => `${groupes.length} taux, cours ${cours}, BT-111 ${avecBt111} : Σ ${sommeGroupes} c / total ${c(Number(f.total_vat))} c`);
  // Le TTC en euros reste à 1 centime au plus du TTC en devise converti. L'ancienne
  // règle « HT + TVA = TTC » était une tautologie (convertirRecue calcule le TTC ainsi).
  const ttcAttendu = Math.round((Number(brute.total_with_vat) / cours) * 100);
  const ecartTtc = Math.abs(c(Number(f.total_with_vat)) - ttcAttendu);
  regle("A5 conversion : TTC à 1 centime de TTC devise / cours", ecartTtc <= 1, () => `cours ${cours} : ${f.total_with_vat} € / attendu ${ttcAttendu} c (écart ${ecartTtc} c)`);
}

// ── Bilan ───────────────────────────────────────────────────────────────────
const FAMILLES_EXIGEES = ["V2", "V3", "V4", "V5", "V6", "V7", "V8", "V9", "V10", "V11", "A1", "A2", "A3", "A4", "A5"];
const famille = (nom: string) => nom.split(" ")[0];
if (CONTRE) {
  const vues = new Set([...echecs.keys()].map(famille));
  const manquantes = FAMILLES_EXIGEES.filter((f) => !vues.has(f));
  console.log(`  ·    contre-épreuve : familles détectées : ${FAMILLES_EXIGEES.filter((f) => vues.has(f)).join(", ") || "aucune"}.`);
  if (manquantes.length > 0) {
    console.error(`✗ contre-épreuve : faute fabriquée NON vue pour ${manquantes.join(", ")} : le test est aveugle sur ces familles.`);
    process.exitCode = 1;
  } else {
    console.log(`  ·    contre-épreuve : les ${FAMILLES_EXIGEES.length} familles exigées voient leur faute fabriquée.`);
    process.exitCode = 0;
  }
} else if (echecs.size === 0) {
  console.log(`${controles} contrôles sur ${N} dossiers de ventes, ${N} d'achats, ${N} conversions : tout tient au centime.`);
} else {
  for (const [nom, { n, exemple }] of echecs) console.error(`✗ ${nom} : ${n} échec(s). Exemple : ${exemple}`);
  process.exitCode = 1;
}
