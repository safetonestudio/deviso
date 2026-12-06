import { ventilationTva, tauxLigne } from "./tva";
/**
 * Génère le XML CII (Cross Industry Invoice) au profil **EN 16931 (Comfort)**
 *, le profil exigé par la réforme française de la facturation électronique.
 *
 * ⚠️ Le profil BASIC utilisé jusqu'au 13/07/2026 n'est PAS couvert par les
 * validateurs de la réforme (« Aucun validateur trouvé pour ce format »).
 * Voir docs/facturx/ecart-basic-vers-en16931.md pour l'analyse complète.
 *
 * Conformité vérifiée contre le validateur officiel :
 *   POST https://api.superpdp.tech/v1.beta/validation_reports
 */
import type { Invoice } from "@/types";
import {
  toSiren,
  parseAddress,
  resolveVatNumber,
  electronicAddress,
  isB2CInvoice,
} from "./facturx-helpers";
import type { PaymentInfo } from "./invoice-pdf";
import { resolveAddress } from "@/lib/address";
import { motifExoneration } from "@/lib/exoneration";
import { cadreFacturation } from "@/lib/cadre-facturation";
import { codePaiementFacture } from "@/lib/reference-paiement";

function xmlDate(dateStr: string): string {
  return dateStr.replace(/-/g, "");
}

function xmlAmount(n: number): string {
  return n.toFixed(2);
}

function esc(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Codes unités UN/ECE Rec. 20 attendus par EN 16931. C62 = unité par défaut. */
function unitCode(unit: string | null | undefined): string {
  switch ((unit ?? "").toLowerCase().trim()) {
    case "heure":
    case "heures":
    case "h":
      return "HUR";
    case "jour":
    case "jours":
      return "DAY";
    case "mois":
      return "MON";
    case "km":
      return "KMT";
    case "kg":
      return "KGM";
    case "m2":
    case "m²":
      return "MTK";
    case "m":
    case "mètre":
    case "metre":
      return "MTR";
    default:
      return "C62";
  }
}

/**
 * Mentions légales françaises obligatoires en notes structurées (BR-FR-05).
 * Elles doivent figurer dans le XML, pas seulement dans le PDF lisible.
 */
const LEGAL_NOTES: { code: string; content: string }[] = [
  {
    code: "PMT",
    content:
      "Indemnite forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 EUR (art. L441-10 du Code de commerce)",
  },
  {
    code: "PMD",
    content:
      "Penalites de retard : 3 fois le taux d'interet legal en vigueur, exigibles des le lendemain de la date d'echeance",
  },
  { code: "AAB", content: "Aucun escompte accorde pour paiement anticipe" },
];

/**
 * Adresse postale structurée (BG-5 / BG-8). Ordre XSD strict.
 *
 * On lit d'abord les colonnes séparées, saisies dans le formulaire. Le découpage
 * du texte libre ne sert plus que de repli pour les documents créés avant leur
 * introduction : deviner un code postal par expression régulière produisait des
 * factures non conformes sans qu'aucun contrôle ne le signale.
 */
function postalAddress(
  parts: { street?: string | null; postcode?: string | null; city?: string | null; country?: string | null },
  raw: string | null | undefined
): string {
  const a = resolveAddress(parts, raw);
  return [
    "<ram:PostalTradeAddress>",
    a.postcode ? `<ram:PostcodeCode>${esc(a.postcode)}</ram:PostcodeCode>` : "",
    a.street ? `<ram:LineOne>${esc(a.street)}</ram:LineOne>` : "",
    a.city ? `<ram:CityName>${esc(a.city)}</ram:CityName>` : "",
    `<ram:CountryID>${esc(a.country || "FR")}</ram:CountryID>`,
    "</ram:PostalTradeAddress>",
  ].join("");
}

/**
 * Une adresse électronique de facturation, séparée en schéma et valeur.
 *
 * Le code écrivait `schemeID="0225"` en dur et ne retirait que le préfixe
 * `0225:`. Tant que le destinataire est français, les deux coïncident : `0225`
 * est le schéma de l'annuaire français, et l'adresse s'y réduit au SIREN.
 *
 * Hors de France, non. Une entreprise belge s'adresse en `0208:` (numéro
 * d'entreprise belge), une allemande autrement. L'ancien code aurait écrit le
 * préfixe étranger *à l'intérieur* de la valeur, sous un schéma français -
 * un identifiant qui ne désigne personne.
 *
 * Et surtout : sans adresse du tout, il n'écrivait rien. Le validateur
 * officiel l'a signalé le 01/09/2026 sur une facture à un client belge -
 * « BR-FR-12/BT-49 : Le BT-49 est obligatoire. Valeur actuelle : BT-49="" ».
 * Toute facture à un client étranger était donc non conforme, et le chemin
 * B2BInt venait précisément d'être rendu accessible par le sélecteur de pays.
 */
function decouperAdresse(
  adresse: string | null | undefined,
  repli: string | null
): { scheme: string; valeur: string } {
  const brute = adresse?.trim();
  if (brute) {
    const sep = brute.indexOf(":");
    // Un schéma d'annuaire est un code numérique à quatre chiffres (0225,
    // 0208, 0009…). Deux-points sans ce motif = un identifiant qui en contient
    // un, pas un préfixe : on ne le découpe pas.
    if (sep > 0 && /^\d{4}$/.test(brute.slice(0, sep))) {
      return { scheme: brute.slice(0, sep), valeur: brute.slice(sep + 1) };
    }
    return { scheme: "0225", valeur: brute };
  }
  return { scheme: "0225", valeur: repli ?? "" };
}

export function generateFacturXml(
  invoice: Invoice,
  linkedInvoiceNumber?: string | null,
  paymentInfo?: PaymentInfo,
  // Adresse électronique réellement enregistrée par Super PDP pour le vendeur
  // (superpdp_connections.directory_address, ex. "0225:315143296_57701").
  //
  // Pourquoi ne pas se contenter de dériver le SIREN comme pour n'importe quel
  // tiers : en production, une entreprise n'a qu'un SIREN et les deux
  // approches coïncident. Mais l'annuaire autorise des adresses composées
  // (SIREN_SUFFIXE, SIREN_SIRET...) pour l'organisation interne d'une
  // entreprise, et le bac à sable de Super PDP en dépend structurellement :
  // ses deux sociétés fictives partagent le même SIREN 315143296, distinguées
  // uniquement par ce suffixe. Sans cet override, `electronicAddress()`
  // renvoie un SIREN nu identique pour les deux et Super PDP refuse
  // l'émission (« L'entreprise liée à cette session ne correspond pas au
  // vendeur de la facture »), vérifié le 29/08/2026. On préfère de toute
  // façon la valeur que Super PDP nous a lui-même communiquée à sa propre
  // re-dérivation : c'est la source de vérité.
  sellerDirectoryAddress?: string | null,
  // Numéro d'entreprise enregistré par Super PDP pour le vendeur
  // (superpdp_connections.company_number), qui alimente l'identifiant légal
  // BT-30. **En production ce numéro EST le SIREN**, leur schéma est alors
  // `fr_siren`, si bien que cet override ne change rien au document émis par
  // un vrai client ; il le rend seulement plus juste, en préférant ce que la
  // Plateforme Agréée connaît de nous à ce que l'utilisateur a saisi dans son
  // profil. C'est en bac à sable que l'écart se voit : le numéro y est fictif
  // (000000002 pour Burger Queen) alors que le SIREN du profil est réel, et
  // leur vérification de session compare précisément ces deux valeurs.
  sellerLegalNumber?: string | null,
  // Adresse d'acheminement du destinataire, **résolue par l'appelant** -
  // idéalement lue dans l'Annuaire (`GET /french_directory/entries`), voir
  // lib/superpdp-annuaire.ts. Absente, on retombe sur le champ saisi puis sur
  // le SIREN nu : ce repli reste correct pour la majorité des entreprises, et
  // sert aussi aux PDF Factur-X générés hors de tout raccordement, où aucun
  // appel d'annuaire n'est possible.
  buyerDirectoryAddress?: string | null,
  /**
   * Date d'émission du document référencé (BT-26), au format AAAA-MM-JJ.
   *
   * Facultative pour une facture de solde qui renvoie à son acompte,
   * **obligatoire pour un avoir**. BR-FR-CO-05 : « Si le type de facture (BT-3)
   * est un avoir (261, 381, 396, 502, 503), alors au moins une référence à une
   * facture antérieure (BT-25) **avec sa date (BT-26)** doit être présente. »
   *
   * Une référence sans date n'est pas comptée du tout : le validateur officiel
   * répondait « Références entête trouvées : 0 » sur un document qui en portait
   * pourtant bien une. En dernier paramètre, et non inséré au milieu, parce que
   * tous les paramètres voisins sont des `string | null`, un décalage
   * positionnel y passerait la vérification de types sans être vu.
   */
  linkedInvoiceDate?: string | null,
  /**
   * Dépôt sur Chorus Pro (factures aux administrations) : la structure
   * publique destinataire y est identifiée par son SIRET (14 chiffres, schéma
   * ICD 0009), pas par son SIREN. Absent, le document reste celui de la
   * Plateforme Agréée (SIREN, schéma 0002). Objet et non chaîne, pour qu'un
   * décalage positionnel ne passe pas la vérification de types.
   */
  chorus?: { siretDestinataire: string } | null
): string {
  /**
   * BT-8, quand la TVA devient exigible.
   *
   * ⚠️ Ce code était **inversé**. Il ne sortait que si `payment_on_debit` était
   * vrai, et il valait alors `72`, « paid to date », l'exigibilité au
   * PAIEMENT. Or `payment_on_debit` veut dire l'exact contraire : « TVA
   * acquittée sur les débits (art. 1693 bis CGI) », c'est-à-dire exigible dès
   * la facture. Le document déclarait donc le régime opposé à celui coché, et
   * dans le cas courant, les encaissements, valeur par défaut chez les
   * freelances, il ne déclarait rien du tout.
   *
   * BT-8 : « The code shall distinguish between the following entries of
   * UNTDID 2005 : Invoice document issue date - Delivery date, actual - Paid to
   * date ». En CII (`DueDateTypeCode`) ces trois entrées sont `5`, `29` et
   * `72`.
   *
   *   - débits            → 5  (date de facture)
   *   - encaissements     → 72 (date de paiement)  ← le défaut français
   *   - livraison de biens → 29, non émis ici : Deviso ne connaît pas la date
   *     de livraison, et l'inventer serait pire que se taire.
   *
   * C'est cette donnée qui commande le calendrier d'e-reporting des paiements
   * (flux 10.2) : se tromper de code, c'est déclarer au mauvais moment.
   */
  const dueDateTypeCode = invoice.payment_on_debit ? "5" : "72";

  const issueDate = xmlDate(invoice.issue_date);
  const dueDate = invoice.due_date ? xmlDate(invoice.due_date) : null;
  const tvaAmount = xmlAmount(invoice.total_ttc - invoice.total_ht);
  const ventil = ventilationTva(invoice.items, invoice.tva_rate);

  // Catégorie TVA (BT-118) et motif d'exonération (BT-120).
  //
  // Ils étaient déduits du seul taux : zéro valait « franchise en base,
  // art. 293 B ». Une livraison intracommunautaire partait donc annoncée à
  // l'administration comme une opération de micro-entrepreneur non assujetti.
  // La règle vit désormais dans lib/exoneration.ts, partagée avec le PDF -
  // deux copies auraient divergé, et la divergence portait ici sur une
  // qualification fiscale.
  const exo = motifExoneration(invoice);
  // Régime du vendeur lu au taux EFFECTIF, comme le PDF (lib/facture-contenu.ts) :
  // une facture « à 0 % » dont toutes les lignes portent 20 % n'est pas une
  // franchise, et son n° de TVA doit figurer (BR-S-02).
  const tauxRegime = ventil.multiTaux
    ? (ventil.groupes.find((g) => g.taux > 0)?.taux ?? 0)
    : (ventil.groupes[0]?.taux ?? invoice.tva_rate);
  const exoRegime = Number(tauxRegime) === Number(invoice.tva_rate) ? exo : motifExoneration({ ...invoice, tva_rate: tauxRegime });
  const isFranchise = exoRegime.categorie === "E" && /293 B/.test(exoRegime.mention);

  // Catégorie et taux PAR TAUX EFFECTIF (01/12/2026, D3 et F3). Ils étaient
  // pris au taux de la facture : une facture « à 10 % » dont toutes les lignes
  // portent 5,5 % déclarait 10 % sur une TVA calculée à 5,5 % (BR-CO-17), et une
  // ligne à 0 % au milieu de lignes à 20 % partait en catégorie « S » à taux
  // nul, que la norme rejette (BR-S-05), sans motif d'exonération. La TVA est
  // calculée ligne par ligne au taux de la ligne : le document déclare donc ce
  // même taux, et un groupe à 0 % reçoit la qualification que lib/exoneration.ts
  // donnerait à une facture entière à ce taux (même vendeur, même client).
  const exoDuTaux = (taux: number) =>
    Number(taux) === Number(invoice.tva_rate) ? exo : motifExoneration({ ...invoice, tva_rate: taux });
  const raisonDe = (e: { mention: string }) =>
    e.mention ? `<ram:ExemptionReason>${esc(e.mention)}</ram:ExemptionReason>` : "";
  const tauxUnique = ventil.groupes[0]?.taux ?? invoice.tva_rate;
  const exoUnique = exoDuTaux(tauxUnique);

  // Identifiants dérivés : SIREN 9 chiffres depuis le SIRET, TVA calculée si absente.
  // Identifiant légal du vendeur (BT-30). Le numéro communiqué par Super PDP
  // prime sur le SIREN du profil : c'est celui auquel leur vérification de
  // session compare la facture. En production les deux coïncident (schéma
  // `fr_siren`), donc `toSiren()` reste le repli naturel, notamment pour les
  // PDF Factur-X générés hors de tout raccordement.
  const sellerLegalId = sellerLegalNumber?.trim() || toSiren(invoice.seller_siren);
  // À distinguer du précédent : le BT-32 ci-dessous est un identifiant
  // **fiscal**, servi en repli du n° de TVA sous le régime de franchise. Il doit
  // rester le vrai SIREN de l'entreprise, jamais le numéro interne attribué par
  // la Plateforme Agréée, lequel n'a aucune valeur devant l'administration.
  const sellerSiren = toSiren(invoice.seller_siren);
  const buyerSiren = toSiren(invoice.client_siren);
  const sellerVat = resolveVatNumber(invoice.seller_tva_number, invoice.seller_siren, isFranchise);
  // "0225:XXXX" → "XXXX" : superpdp_connections.directory_address est stockée
  // au format Peppol complet (Scheme ID inclus), mais le XML ne veut que le
  // Participant ID, le Scheme ID étant déjà porté par schemeID="0225".
  const sellerAdresse = decouperAdresse(
    sellerDirectoryAddress,
    electronicAddress(invoice.seller_siren)
  );
  const sellerEas = sellerAdresse.valeur;
  // Côté acheteur, même raisonnement que côté vendeur : si le client a déclaré
  // une adresse d'annuaire composée (SIREN_SIRET pour tel établissement,
  // SIREN_SUFFIXE pour tel service), c'est elle qui achemine, la dériver de son
  // SIREN enverrait la facture au siège au lieu du service destinataire, quand
  // ça ne la fait pas refuser franchement. Vide, on retombe sur le SIREN nu, ce
  // qui reste correct pour la grande majorité des entreprises (un SIREN, une
  // adresse).
  const buyerAdresse = decouperAdresse(
    buyerDirectoryAddress?.trim() || invoice.client_directory_address?.trim() || null,
    electronicAddress(invoice.client_siren)
  );
  const buyerEas = buyerAdresse.valeur;

  // B2C (client particulier, sans SIREN) : le document ne s'achemine à
  // personne, un particulier n'a pas de Plateforme Agréée, mais Super PDP a
  // quand même besoin de le détecter pour en extraire les données d'e-reporting
  // (page "E-reporting" de leur documentation, vérifié le 29/08/2026). Deux
  // méthodes de détection documentées, indépendantes : la note BAR/B2C
  // ci-dessous, et/ou une adresse électronique de scheme "EM" (email) au lieu
  // de "0225" (SIREN). On pose les deux : la note ne dépend pas de la présence
  // d'un email, l'adresse EM est un signal redondant quand l'email existe.
  const isB2C = isB2CInvoice(invoice);
  // Le BT-49 (adresse de facturation électronique de l'acheteur) est obligatoire
  // (règle française BR-FR-12). Une seule occurrence est autorisée (CII-SR-460),
  // donc on choisit UNE source, dans l'ordre : adresse d'annuaire/SIREN si on en
  // a une, sinon l'e-mail (schemeID "EM"). Ce repli e-mail vaut aussi pour les
  // ventes internationales (B2BInt) : hors de France, le client n'a pas
  // d'adresse d'annuaire, et un BT-49 vide fait échouer la validation, alors
  // qu'un BT-49 rempli avec l'e-mail passe (vérifié au validateur le 25/09/2026).
  const emailComm = invoice.client_email
    ? `<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(invoice.client_email)}</ram:URIID></ram:URIUniversalCommunication>`
    : "";
  const buyerElectronicAddress = isB2C
    ? emailComm
    : buyerEas
      ? `<ram:URIUniversalCommunication><ram:URIID schemeID="${esc(buyerAdresse.scheme)}">${esc(buyerEas)}</ram:URIID></ram:URIUniversalCommunication>`
      : emailComm;

  const lines = invoice.items
    .map(
      (item, idx) => `
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument><ram:LineID>${idx + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct><ram:Name>${esc(item.description)}</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${xmlAmount(item.unit_price)}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${unitCode(item.unit)}">${item.quantity}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode>${ventil.multiTaux ? "" : raisonDe(exoUnique)}<ram:CategoryCode>${exoDuTaux(tauxLigne(item, invoice.tva_rate)).categorie}</ram:CategoryCode><ram:RateApplicablePercent>${tauxLigne(item, invoice.tva_rate)}</ram:RateApplicablePercent></ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${xmlAmount(item.total)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`
    )
    .join("");

  // Notes : mentions légales obligatoires + marqueur B2C + note libre de l'utilisateur
  const notes = [
    ...LEGAL_NOTES.map(
      (n) => `<ram:IncludedNote><ram:Content>${esc(n.content)}</ram:Content><ram:SubjectCode>${n.code}</ram:SubjectCode></ram:IncludedNote>`
    ),
    // BT-21/BT-22 = BAR/B2C : c'est ainsi que Super PDP détecte une facture
    // B2C pour en extraire les données d'e-reporting sans tenter de
    // l'acheminer vers une Plateforme Agréée inexistante côté particulier.
    isB2C ? `<ram:IncludedNote><ram:Content>B2C</ram:Content><ram:SubjectCode>BAR</ram:SubjectCode></ram:IncludedNote>` : "",
    invoice.notes ? `<ram:IncludedNote><ram:Content>${esc(invoice.notes)}</ram:Content></ram:IncludedNote>` : "",
  ].join("\n    ");

  // Moyens de paiement structurés (BG-16) : virement SEPA si IBAN renseigné
  const useBank =
    paymentInfo && (paymentInfo.method === "bank" || paymentInfo.method === "both") && paymentInfo.bankIban;
  const paymentMeans = useBank
    ? `<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>30</ram:TypeCode><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${esc(
        (paymentInfo?.bankIban ?? "").replace(/\s/g, "")
      )}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>`
    : "";

  // Code de paiement ISO 11649 (BT-83), seulement si le virement est proposé.
  const codePaiement = useBank ? codePaiementFacture(invoice) : null;

  const paymentTerms =
    dueDate || invoice.payment_terms
      ? `<ram:SpecifiedTradePaymentTerms>${
          invoice.payment_terms ? `<ram:Description>${esc(invoice.payment_terms)}</ram:Description>` : ""
        }${
          dueDate
            ? `<ram:DueDateDateTime><udt:DateTimeString format="102">${dueDate}</udt:DateTimeString></ram:DueDateDateTime>`
            : ""
        }</ram:SpecifiedTradePaymentTerms>`
      : "";

  // Référence au document antérieur (BG-3), se place APRÈS les totaux en CII.
  // Deux usages : l'acompte d'une facture de solde, et la facture qu'un avoir
  // annule. La date (BT-26) est ce qui rend la référence opposable pour un
  // avoir, sans elle, BR-FR-CO-05 la compte pour rien.
  const dateDocLie = linkedInvoiceDate?.slice(0, 10).replace(/-/g, "") || null;
  const referencedDoc = linkedInvoiceNumber
    ? `<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${esc(linkedInvoiceNumber)}</ram:IssuerAssignedID>${
        dateDocLie
          ? `<ram:FormattedIssueDateTime><qdt:DateTimeString format="102">${dateDocLie}</qdt:DateTimeString></ram:FormattedIssueDateTime>`
          : ""
      }</ram:InvoiceReferencedDocument>`
    : "";

  // BT-23, cadre de facturation. Était `B1` (bien) en dur pour toutes les
  // factures : les prestations de services ressortaient en `TLB1` dans
  // l'e-reporting au lieu de `TPS1`. Règle et sources : lib/cadre-facturation.ts.
  // « Renvoie à l'acompte » se lit sur ce que ce document écrit vraiment
  // (la référence BT-25 ci-dessus), pas sur une intention. Une facture déjà
  // payée garde le chiffre 1 : S2 exige un net à payer nul (BR-FR-CO-09).
  const cadre = cadreFacturation({
    categorie: invoice.operation_category,
    typeFacture: invoice.invoice_type,
    typeCode: invoice.type_code,
    renvoieAcompte: invoice.invoice_type === "solde" && Boolean(referencedDoc),
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <rsm:ExchangedDocumentContext>
    <ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>${cadre}</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter>
    <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${esc(invoice.invoice_number)}</ram:ID>
    <ram:TypeCode>${invoice.type_code || "380"}</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">${issueDate}</udt:DateTimeString></ram:IssueDateTime>
    ${notes}
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>${lines}
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>${esc(invoice.seller_company || invoice.seller_name || "")}</ram:Name>
        ${sellerLegalId ? `<ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${esc(sellerLegalId)}</ram:ID></ram:SpecifiedLegalOrganization>` : ""}
        ${postalAddress(
          { street: invoice.seller_street, postcode: invoice.seller_postcode, city: invoice.seller_city, country: invoice.seller_country },
          invoice.seller_address
        )}
        ${sellerEas ? `<ram:URIUniversalCommunication><ram:URIID schemeID="${esc(sellerAdresse.scheme)}">${esc(sellerEas)}</ram:URIID></ram:URIUniversalCommunication>` : ""}
        ${
          sellerVat.value
            ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${esc(sellerVat.value)}</ram:ID></ram:SpecifiedTaxRegistration>`
            : // Franchise en base : BR-E-02 exige tout de même un identifiant fiscal
              // vendeur. À défaut de n° de TVA, on fournit BT-32 (schemeID "FC") = SIREN.
              sellerSiren
              ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">${esc(sellerSiren)}</ram:ID></ram:SpecifiedTaxRegistration>`
              : ""
        }
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>${esc(invoice.client_company || invoice.client_name || "")}</ram:Name>
        ${chorus
          ? `<ram:SpecifiedLegalOrganization><ram:ID schemeID="0009">${esc(chorus.siretDestinataire)}</ram:ID></ram:SpecifiedLegalOrganization>`
          : buyerSiren ? `<ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${esc(buyerSiren)}</ram:ID></ram:SpecifiedLegalOrganization>` : ""}
        ${postalAddress(
          { street: invoice.client_street, postcode: invoice.client_postcode, city: invoice.client_city, country: invoice.client_country },
          invoice.client_address
        )}
        ${buyerElectronicAddress}
        ${invoice.client_vat_number ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${esc(invoice.client_vat_number)}</ram:ID></ram:SpecifiedTaxRegistration>` : ""}
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery><ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime><udt:DateTimeString format="102">${issueDate}</udt:DateTimeString></ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent></ram:ApplicableHeaderTradeDelivery>
    <ram:ApplicableHeaderTradeSettlement>
      ${codePaiement ? `<ram:PaymentReference>${esc(codePaiement.replace(/\s/g, ""))}</ram:PaymentReference>` : ""}
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      ${paymentMeans}
      ${ventil.multiTaux ? ventil.groupes.map((g) => `<ram:ApplicableTradeTax><ram:CalculatedAmount>${xmlAmount(g.montant_tva)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>${raisonDe(exoDuTaux(g.taux))}<ram:BasisAmount>${xmlAmount(g.base_ht)}</ram:BasisAmount><ram:CategoryCode>${exoDuTaux(g.taux).categorie}</ram:CategoryCode><ram:DueDateTypeCode>${dueDateTypeCode}</ram:DueDateTypeCode><ram:RateApplicablePercent>${g.taux}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`).join("") : `<ram:ApplicableTradeTax><ram:CalculatedAmount>${tvaAmount}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>${raisonDe(exoUnique)}<ram:BasisAmount>${xmlAmount(invoice.total_ht)}</ram:BasisAmount><ram:CategoryCode>${exoUnique.categorie}</ram:CategoryCode><ram:DueDateTypeCode>${dueDateTypeCode}</ram:DueDateTypeCode><ram:RateApplicablePercent>${tauxUnique}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`}
      ${paymentTerms}
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>${xmlAmount(invoice.total_ht)}</ram:LineTotalAmount><ram:TaxBasisTotalAmount>${xmlAmount(invoice.total_ht)}</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">${tvaAmount}</ram:TaxTotalAmount><ram:GrandTotalAmount>${xmlAmount(invoice.total_ttc)}</ram:GrandTotalAmount><ram:DuePayableAmount>${xmlAmount(invoice.total_ttc)}</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>
      ${referencedDoc}
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`.replace(/^\s*\n/gm, "");
}
