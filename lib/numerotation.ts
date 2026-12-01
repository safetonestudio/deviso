import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Attribuer un numéro de document.
 *
 * Extrait de la route de création de facture parce qu'un second chemin en a
 * désormais besoin, l'avoir. Deux copies de cette règle auraient fini par
 * diverger, et la divergence porterait ici sur une obligation légale :
 * l'article 242 nonies A du CGI impose une numérotation **chronologique,
 * continue et sans doublon**, avoirs compris.
 *
 * ⚠️ Aucun numéro de repli, jamais. La version d'origine écrivait
 * `numData || "YYYY-001"` : quand la séquence échouait, chaque facture du
 * compte recevait le même numéro, en silence. C'est arrivé, la fonction SQL
 * n'était pas exécutable par le rôle `authenticated`, l'appel échouait à tous
 * les coups, et un compte de test a accumulé quinze factures « 2026-001 » sans
 * que rien ne le signale. Un numéro inventé pour éviter une erreur produit une
 * facture irrégulière, ce qui est plus grave que l'échec qu'il masque.
 */
export class NumerotationIndisponible extends Error {}

// Série : les avoirs prennent un numéro de la MÊME série que les factures
// (séquence unique et continue par entreprise) ; seuls les acomptes ont leur
// propre série « AC-AAAA-NNN ». Règle tenue par la base, numeroter_facture().

/**
 * Le numéro d'une facture est attribué À L'ÉMISSION (01/12/2026), plus à la
 * création du brouillon : supprimer un brouillon laissait un trou définitif
 * dans la série.
 *
 * C'est la BASE qui numérote (supabase/migrations/20261201b_numero_a_l_emission.sql) :
 *   - au passage à « envoyée » ou « payée », dans la même transaction (un
 *     échec n'emporte aucun numéro) : rien à faire côté application ;
 *   - avant un envoi par e-mail, dont le PDF joint porte le numéro : c'est
 *     cette fonction. Le brouillon garde alors son numéro même si l'envoi
 *     échoue ; il ne peut plus être supprimé, seulement renvoyé ou annulé.
 *
 * `admin` : client d'administration. La fonction SQL n'est pas ouverte aux
 * utilisateurs ; l'appelant vérifie le droit d'envoyer avant.
 */
export class DocumentLieNonEmis extends Error {}

export async function officialiserFacture(admin: SupabaseClient, invoiceId: string): Promise<string> {
  const { data, error } = await admin.rpc("officialiser_facture", { p_invoice_id: invoiceId });
  if (error && /DOCUMENT_LIE_NON_EMIS/.test(error.message)) {
    throw new DocumentLieNonEmis(MESSAGE_DOCUMENT_LIE_NON_EMIS);
  }
  if (error || !data) {
    console.error("[numerotation] officialiser_facture :", error?.message ?? "aucun numéro renvoyé");
    throw new NumerotationIndisponible(
      "Le numéro n'a pas pu être attribué, rien n'a été envoyé. Réessayez dans un instant."
    );
  }
  return data as string;
}

export const MESSAGE_PAIEMENT_AVANT_EMISSION =
  "Une facture ne peut pas être encaissée avant son émission : corrigez la date d'encaissement.";

/** Erreur de la base à l'émission : paiement daté d'avant la date d'émission. */
export const estPaiementAvantEmission = (message: string | undefined | null) =>
  /PAIEMENT_AVANT_EMISSION/.test(message ?? "");

export const MESSAGE_DOCUMENT_LIE_NON_EMIS =
  "Émettez d'abord la facture d'acompte ou la facture d'origine : son numéro doit figurer sur ce document.";

/** Erreur de la base au passage à « envoyée » / « payée » : document lié non émis. */
export const estDocumentLieNonEmis = (message: string | undefined | null) =>
  /DOCUMENT_LIE_NON_EMIS/.test(message ?? "");
