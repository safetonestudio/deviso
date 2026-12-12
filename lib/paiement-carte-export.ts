import type { SupabaseClient } from "@supabase/supabase-js";
import { cleReelle, jourParisDepuisStripe } from "@/lib/paiement-carte-regles";
import type { MouvementCarteExport, MouvementOuVersementCarte, PaiementCarteExport, VersementCarteExport } from "@/lib/exports-comptables";

const centimes = (n: number | string | null | undefined) => Math.round(Number(n ?? 0) * 100);

type PaiementLu = {
  id: string; invoice_id: string; montant: number | string; frais: number | string | null; net: number | string | null;
  payout_id: string | null; verse_le: string | null; paye_le: string;
  rembourse_montant: number | string | null; rembourse_le: string | null;
};
type FactureLue = { id: string; status: string; payment_mode: string | null; total_ttc: number | string | null };

/**
 * Le paiement par carte qui a RÉGLÉ la facture, ou null. Une seule règle,
 * lue par le règlement de la facture (joindrePaiementsCarte) et par les
 * paiements non affectés (mouvementsCarteDeLAnnee) : un paiement est compté
 * une fois, jamais zéro ni deux.
 *
 * Facture payée en mode carte : le premier paiement (par date) au montant
 * exact de la facture. Tout autre paiement (double, montant différent,
 * facture annulée ou payée autrement) est « non affecté ».
 */
export function paiementPrincipal<P extends PaiementLu>(facture: FactureLue, paiements: P[]): P | null {
  if (facture.status !== "paid" || facture.payment_mode !== "carte") return null;
  return [...paiements]
    .filter((p) => p.invoice_id === facture.id && centimes(p.montant) === centimes(facture.total_ttc))
    .sort((a, b) => a.paye_le.localeCompare(b.paye_le) || a.id.localeCompare(b.id))[0] ?? null;
}

/**
 * Jour de Paris d'un horodatage. Le serveur tourne en UTC : sans cela, un
 * paiement du 1er janvier à 0 h 30 sortait daté du 31 décembre, hors exercice.
 */
export const jourParis = (iso: string) => jourParisDepuisStripe(Math.floor(new Date(iso).getTime() / 1000));

const bornes = (annee: string) => [`${annee}-01-01T00:00:00+01:00`, `${Number(annee) + 1}-01-01T00:00:00+01:00`] as const;

/**
 * Versements Stripe arrivés en banque pendant l'année (paid seulement : un
 * versement échoué n'est jamais arrivé), au montant exact du virement.
 */
export async function versementsCarteDeLAnnee(
  db: Pick<SupabaseClient, "from">,
  workspaceId: string,
  annee: string,
): Promise<VersementCarteExport[]> {
  const [de, a] = bornes(annee);
  const { data, error } = await db
    .from("versements_carte")
    .select("payout_id, montant, arrive_le")
    .eq("user_id", workspaceId)
    .eq("livemode", cleReelle())
    .eq("statut", "paid")
    .gte("arrive_le", de)
    .lt("arrive_le", a)
    .order("arrive_le", { ascending: true });
  if (error) throw new Error(`Lecture des versements Stripe : ${error.message}`);
  return (data ?? []).map((v) => ({ payout_id: v.payout_id, montant: Number(v.montant), arrive_le: jourParis(v.arrive_le) }));
}

/**
 * Tout ce qui passe par le compte d'attente des paiements par carte dans
 * l'année, hors règlement des factures : versements en banque, paiements non
 * affectés à une facture, remboursements. Sans les deux derniers, le compte
 * d'attente ne se soldait jamais (revue du 10/12).
 */
export async function mouvementsCarteDeLAnnee(
  db: Pick<SupabaseClient, "from">,
  workspaceId: string,
  annee: string,
): Promise<MouvementOuVersementCarte[]> {
  const [de, a] = bornes(annee);
  const versements = await versementsCarteDeLAnnee(db, workspaceId, annee);
  const { data, error } = await db
    .from("paiements_carte")
    .select("id, invoice_id, montant, frais, net, payout_id, verse_le, paye_le, rembourse_montant, rembourse_le, invoices(id, status, payment_mode, total_ttc, invoice_number, client_company, client_name, client_siren)")
    .eq("user_id", workspaceId)
    .eq("livemode", cleReelle())
    .or(`and(paye_le.gte.${de},paye_le.lt.${a}),and(rembourse_le.gte.${de},rembourse_le.lt.${a})`);
  if (error) throw new Error(`Lecture des paiements par carte : ${error.message}`);
  const lignes = (data ?? []) as unknown as (PaiementLu & { invoices: FactureLue & { invoice_number: string | null; client_company: string | null; client_name: string | null; client_siren: string | null } | null })[];

  // Le paiement principal se juge sur TOUS les paiements de la facture, pas
  // seulement ceux de l'année.
  const ids = [...new Set(lignes.map((l) => l.invoice_id))];
  const tous: PaiementLu[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data: d, error: e } = await db.from("paiements_carte")
      .select("id, invoice_id, montant, frais, net, payout_id, verse_le, paye_le, rembourse_montant, rembourse_le")
      .in("invoice_id", ids.slice(i, i + 200))
      .eq("livemode", cleReelle());
    if (e) throw new Error(`Lecture des paiements par carte : ${e.message}`);
    tous.push(...((d ?? []) as PaiementLu[]));
  }

  // Remboursement déjà représenté par un avoir réglé « par carte » (son
  // règlement passe par le compte d'attente) : pas d'écriture en double.
  const avoirsCarte = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data: av, error: ea } = await db.from("invoices")
      .select("linked_invoice_id")
      .in("linked_invoice_id", ids.slice(i, i + 200))
      .eq("invoice_type", "avoir").eq("status", "paid").eq("payment_mode", "carte");
    if (ea) throw new Error(`Lecture des avoirs : ${ea.message}`);
    for (const a of av ?? []) if (a.linked_invoice_id) avoirsCarte.add(a.linked_invoice_id);
  }

  const dansLAnnee = (iso: string | null) => Boolean(iso && iso >= new Date(de).toISOString() && iso < new Date(a).toISOString());
  const mouvements: MouvementCarteExport[] = [];
  for (const l of lignes) {
    const f = l.invoices;
    if (!f) continue;
    const client = { ref: f.invoice_number ?? "", client_company: f.client_company, client_name: f.client_name, client_siren: f.client_siren };
    const principal = paiementPrincipal(f, tous.filter((p) => p.invoice_id === f.id));
    if (principal?.id !== l.id && dansLAnnee(new Date(l.paye_le).toISOString())) {
      mouvements.push({ nature: "paiement_non_affecte", date: jourParis(l.paye_le), montant: Number(l.montant), frais: l.frais === null ? null : Number(l.frais), ...client });
    }
    if (centimes(l.rembourse_montant) > 0 && !avoirsCarte.has(f.id) && l.rembourse_le && dansLAnnee(new Date(l.rembourse_le).toISOString())) {
      mouvements.push({ nature: "remboursement", date: jourParis(l.rembourse_le), montant: Number(l.rembourse_montant), ...client });
    }
  }
  mouvements.sort((x, y) => x.date.localeCompare(y.date));
  return [...versements, ...mouvements];
}

/**
 * Joint à chaque facture exportée (FEC, Quadra, archive) le paiement par carte
 * qui l'a réglée (paiementPrincipal), pour que le règlement passe par le compte
 * d'attente des paiements par carte, avec les frais et le versement.
 */
export async function joindrePaiementsCarte<T extends { id: string; payment_mode?: string | null; status?: string | null; total_ttc?: number | string | null; invoice_type?: string | null; linked_invoice_id?: string | null }>(
  db: Pick<SupabaseClient, "from">,
  factures: T[],
): Promise<(T & { carte: PaiementCarteExport | null; rembourse_par_carte: boolean })[]> {
  // Avoirs réglés « carte » : leur facture d'origine a-t-elle un remboursement
  // Stripe ? (« carte / paiement en ligne » couvre aussi PayPal, SumUp…)
  const origines = factures.filter((f) => f.invoice_type === "avoir" && f.status === "paid" && f.payment_mode === "carte" && f.linked_invoice_id).map((f) => f.linked_invoice_id as string);
  const rembourseesCarte = new Set<string>();
  for (let i = 0; i < origines.length; i += 200) {
    const { data, error } = await db.from("paiements_carte").select("invoice_id")
      .in("invoice_id", origines.slice(i, i + 200)).eq("livemode", cleReelle()).gt("rembourse_montant", 0);
    if (error) throw new Error(`Lecture des remboursements par carte : ${error.message}`);
    for (const p of data ?? []) rembourseesCarte.add(p.invoice_id);
  }
  const ids = factures.filter((f) => f.payment_mode === "carte").map((f) => f.id);
  const parFacture = new Map<string, PaiementLu[]>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db
      .from("paiements_carte")
      .select("id, invoice_id, montant, frais, net, payout_id, verse_le, paye_le, rembourse_montant, rembourse_le")
      .in("invoice_id", ids.slice(i, i + 200))
      .eq("livemode", cleReelle());
    if (error) throw new Error(`Lecture des paiements par carte : ${error.message}`);
    for (const p of (data ?? []) as PaiementLu[]) parFacture.set(p.invoice_id, [...(parFacture.get(p.invoice_id) ?? []), p]);
  }
  return factures.map((f) => {
    const p = paiementPrincipal(
      { id: f.id, status: f.status ?? "", payment_mode: f.payment_mode ?? null, total_ttc: f.total_ttc ?? null },
      parFacture.get(f.id) ?? [],
    );
    return {
      ...f,
      rembourse_par_carte: Boolean(f.invoice_type === "avoir" && f.status === "paid" && f.payment_mode === "carte" && f.linked_invoice_id && rembourseesCarte.has(f.linked_invoice_id)),
      carte: p ? { frais: p.frais === null ? null : Number(p.frais), net: p.net === null ? null : Number(p.net), payout_id: p.payout_id, verse_le: p.verse_le } : null,
    };
  });
}
