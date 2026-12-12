import type { createAdminClient } from "@/lib/supabase/admin";
import { toutLire } from "@/lib/achats-export";
import { adresseDeTest } from "@/lib/cabinet-resume";
import { encaissementNonTransmis } from "@/lib/cabinet-dossiers";
import { estConnexionDeCetEnv, isSandbox } from "@/lib/superpdp";
import type { Resultat } from "./decision";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Les écarts légaux, chez de VRAIS comptes, qui peuvent venir d'un défaut de
 * Deviso (12/12/2026). LECTURE EN BASE SEULEMENT, aucun appel payant.
 *
 * Le cabinet voit déjà les écarts de ses dossiers (lib/cabinet-dossiers.ts).
 * Ici, on ne garde que ce que l'utilisateur ne peut pas avoir causé seul :
 *  - trou ou désordre dans les numéros attribués par la base depuis le
 *    01/12/2026 (avant, supprimer un brouillon laissait un trou : connu) ;
 *  - transmission commencée et jamais finie ;
 *  - facture rejetée pour un motif technique (invalide, rejetée, irrecevable).
 *    Un REFUS du client (fr:210) est une affaire commerciale, pas une panne ;
 *  - encaissement d'une prestation jamais déclaré après sept jours d'essais ;
 *  - achat à l'étranger dont la déclaration a échoué.
 *
 * Chaque écart est suivi trente jours, puis oublié en silence : un numéro
 * manquant ne se répare pas, le rappeler à vie ferait ignorer la veille.
 */
export const NUMEROTATION_EN_BASE = "2026-12-02";
export const SUIVI_JOURS = 30;
/** Profondeur de lecture : au-delà, un écart n'est plus suivi. */
const LECTURE_JOURS = 70;
const REJETS_TECHNIQUES = new Set(["api:invalid", "fr:213", "fr:501"]);
const JOUR_MS = 24 * 60 * 60 * 1000;

export type FactureVeille = {
  id: string;
  user_id: string;
  invoice_number: string | null;
  issue_date: string | null;
  status: string;
  paid_at: string | null;
  operation_category: string | null;
  payment_on_debit: boolean | null;
  superpdp_invoice_id: string | null;
  superpdp_encaisse_at: string | null;
  superpdp_status: string | null;
  superpdp_status_date: string | null;
  superpdp_emission_debutee_at: string | null;
};
export type AchatVeille = { id: string; user_id: string; numero: string | null; transmission_status: string; transmission_error: string | null; updated_at: string };

/** Un écart et le jour où il est apparu. */
type Ecart = { id: string; libelle: string; detail: string; le: string };

const RE_SERIE = /^((?:AC-)?\d{4})-(\d+)$/;

/**
 * Trous et désordres, série par série (factures et avoirs, acomptes).
 * `depuis` : on ne juge que des factures émises à partir de ce jour, toutes
 * lues. Une facture plus ancienne, présente parce qu'elle vient d'être payée,
 * ferait croire à un trou jusqu'aux suivantes.
 */
export function ecartsNumerotation(factures: FactureVeille[], depuis = NUMEROTATION_EN_BASE): { serie: string; detail: string; le: string }[] {
  const series = new Map<string, { n: number; numero: string; date: string }[]>();
  for (const f of factures) {
    const m = f.invoice_number?.match(RE_SERIE);
    if (!m || !f.issue_date || f.issue_date < depuis) continue;
    const l = series.get(m[1]) ?? [];
    l.push({ n: Number(m[2]), numero: f.invoice_number!, date: f.issue_date });
    series.set(m[1], l);
  }
  const ecarts: { serie: string; detail: string; le: string }[] = [];
  for (const [serie, liste] of series) {
    liste.sort((a, b) => a.n - b.n);
    for (let i = 1; i < liste.length; i++) {
      const [avant, apres] = [liste[i - 1], liste[i]];
      if (apres.n === avant.n) ecarts.push({ serie, detail: `numéro ${apres.numero} attribué deux fois`, le: apres.date });
      else if (apres.n > avant.n + 1) ecarts.push({ serie, detail: `numéro manquant entre ${avant.numero} et ${apres.numero}`, le: apres.date });
      if (apres.date < avant.date) ecarts.push({ serie, detail: `${apres.numero} datée d'avant ${avant.numero}`, le: avant.date });
    }
  }
  return ecarts;
}

/** Fonction pure : ce qui est écarté, par compte. */
export function trouverEcarts(
  comptes: { id: string; nom: string }[],
  factures: FactureVeille[],
  achats: AchatVeille[],
  maintenant: Date,
): { resultats: Resultat[]; horsSurveillance: string[] } {
  const ecarts: Ecart[] = [];
  const depuis = [NUMEROTATION_EN_BASE, new Date(maintenant.getTime() - LECTURE_JOURS * JOUR_MS).toISOString().slice(0, 10)].sort()[1];
  const uneHeure = new Date(maintenant.getTime() - 60 * 60 * 1000).toISOString();
  for (const c of comptes) {
    const siennes = factures.filter((f) => f.user_id === c.id);
    for (const e of ecartsNumerotation(siennes, depuis)) {
      ecarts.push({ id: `numerotation:${c.id}:${e.detail}`, libelle: `Numérotation de ${c.nom}`, detail: `${e.detail} (série ${e.serie})`, le: e.le });
    }
    for (const f of siennes) {
      const numero = f.invoice_number ?? "sans numéro";
      if (f.superpdp_emission_debutee_at && !f.superpdp_invoice_id && f.superpdp_emission_debutee_at < uneHeure) {
        ecarts.push({ id: `transmission:${f.id}`, libelle: `Transmission inachevée, facture ${numero} de ${c.nom}`, detail: `commencée le ${f.superpdp_emission_debutee_at.slice(0, 10)}, la plateforme n'a rien confirmé`, le: f.superpdp_emission_debutee_at });
      }
      if (REJETS_TECHNIQUES.has(f.superpdp_status ?? "")) {
        ecarts.push({ id: `rejet:${f.id}`, libelle: `Facture ${numero} de ${c.nom} rejetée par la plateforme`, detail: `statut ${f.superpdp_status}`, le: f.superpdp_status_date ?? f.issue_date ?? maintenant.toISOString() });
      } else if (f.superpdp_status !== "fr:210" && f.superpdp_status !== "api:rejected" && f.superpdp_status !== "fr:212" && encaissementNonTransmis(f, maintenant)) {
        ecarts.push({ id: `encaissement:${f.id}`, libelle: `Encaissement non déclaré, facture ${numero} de ${c.nom}`, detail: `payée le ${f.paid_at!.slice(0, 10)}, jamais transmis à la plateforme`, le: new Date(new Date(f.paid_at!).getTime() + 7 * JOUR_MS).toISOString() });
      }
    }
    for (const a of achats.filter((x) => x.user_id === c.id && x.transmission_status === "echec")) {
      ecarts.push({ id: `achat:${a.id}`, libelle: `Achat à l'étranger non déclaré chez ${c.nom}`, detail: `${a.numero ?? "sans numéro"} : ${(a.transmission_error ?? "sans message").slice(0, 160)}`, le: a.updated_at });
    }
  }
  const limite = new Date(maintenant.getTime() - SUIVI_JOURS * JOUR_MS).toISOString().slice(0, 10);
  const suivis = ecarts.filter((e) => e.le.slice(0, 10) >= limite);
  const propre = (t: string) => t.replace(/\s*\u2014\s*/g, ", ");
  return {
    resultats: suivis.map((e) => ({ id: e.id, libelle: propre(e.libelle), ok: false, detail: propre(e.detail) })),
    horsSurveillance: ecarts.filter((e) => e.le.slice(0, 10) < limite).map((e) => e.id),
  };
}

const COLONNES = "id, user_id, invoice_number, issue_date, status, paid_at, operation_category, payment_on_debit, superpdp_invoice_id, superpdp_encaisse_at, superpdp_status, superpdp_status_date, superpdp_emission_debutee_at";

export async function ecartsComptesReels(admin: Admin, maintenant = new Date()): Promise<{ resultats: Resultat[]; horsSurveillance: string[] }> {
  try {
    const profils = await toutLire<{ id: string; is_demo: boolean | null; company_name: string | null; full_name: string | null; email: string | null }>((de, a) =>
      admin.from("profiles").select("id, is_demo, company_name, full_name, email").order("id").range(de, a) as never);
    const { data: connexions, error } = await admin.from("superpdp_connections").select("user_id, company_number_scheme");
    if (error) throw new Error(error.message);
    // Raccordé à l'autre environnement (bac à sable vu de la production) : compte d'essai.
    const essais = new Set((connexions ?? []).filter((c) => !estConnexionDeCetEnv(c.company_number_scheme ?? null, isSandbox())).map((c) => c.user_id as string));
    const comptes = profils
      .filter((p) => !p.is_demo && !essais.has(p.id) && !adresseDeTest(p.email))
      .map((p) => ({ id: p.id, nom: p.company_name || p.full_name || p.id.slice(0, 8) }));
    // La date de
    // modification rattrape une facture ancienne payée ou rejetée récemment.
    const depuis = new Date(maintenant.getTime() - LECTURE_JOURS * JOUR_MS).toISOString();
    const factures = await toutLire<FactureVeille>((de, a) =>
      admin.from("invoices").select(COLONNES).or(`issue_date.gte.${depuis.slice(0, 10)},updated_at.gte.${depuis}`).order("id").range(de, a) as never);
    const achats = await toutLire<AchatVeille>((de, a) =>
      admin.from("superpdp_achats_int").select("id, user_id, numero, transmission_status, transmission_error, updated_at").eq("transmission_status", "echec").order("id").range(de, a) as never);
    const r = trouverEcarts(comptes, factures, achats, maintenant);
    return { resultats: [{ id: "lecture:ecarts", libelle: "Lecture des écarts des comptes réels", ok: true }, ...r.resultats], horsSurveillance: r.horsSurveillance };
  } catch (e) {
    return { resultats: [{ id: "lecture:ecarts", libelle: "Lecture des écarts des comptes réels", ok: false, detail: (e as Error).message }], horsSurveillance: [] };
  }
}
