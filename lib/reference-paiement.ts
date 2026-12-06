/**
 * Code de paiement d'une facture : une référence de créancier ISO 11649 (« RF »)
 * calculée depuis le numéro de facture, jamais stockée.
 *
 * Le client la recopie dans le motif de son virement : la banque et le cabinet
 * comptable relient alors le virement à la facture sans ambiguïté. La clé (les
 * deux chiffres après « RF ») détecte une faute de frappe.
 */

/** Corps de la référence : numéro en majuscules, caractères non alphanumériques retirés. */
function corps(numero: string): string {
  return numero.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Lettres converties (A=10 à Z=35), chiffres inchangés. */
function enChiffres(s: string): string {
  let out = "";
  for (const c of s) {
    out += c >= "A" && c <= "Z" ? String(c.charCodeAt(0) - 55) : c;
  }
  return out;
}

/** Reste modulo 97 d'une longue suite de chiffres, calculé par morceaux. */
function mod97(chiffres: string): number {
  let reste = 0;
  for (let i = 0; i < chiffres.length; i += 7) {
    reste = Number(`${reste}${chiffres.slice(i, i + 7)}`) % 97;
  }
  return reste;
}

/** Référence compacte « RFkk<corps> », ou null si le corps est vide ou dépasse 21 caractères. */
export function referencePaiement(numero: string): string | null {
  const c = corps(numero);
  if (!c || c.length > 21) return null;
  const cle = 98 - mod97(enChiffres(`${c}RF00`));
  return `RF${String(cle).padStart(2, "0")}${c}`;
}

/** Groupes de 4 caractères séparés par une espace (« RF18 5390 0754 7034 »). */
export function formaterReference(ref: string): string {
  return ref.replace(/\s/g, "").replace(/(.{4})/g, "$1 ").trim();
}

/** Vrai si la référence respecte la structure ISO 11649 et que sa clé est juste. */
export function referenceValide(ref: string): boolean {
  const r = ref.replace(/\s/g, "").toUpperCase();
  if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(r)) return false;
  return mod97(enChiffres(r.slice(4) + r.slice(0, 4))) === 1;
}

/**
 * Date d'émission (AAAA-MM-JJ) à partir de laquelle le code apparaît. Une
 * facture émise avant ne change jamais de contenu : les PDF sont re-rendus à
 * chaque téléchargement, donc une facture déjà envoyée ne doit pas se
 * modifier après coup.
 */
export const DEBUT_CODE_PAIEMENT = "2026-12-08";

/**
 * Code de paiement formaté d'une facture, ou null : pas de numéro (brouillon),
 * émise avant le début, ou avoir (rien à payer).
 */
export function codePaiementFacture(invoice: {
  invoice_number?: string | null;
  issue_date?: string | null;
  type_code?: string | null;
  invoice_type?: string | null;
}): string | null {
  if (!invoice.invoice_number) return null;
  if (!invoice.issue_date || invoice.issue_date.slice(0, 10) < DEBUT_CODE_PAIEMENT) return null;
  if (invoice.type_code === "381" || invoice.invoice_type === "avoir") return null;
  const ref = referencePaiement(invoice.invoice_number);
  return ref ? formaterReference(ref) : null;
}
