/**
 * Calculs de l'Accueil (/dashboard) et de l'Activité (/stats), 04/12/2026.
 *
 * Une seule source pour les deux écrans, et une seule règle pour le chiffre
 * d'affaires : celle du livre des recettes (lib/recettes.ts). Date retenue =
 * date du PAIEMENT (`paid_at`, à défaut date d'émission), montants HORS TAXES,
 * avoirs retranchés. /api/stats datait encore le CA à l'émission : une facture
 * émise en mars et payée en avril tombait en mars sur Activité et en avril sur
 * l'Accueil, deux chiffres différents pour la même question.
 *
 * Ce qui relève de la trésorerie (ce qu'un client vous doit, ce qu'il a payé
 * ce mois-ci) se compte en TTC : c'est le montant du document, celui qui
 * arrive sur le compte. Ce qui relève du chiffre d'affaires se compte en HT.
 *
 * Pur : aucune lecture de base ici, les pages lisent puis appellent.
 * Toutes les dates sont des jours « AAAA-MM-JJ » à l'heure de Paris.
 */
import { lignesRecettes, type FactureRecette, type LigneRecette } from "@/lib/recettes";

// ── Formes des données lues ─────────────────────────────────────────────────

export type FactureTb = FactureRecette & {
  due_date: string | null;
  created_at: string;
  proposal_id?: string | null;
  last_reminder_sent_at?: string | null;
  reminder_count?: number | null;
};

export type DevisTb = {
  id: string;
  title: string | null;
  client_name: string | null;
  client_company?: string | null;
  status: string;
  total_ht: number | null;
  total_ttc: number | null;
  created_at: string;
  viewed_at?: string | null;
  signed_at?: string | null;
  valid_until?: string | null;
  reminder_count?: number | null;
};

/** Colonnes à lire pour ces calculs (une seule chaîne littérale : typage supabase-js). */
export const CHAMPS_FACTURES_TB =
  "id, invoice_number, client_name, client_company, status, invoice_type, total_ht, total_ttc, paid_at, updated_at, issue_date, due_date, created_at, proposal_id, payment_mode, operation_category, payment_on_debit, type_code, items, tva_rate, last_reminder_sent_at, reminder_count";
export const CHAMPS_DEVIS_TB =
  "id, title, client_name, client_company, status, total_ht, total_ttc, created_at, viewed_at, signed_at, valid_until, reminder_count";

// ── Dates ───────────────────────────────────────────────────────────────────

const JOUR_MS = 86_400_000;

/** Jour civil à Paris, « AAAA-MM-JJ ». */
export function jourParis(d: Date | string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    typeof d === "string" ? new Date(d) : d
  );
}

/** Jour d'une colonne : une date pure reste telle quelle, un horodatage passe à l'heure de Paris. */
function jourDe(v: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : jourParis(v);
}

const t = (j: string) => Date.UTC(Number(j.slice(0, 4)), Number(j.slice(5, 7)) - 1, Number(j.slice(8, 10)));
/** Nombre de jours de `a` à `b` (positif si b est après a). */
export function ecartJours(a: string, b: string): number {
  return Math.round((t(jourDe(b)) - t(jourDe(a))) / JOUR_MS);
}
export function ajouterJours(j: string, n: number): string {
  return new Date(t(j) + n * JOUR_MS).toISOString().slice(0, 10);
}
/** Lundi de la semaine du jour donné. */
export function lundi(j: string): string {
  const js = new Date(t(j)).getUTCDay(); // 0 dimanche
  return ajouterJours(j, -((js + 6) % 7));
}
const bissextile = (a: number) => (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;
export const joursDansAnnee = (a: number) => (bissextile(a) ? 366 : 365);
/** Rang du jour dans l'année, 0 = 1er janvier. */
export const rangDansAnnee = (j: string) => ecartJours(`${j.slice(0, 4)}-01-01`, j);

// ── Outils ──────────────────────────────────────────────────────────────────

const r2 = (n: number) => Math.round(n * 100) / 100;
export const nomClient = (x: { client_company?: string | null; client_name?: string | null }) =>
  (x.client_company || x.client_name || "").trim() || "Client sans nom";
const estAvoir = (f: { invoice_type?: string | null }) => f.invoice_type === "avoir";
/** Facture émise et non réglée : ce que le client doit encore. */
const estDue = (f: FactureTb) => f.status === "sent" && !estAvoir(f);
const devisEnvoye = (d: DevisTb) => ["sent", "viewed", "signed", "declined"].includes(d.status);

// ── Chiffre d'affaires de l'année, jour par jour ────────────────────────────

export type CumulAnnee = {
  annee: number;
  /** Cumul HT à la fin de chaque jour ; l'année en cours s'arrête à aujourd'hui. */
  jours: number[];
  total: number;
};

/** Cumul HT encaissé jour par jour (règle du livre des recettes). */
export function cumulAnnee(lignes: LigneRecette[], annee: number, jusqua?: string): CumulAnnee {
  const n = jusqua && Number(jusqua.slice(0, 4)) === annee ? rangDansAnnee(jusqua) + 1 : joursDansAnnee(annee);
  const parJour = Array(joursDansAnnee(annee)).fill(0) as number[];
  for (const l of lignes) if (Number(l.date.slice(0, 4)) === annee) parJour[rangDansAnnee(l.date)] += l.ht;
  const jours: number[] = [];
  let c = 0;
  for (let i = 0; i < n; i++) {
    c += parJour[i];
    jours.push(r2(c));
  }
  return { annee, jours, total: r2(c) };
}

/**
 * Fin d'année prévue : le chiffre d'aujourd'hui, plus les factures en cours
 * (hors taxes) dont l'échéance tombe d'ici le 31 décembre. Hypothèse affichée
 * à l'utilisateur : « si vos clients paient à l'échéance ». Les factures déjà
 * en retard n'y sont pas : leur échéance est passée, rien ne dit quand elles
 * seront payées.
 */
export function previsionFinAnnee(factures: FactureTb[], caAujourdhui: number, aujourdhui: string): { montant: number; factures: number } {
  const fin = `${aujourdhui.slice(0, 4)}-12-31`;
  const retenues = factures.filter((f) => estDue(f) && f.due_date && f.due_date >= aujourdhui && f.due_date <= fin);
  return { montant: r2(caAujourdhui + retenues.reduce((s, f) => s + (f.total_ht ?? f.total_ttc ?? 0), 0)), factures: retenues.length };
}

// ── Ce que les clients doivent ──────────────────────────────────────────────

export type Creance = {
  id: string;
  numero: string;
  client: string;
  ttc: number;
  echeance: string | null;
  /** Jours depuis l'échéance (0 ou moins : pas en retard). */
  retard: number;
  derniereRelance: string | null;
};

export type Encours = { total: number; aVenir: number; enRetard: number; creances: Creance[] };

export function encours(factures: FactureTb[], aujourdhui: string): Encours {
  const creances = factures
    .filter(estDue)
    .map((f) => ({
      id: f.id,
      numero: f.invoice_number || "Facture",
      client: nomClient(f),
      ttc: f.total_ttc ?? 0,
      echeance: f.due_date,
      retard: f.due_date ? ecartJours(f.due_date, aujourdhui) : 0,
      derniereRelance: f.last_reminder_sent_at ? jourDe(f.last_reminder_sent_at) : null,
    }))
    .sort((a, b) => b.retard - a.retard || b.ttc - a.ttc);
  const enRetard = creances.filter((c) => c.retard > 0).reduce((s, c) => s + c.ttc, 0);
  const total = creances.reduce((s, c) => s + c.ttc, 0);
  return { total: r2(total), aVenir: r2(total - enRetard), enRetard: r2(enRetard), creances };
}

// ── L'argent qui entre, semaine par semaine ─────────────────────────────────

export type Apport = { client: string; montant: number };
export type Semaine = {
  /** Lundi de la semaine. */
  debut: string;
  passee: boolean;
  encaisse: number;
  enRetard: number;
  attendu: number;
  detail: { encaisse: Apport[]; enRetard: Apport[]; attendu: Apport[] };
};

/**
 * Huit semaines passées (semaine en cours comprise) et huit à venir, hors
 * taxes. Encaissé : lignes du livre des recettes. Attendu : factures en cours,
 * à la semaine de leur échéance. En retard : posées sur la première semaine à
 * venir, là où elles devraient arriver si le client paie maintenant.
 */
export function fluxSemaines(lignes: LigneRecette[], factures: FactureTb[], aujourdhui: string): Semaine[] {
  const l0 = lundi(aujourdhui);
  const semaines: Semaine[] = [];
  for (let k = -7; k <= 8; k++) {
    semaines.push({ debut: ajouterJours(l0, 7 * k), passee: k <= 0, encaisse: 0, enRetard: 0, attendu: 0, detail: { encaisse: [], enRetard: [], attendu: [] } });
  }
  const indice = (j: string) => Math.floor(ecartJours(semaines[0].debut, j) / 7);
  const ajoute = (liste: Apport[], client: string, montant: number) => {
    const e = liste.find((a) => a.client === client);
    if (e) e.montant = r2(e.montant + montant);
    else liste.push({ client, montant: r2(montant) });
  };
  for (const l of lignes) {
    const i = indice(l.date);
    if (i < 0 || i > 7) continue;
    semaines[i].encaisse += l.ht;
    ajoute(semaines[i].detail.encaisse, l.client, l.ht);
  }
  for (const f of factures.filter(estDue)) {
    const ht = f.total_ht ?? f.total_ttc ?? 0;
    if (f.due_date && f.due_date < aujourdhui) {
      semaines[8].enRetard += ht;
      ajoute(semaines[8].detail.enRetard, nomClient(f), ht);
    } else if (f.due_date) {
      const i = indice(f.due_date);
      // Échéance cette semaine, après aujourd'hui : attendue sur la première semaine à venir
      const j = Math.max(8, i);
      if (j > 15) continue;
      semaines[j].attendu += ht;
      ajoute(semaines[j].detail.attendu, nomClient(f), ht);
    }
  }
  for (const s of semaines) {
    s.encaisse = r2(s.encaisse);
    s.enRetard = r2(s.enRetard);
    s.attendu = r2(s.attendu);
    for (const k of ["encaisse", "enRetard", "attendu"] as const) s.detail[k].sort((a, b) => b.montant - a.montant);
  }
  return semaines;
}

// ── Périodes de l'écran Activité ────────────────────────────────────────────

export type CodePeriode = "3m" | "12m" | "annee";
export type Periode = { code: CodePeriode; debut: string; fin: string; precedente: { debut: string; fin: string }; libelle: string };

export function periode(code: CodePeriode, aujourdhui: string): Periode {
  const a = Number(aujourdhui.slice(0, 4));
  const mois = (j: string, n: number) => {
    const d = new Date(t(j));
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().slice(0, 10);
  };
  if (code === "annee") {
    const debut = `${a}-01-01`;
    return { code, debut, fin: aujourdhui, precedente: { debut: `${a - 1}-01-01`, fin: `${a - 1}${aujourdhui.slice(4)}` }, libelle: `depuis le 1er janvier` };
  }
  const n = code === "3m" ? 3 : 12;
  const debut = ajouterJours(mois(aujourdhui, -n), 1);
  return { code, debut, fin: aujourdhui, precedente: { debut: ajouterJours(mois(debut, -n), 0), fin: ajouterJours(debut, -1) }, libelle: code === "3m" ? "sur 3 mois" : "sur 12 mois" };
}
const dans = (j: string, p: { debut: string; fin: string }) => j >= p.debut && j <= p.fin;

// ── Délais de paiement ──────────────────────────────────────────────────────

export type DelaiClient = { client: string; jours: number; factures: number; retardMoyen: number | null };
export type Delais = {
  /** Délai moyen, de l'émission au paiement, par facture. */
  moyen: number | null;
  moyenPrecedent: number | null;
  factures: number;
  /** Délai accordé le plus fréquent (échéance moins émission). */
  delaiCourant: number | null;
  clients: DelaiClient[];
};

/**
 * Seules les factures dont la date de paiement est connue comptent : une date
 * d'encaissement estimée (paid_at absent) donnerait un délai de zéro jour.
 */
export function delaisPaiement(factures: FactureTb[], p: Periode): Delais {
  const payees = (q: { debut: string; fin: string }) =>
    factures.filter((f) => f.status === "paid" && !estAvoir(f) && f.paid_at && f.issue_date && dans(f.paid_at, q));
  const moyenne = (xs: number[]) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
  const ici = payees(p);
  const jours = (f: FactureTb) => Math.max(0, ecartJours(f.issue_date!, f.paid_at!));

  const termes = new Map<number, number>();
  for (const f of factures) if (f.due_date && f.issue_date && !estAvoir(f)) {
    const d = ecartJours(f.issue_date, f.due_date);
    if (d >= 0) termes.set(d, (termes.get(d) ?? 0) + 1);
  }
  const delaiCourant = [...termes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;

  const parClient = new Map<string, FactureTb[]>();
  for (const f of ici) parClient.set(nomClient(f), [...(parClient.get(nomClient(f)) ?? []), f]);
  const clients = [...parClient.entries()]
    .map(([client, fs]) => {
      const avecEcheance = fs.filter((f) => f.due_date);
      return {
        client,
        jours: moyenne(fs.map(jours))!,
        factures: fs.length,
        retardMoyen: moyenne(avecEcheance.map((f) => ecartJours(f.due_date!, f.paid_at!))),
      };
    })
    .sort((a, b) => b.factures - a.factures || b.jours - a.jours)
    .slice(0, 8)
    .sort((a, b) => a.jours - b.jours);

  return { moyen: moyenne(ici.map(jours)), moyenPrecedent: moyenne(payees(p.precedente).map(jours)), factures: ici.length, delaiCourant, clients };
}

// ── Devis : envoyés, ouverts, signés ────────────────────────────────────────

export type ParcoursDevis = {
  envoyes: number;
  ouverts: number;
  signes: number;
  htEnvoyes: number;
  htSignes: number;
  /** Jours moyens entre la création et la première ouverture, quand elle est datée. */
  joursOuverture: number | null;
  moyenSigneHt: number | null;
  relances: { relances: number; signes: number };
};

/** Devis créés sur la période, brouillons exclus. */
export function parcoursDevis(devis: DevisTb[], p: { debut: string; fin: string }): ParcoursDevis {
  const ds = devis.filter((d) => devisEnvoye(d) && dans(jourDe(d.created_at), p));
  const ouverts = ds.filter((d) => d.viewed_at || ["viewed", "signed", "declined"].includes(d.status));
  const signes = ds.filter((d) => d.status === "signed");
  const ht = (d: DevisTb) => d.total_ht ?? d.total_ttc ?? 0;
  const dates = ds.filter((d) => d.viewed_at).map((d) => Math.max(0, ecartJours(d.created_at, d.viewed_at!)));
  const relances = ds.filter((d) => (d.reminder_count ?? 0) > 0);
  return {
    envoyes: ds.length,
    ouverts: ouverts.length,
    signes: signes.length,
    htEnvoyes: r2(ds.reduce((s, d) => s + ht(d), 0)),
    htSignes: r2(signes.reduce((s, d) => s + ht(d), 0)),
    joursOuverture: dates.length ? Math.round((dates.reduce((s, x) => s + x, 0) / dates.length) * 10) / 10 : null,
    moyenSigneHt: signes.length ? r2(signes.reduce((s, d) => s + ht(d), 0) / signes.length) : null,
    relances: { relances: relances.length, signes: relances.filter((d) => d.status === "signed").length },
  };
}

// ── Qui fait le chiffre d'affaires ──────────────────────────────────────────

export function partClients(lignes: LigneRecette[], p: { debut: string; fin: string }): Apport[] {
  const m = new Map<string, number>();
  for (const l of lignes) if (dans(l.date, p)) m.set(l.client, (m.get(l.client) ?? 0) + l.ht);
  return [...m.entries()]
    .map(([client, montant]) => ({ client, montant: r2(montant) }))
    .filter((a) => a.montant > 0)
    .sort((a, b) => b.montant - a.montant);
}

export function caPeriode(lignes: LigneRecette[], p: { debut: string; fin: string }): number {
  return r2(lignes.filter((l) => dans(l.date, p)).reduce((s, l) => s + l.ht, 0));
}

// ── Ce que les clients ont fait ─────────────────────────────────────────────

export type Evenement = {
  date: string;
  genre: "paiement" | "signature" | "ouverture" | "retard";
  client: string;
  /** Phrase courte (Accueil) et phrase complète (Activité). */
  court: string;
  long: string;
  detail: string[];
  montant: number;
  lien: string;
};

const fmtJour = (j: string) =>
  new Date(t(j)).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });

/** Événements datés des `jours` derniers jours, du plus récent au plus ancien. */
export function filActivite(factures: FactureTb[], devis: DevisTb[], aujourdhui: string, jours = 30): Evenement[] {
  const depuis = ajouterJours(aujourdhui, -jours);
  const quand = (j: string) => {
    const e = ecartJours(j, aujourdhui);
    return e === 0 ? "aujourd'hui" : e === 1 ? "hier" : fmtJour(j);
  };
  const ev: Evenement[] = [];

  for (const f of factures) {
    if (estAvoir(f)) continue;
    const numero = f.invoice_number || "sans numéro";
    if (f.status === "paid" && f.paid_at && f.paid_at >= depuis && f.paid_at <= aujourdhui) {
      const ecart = f.due_date ? ecartJours(f.paid_at, f.due_date) : null;
      const rel =
        ecart === null ? null
        : ecart > 0 ? `${ecart} ${ecart > 1 ? "jours" : "jour"} avant l'échéance`
        : ecart === 0 ? "le jour de l'échéance"
        : `${-ecart} ${-ecart > 1 ? "jours" : "jour"} après l'échéance`;
      ev.push({
        date: f.paid_at, genre: "paiement", client: nomClient(f), montant: f.total_ttc ?? 0, lien: `/invoices/${f.id}`,
        court: `${nomClient(f)} a payé sa facture`, long: `${nomClient(f)} a payé sa facture ${numero}`,
        detail: [numero, quand(f.paid_at), ...(rel ? [rel] : [])],
      });
    }
    if (estDue(f) && f.due_date && f.due_date < aujourdhui && f.due_date >= depuis) {
      const relance = f.last_reminder_sent_at ? jourDe(f.last_reminder_sent_at) : null;
      ev.push({
        date: f.due_date, genre: "retard", client: nomClient(f), montant: f.total_ttc ?? 0, lien: `/invoices/${f.id}`,
        court: `${nomClient(f)} n'a pas payé à l'échéance`, long: `${nomClient(f)} n'a pas payé sa facture ${numero} à l'échéance`,
        detail: [numero, fmtJour(f.due_date), ...(relance && relance >= f.due_date ? [`relance envoyée le ${fmtJour(relance)}`] : [])],
      });
    }
  }

  for (const d of devis) {
    const titre = d.title?.trim() || "sans titre";
    if (d.status === "signed" && d.signed_at) {
      const j = jourDe(d.signed_at);
      if (j >= depuis && j <= aujourdhui) {
        const ouvert = d.viewed_at ? ecartJours(d.viewed_at, d.signed_at) : null;
        ev.push({
          date: j, genre: "signature", client: nomClient(d), montant: d.total_ttc ?? 0, lien: `/proposals/${d.id}`,
          court: `${nomClient(d)} a signé son devis`, long: `${nomClient(d)} a signé son devis « ${titre} »`,
          detail: [titre, quand(j), ...(ouvert === null ? [] : [ouvert === 0 ? "le jour même de l'ouverture" : `${ouvert} ${ouvert > 1 ? "jours" : "jour"} après l'avoir ouvert`])],
        });
      }
    }
    if (d.viewed_at) {
      const j = jourDe(d.viewed_at);
      if (j >= depuis && j <= aujourdhui) {
        ev.push({
          date: j, genre: "ouverture", client: nomClient(d), montant: d.total_ttc ?? 0, lien: `/proposals/${d.id}`,
          court: `${nomClient(d)} a ouvert son devis`, long: `${nomClient(d)} a ouvert son devis « ${titre} »`,
          detail: [titre, quand(j), ...(["viewed", "sent"].includes(d.status) && ecartJours(j, aujourdhui) >= 3 ? ["sans réponse depuis"] : [])],
        });
      }
    }
  }
  const ordre = { paiement: 0, signature: 1, ouverture: 2, retard: 3 };
  return ev.sort((a, b) => b.date.localeCompare(a.date) || ordre[a.genre] - ordre[b.genre]);
}

// ── À faire ─────────────────────────────────────────────────────────────────

export type Action = {
  ton: "retard" | "accent" | "neutre";
  titre: string;
  detail: string;
  /** Montant mis en avant après le détail (« 660 € en retard »), puis sa suite. */
  alerte?: string;
  suite?: string;
  bouton: string;
  lien: string;
};

/**
 * Ce qui attend l'utilisateur, par ordre d'urgence : factures en retard, devis
 * signés à facturer, devis sans réponse depuis une semaine. Chaque bouton mène
 * au document, où l'action se fait avec ses propres droits.
 */
export function aFaire(factures: FactureTb[], devis: DevisTb[], aujourdhui: string): { total: number; actions: Action[] } {
  const actions: Action[] = [];
  for (const c of encours(factures, aujourdhui).creances.filter((c) => c.retard > 0)) {
    actions.push({
      ton: "retard", titre: `Relancer ${c.client}`, bouton: "Relancer", lien: `/invoices/${c.id}`,
      detail: c.numero, alerte: `${euros0(c.ttc)} en retard`, suite: `depuis ${c.retard} ${c.retard > 1 ? "jours" : "jour"}`,
    });
  }
  const factures_ = new Set(factures.filter((f) => f.proposal_id).map((f) => f.proposal_id));
  const aFacturer = devis.filter((d) => d.status === "signed" && !factures_.has(d.id));
  if (aFacturer.length === 1) {
    const d = aFacturer[0];
    actions.push({ ton: "accent", titre: `Facturer le devis de ${nomClient(d)}`, detail: `${d.title?.trim() || "Devis"}, ${euros0(d.total_ttc ?? 0)}`, bouton: "Facturer", lien: `/invoices/new?from_proposal=${d.id}` });
  } else if (aFacturer.length > 1) {
    const noms = [...new Set(aFacturer.map(nomClient))];
    actions.push({
      ton: "accent", titre: `Facturer ${aFacturer.length} devis signés`, bouton: "Voir", lien: "/proposals",
      detail: `${noms.length > 2 ? `${noms.slice(0, 2).join(", ")} et ${noms.length - 2} autre${noms.length > 3 ? "s" : ""}` : noms.join(" et ")}, ${euros0(aFacturer.reduce((s, d) => s + (d.total_ttc ?? 0), 0))}`,
    });
  }
  for (const d of devis) {
    // Un devis ouvert garde parfois le statut « envoyé » (ouverture datée sans
    // passage de statut) : la date d'ouverture fait foi.
    if (d.status === "viewed" || (d.status === "sent" && d.viewed_at)) {
      const depuis = ecartJours(d.viewed_at ?? d.created_at, aujourdhui);
      if (depuis >= 7) actions.push({
        ton: "neutre", titre: `${nomClient(d)} n'a pas répondu`, bouton: "Relancer", lien: `/proposals/${d.id}`,
        detail: `${d.viewed_at ? "Devis ouvert" : "Devis consulté, envoyé"} il y a ${depuis} jours, ${euros0(d.total_ttc ?? 0)}`,
      });
    } else if (d.status === "sent") {
      const depuis = ecartJours(d.created_at, aujourdhui);
      if (depuis >= 7) actions.push({
        ton: "neutre", titre: `${nomClient(d)} n'a pas ouvert votre devis`, bouton: "Relancer", lien: `/proposals/${d.id}`,
        detail: `Créé il y a ${depuis} jours, ${euros0(d.total_ttc ?? 0)}`,
      });
    }
  }
  return { total: actions.length, actions };
}

const EUROS0 = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const euros0 = (n: number) => EUROS0.format(n);

// ── À venir ─────────────────────────────────────────────────────────────────

export type Echeance = {
  /** Jour exact quand il est connu, sinon premier du mois (tri seulement). */
  date: string;
  jourConnu: boolean;
  titre: string;
  detail: string;
  montant: number | null;
  sousMontant: string;
  ton: "accent" | "neutre";
  lien: string | null;
};

/** Devis qui expirent et factures attendues d'ici `horizon` jours. */
export function aVenir(factures: FactureTb[], devis: DevisTb[], aujourdhui: string, horizon = 60): Echeance[] {
  const fin = ajouterJours(aujourdhui, horizon);
  const dans_ = (j: number) => (j === 0 ? "aujourd'hui" : j === 1 ? "demain" : `dans ${j} jours`);
  const ev: Echeance[] = [];
  for (const d of devis) {
    if (!["sent", "viewed"].includes(d.status) || !d.valid_until) continue;
    if (d.valid_until < aujourdhui || d.valid_until > fin) continue;
    ev.push({
      date: d.valid_until, jourConnu: true, titre: `Votre devis à ${nomClient(d)} expire`,
      detail: `« ${d.title?.trim() || "Devis"} », ${dans_(ecartJours(aujourdhui, d.valid_until))}`,
      montant: d.total_ttc ?? 0, sousMontant: "devis", ton: "neutre", lien: `/proposals/${d.id}`,
    });
  }
  for (const f of factures.filter(estDue)) {
    if (!f.due_date || f.due_date < aujourdhui || f.due_date > fin) continue;
    ev.push({
      date: f.due_date, jourConnu: true, titre: `${nomClient(f)} doit vous payer`,
      detail: `Facture ${f.invoice_number || "sans numéro"}, ${dans_(ecartJours(aujourdhui, f.due_date))}`,
      montant: f.total_ttc ?? 0, sousMontant: "à recevoir", ton: "accent", lien: `/invoices/${f.id}`,
    });
  }
  return ev.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Prochaine date limite de déclaration trimestrielle URSSAF. En janvier, c'est
 * encore le 4e trimestre de l'année écoulée (31 janvier) : l'ancien calcul
 * passait directement au 30 avril et faisait disparaître cette échéance.
 */
export function echeanceUrssaf(aujourdhui: string): string {
  const a = Number(aujourdhui.slice(0, 4));
  return [`${a}-01-31`, `${a}-04-30`, `${a}-07-31`, `${a}-10-31`, `${a + 1}-01-31`].find((j) => j >= aujourdhui)!;
}

export { fmtJour as jourCourt };
