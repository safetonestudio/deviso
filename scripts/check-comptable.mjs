/**
 * Les fautes comptables qui ne lèvent aucune erreur.
 *
 * Pourquoi ce fichier existe. Les défauts trouvés dans la nuit du 07 au
 * 08/09/2026 avaient tous le même profil : le code s'exécute, le fichier
 * s'ouvre, le document s'imprime, et le chiffre est faux. Un export CSV dont
 * chaque ligne est décalée d'une colonne s'ouvre parfaitement dans Excel. Un
 * FEC qui compte les avoirs comme des ventes reste équilibré au débit-crédit,
 * donc le cabinet ne voit rien. Une facture dont les lignes ne sont pas
 * arrondies produit un PDF qui ne s'additionne pas avec lui-même.
 *
 * Rien de tout cela n'est attrapable par une traversée fonctionnelle : il n'y a
 * pas d'échec à observer. On surveille donc la FORME du code, comme le font
 * déjà `check-theme-clair.mjs` et `check-stripe.mjs`, et chaque contrôle porte
 * sa contre-épreuve, un motif fautif fabriqué sur place, dont on vérifie qu'il
 * serait bien détecté. Sans contre-épreuve, un contrôle qui ne trouve jamais
 * rien est indiscernable d'un contrôle cassé.
 *
 * Usage : node scripts/check-comptable.mjs
 */

import { readFileSync } from "node:fs";

let echecs = 0;
const lire = (p) => readFileSync(p, "utf8");

function exige(nom, condition, explication) {
  if (condition) {
    console.log(`  ok   ${nom}`);
  } else {
    echecs++;
    console.error(`✗ ${nom}\n     ${explication}`);
  }
}

function contreEpreuve(nom, detecteur, echantillonFautif) {
  if (detecteur(echantillonFautif)) {
    console.log(`  ·    contre-épreuve : ${nom}`);
  } else {
    echecs++;
    console.error(`✗ contre-épreuve MUETTE : ${nom}\n     le contrôle ne détecte plus la faute qu'il surveille`);
  }
}

console.log("");
console.log("── Exports : le fichier s'ouvre, et il est faux ───────────────");
console.log("");

// ── 1. Séparateur CSV ───────────────────────────────────────────────────────
//
// Les montants sont formatés « 1234,56 ». Joints par une virgule, chaque
// colonne numérique éclatait en deux champs : douze colonnes en produisaient
// seize, et toutes les lignes étaient décalées.
const csvVirgule = (src) => /rows\.map\(\(r\) => r\.join\(","\)\)/.test(src);

// Le CSV des factures est fabriqué par lib/exports-comptables.ts (source
// partagée entre l'espace client et le cockpit cabinet) : c'est là que la
// règle se vérifie, la route ne fait que déléguer.
const nomCsv = (f) => (f.includes("exports-comptables") ? "CSV des factures" : f.split("/").at(-2));
for (const f of [
  "lib/exports-comptables.ts",
  "app/api/export/monthly-recap/route.ts",
]) {
  const src = lire(f);
  exige(
    `${nomCsv(f)}, séparateur compatible avec la virgule décimale`,
    !csvVirgule(src) && /const SEP = ";"/.test(src),
    "les montants sont à la française : joints par une virgule, ils cassent chaque ligne",
  );
  // Le récapitulatif mensuel n'écrit que des noms de mois et des nombres : il
  // n'a pas de fonction d'échappement, et n'en a pas besoin. On n'exige la
  // règle que là où du texte libre entre dans le fichier.
  if (/function esc\(/.test(src)) {
    exige(
      `${nomCsv(f)}, l'échappement couvre le point-virgule`,
      /\/\[;,"/.test(src),
      "un nom de client contenant « ; » casserait la ligne à son tour",
    );
  }
}
contreEpreuve("séparateur CSV", csvVirgule, 'const csv = BOM + [h, ...rows.map((r) => r.join(","))].join("\\r\\n");');

// ── 2. FEC : sens des écritures d'avoir ─────────────────────────────────────
{
  // Les règles d'écriture vivent dans lib/exports-comptables.ts, partagé par
  // l'export du client et celui du cockpit cabinet. Les deux routes doivent y
  // déléguer : une route qui refabriquerait son propre FEC échapperait à ces
  // contrôles.
  exige(
    "FEC et CSV, les routes délèguent à la source partagée",
    /genererFec\(/.test(lire("app/api/export/fec/route.ts")) &&
      /genererCsvFactures\(/.test(lire("app/api/export/invoices-csv/route.ts")) &&
      /genererFec\(/.test(lire("app/api/cabinet/export/route.ts")),
    "un export refabriqué à part divergerait silencieusement de celui que le comptable importe",
  );
  const src = lire("lib/exports-comptables.ts");
  exige(
    "FEC, un avoir s'enregistre en sens inverse",
    /const avoir = estAvoir\(inv\)/.test(src) && /debitSurFacture !== avoir/.test(src),
    "les montants d'un avoir sont positifs (BR-27) : additionnés, ils doublent le CA et la TVA collectée",
  );
  exige(
    "FEC, la date de règlement est la date d'encaissement",
    /paid_at \|\| inv\.updated_at/.test(src),
    "`updated_at` bouge à la moindre modification : une facture rouverte en janvier datait l'écriture de banque hors exercice",
  );
  exige(
    "FEC, le compte auxiliaire est stable d'une facture à l'autre",
    /clientCode\(inv\.client_siren, clientLib\)/.test(src),
    "dérivé de l'index de ligne puis du nom, un même client changeait de code (facture suivante, ou client renommé) : le SIREN d'abord (test:fec le prouve)",
  );
  exige(
    "FEC, les ventes de biens vont au 707",
    /ventesBiens : plan\.ventesServices/.test(src) && /ventesBiens: "707000"/.test(lire("lib/plan-comptes-fec.ts")),
    "tout était imputé en 706 « prestations de services », y compris les livraisons de biens",
  );
}

// ── 3. Arrondi des lignes de facture ────────────────────────────────────────
{
  const src = lire("app/(dashboard)/invoices/new/page.tsx");
  exige(
    "facture, le total d'une ligne est arrondi au centime",
    // Arrondi exact au centime (lib/montants.ts, produitArrondi) depuis le 21/11/2026.
    /updated\.total = (Math\.round\(|produitArrondi\()/.test(src),
    "non arrondi, il rend la somme des lignes différente du total imprimé, et le XML viole BR-CO-10",
  );
  exige(
    "facture, les totaux le sont aussi",
    /const centimes = \(n: number\) => Math\.round/.test(src),
    "l'écran annonçait 45,00 € de TVA là où le PDF en imprimait 44,99",
  );

  const api = lire("app/api/invoices/route.ts");
  exige(
    "facture, le serveur recalcule les totaux au lieu de croire le navigateur",
    /totalHtCalcule/.test(api) && /total_ht: totalHtCalcule/.test(api),
    "`...body` insérait les totaux tels quels : un appel API direct enregistrait une facture de trois lignes à 100 € portant « total HT : 5 € »",
  );
}

// ── 4. Numérotation : aucun repli, et c'est la base qui numérote ────────────
// Depuis le 01/12/2026 le numéro est attribué à l'émission par la base
// (supabase/migrations/20261201b_numero_a_l_emission.sql). Une création qui
// écrit elle-même `invoice_number` réintroduirait le numéro tiré à la création
// du brouillon, donc le trou laissé par sa suppression.
{
  const ecritNumero = (src) => /invoice_number\s*:\s*(?!null)[\w`"']/.test(src);
  for (const f of ["app/api/cron/recurring/route.ts", "app/api/invoices/route.ts", "app/api/invoices/[id]/avoir/route.ts"]) {
    const src = lire(f);
    exige(
      `${f} : pas de numéro choisi par l'application`,
      !/`\$\{new Date\(\)\.getFullYear\(\)\}-REC`/.test(src) && !ecritNumero(src),
      "le numéro naît à l'émission, en base ; écrit à la création, il laisse un trou quand le brouillon est supprimé (art. 242 nonies A du CGI)",
    );
  }
  contreEpreuve("numéro de repli", (s) => /`\$\{new Date\(\)\.getFullYear\(\)\}-REC`/.test(s), "const number = invoiceNumber || `${new Date().getFullYear()}-REC`;");
  contreEpreuve("numéro écrit à la création", ecritNumero, "      invoice_number: number,");
  const lib = lire("lib/numerotation.ts");
  exige("numérotation : l'émission par e-mail passe par officialiser_facture", /officialiser_facture/.test(lib) && /officialiserFacture/.test(lire("app/api/invoices/[id]/send-email/route.ts")),
    "le PDF joint à l'e-mail porterait « brouillon » au lieu du numéro");
}

// ── 5. Avoirs et chiffre d'affaires ─────────────────────────────────────────
// Depuis le 04/12/2026, Accueil et Activité ne calculent plus le CA eux-mêmes :
// ils passent par lignesRecettes (lib/recettes.ts), qui applique le signe.
const retrancheAvoir = (src) => /invoice_type === "avoir" \? -1 : 1/.test(src);
const parLeLivre = (src) => /lignesRecettes\(/.test(src) && /from "@\/lib\/recettes"/.test(src);
exige("livre des recettes, un avoir se retranche du chiffre d'affaires", /signe = f\.invoice_type === "avoir" \? -1 : 1|invoice_type === "avoir" \? -1 : 1/.test(lire("lib/recettes.ts")),
  "ses montants sont positifs : additionnés, une facture annulée affichait le double au lieu de zéro");
for (const [f, quoi] of [
  ["app/api/stats/route.ts", "statistiques"],
  ["app/(dashboard)/dashboard/page.tsx", "tableau de bord"],
  ["app/(dashboard)/stats/page.tsx", "page Activité"],
  ["app/api/export/monthly-recap/route.ts", "récapitulatif mensuel"],
]) {
  const src = lire(f);
  exige(
    `${quoi}, un avoir se retranche du chiffre d'affaires`,
    retrancheAvoir(src) || parLeLivre(src),
    "ses montants sont positifs : additionnés, une facture annulée affichait le double au lieu de zéro",
  );
}
// Contre-épreuve : un calcul maison sans signe ni livre des recettes est vu.
exige("contre-épreuve : un CA additionné sans signe EST détecté", !(retrancheAvoir("s + i.total_ht") || parLeLivre("s + i.total_ht")), "le contrôle laisserait passer une somme brute");

console.log("");
console.log("── Le même document, quatre rendus ────────────────────────────");
console.log("");

// Une route qui délègue sa lecture à lib/facture-rendu.ts (donneesRenduFacture)
// est contrôlée avec ce module : c'est lui qui lit le profil de l'espace et le
// document lié, pour le PDF téléchargé comme pour la feuille affichée.
const avecRendu = (src) =>
  /donneesRenduFacture\(/.test(src) && /from "@\/lib\/facture-rendu"/.test(src)
    ? src + "\n" + lire("lib/facture-rendu.ts")
    : src;

// ── 6. Document lié : numéro ET date, sur tous les chemins ──────────────────
for (const f of [
  "app/api/invoices/[id]/download/route.ts",
  "app/api/invoices/[id]/send-email/route.ts",
]) {
  const src = avecRendu(lire(f));
  exige(
    `${f.split("/").at(-2)}, référence au document lié résolue par la règle partagée`,
    /documentLie\(/.test(src) && /lie\.numero, lie\.date/.test(src),
    "sans la date (BT-26), le validateur officiel ne compte pas la référence : l'avoir est non conforme à BR-FR-CO-05",
  );
}
{
  const src = lire("lib/facturx.ts");
  exige(
    "Factur-X, la date du document lié atteint le XML embarqué",
    /linkedInvoiceDate\?: string \| null/.test(src) && /undefined, undefined, undefined, linkedInvoiceDate/.test(src),
    "le XML transmis à la Plateforme Agréée la portait, celui embarqué dans le PDF non : deux XML pour un même avoir",
  );
}

// ── 7. Un avoir n'est pas une facture à payer ───────────────────────────────
{
  const src = lire("app/api/invoices/[id]/send-email/route.ts");
  exige(
    "courriel, un avoir ne réclame pas de paiement",
    /const estAvoir/.test(src) && /!estAvoir/.test(src),
    "l'objet annonçait « Votre facture », le corps « à régler avant le… », avec bouton de paiement et IBAN, sur un document qui crédite le client",
  );
}

// ── 8. Le motif d'exonération de TVA ────────────────────────────────────────
{
  const franchiseDeduite = (src) => /tva_rate === 0/.test(src) && /293 B/.test(src);
  // Le texte du PDF est composé dans lib/facture-contenu.ts (contenuFacture),
  // que lib/invoice-pdf.tsx ne fait que mettre en page : ce dernier ne doit
  // pas, lui non plus, déduire la franchise du taux.
  for (const f of ["lib/invoice-xml.ts", "lib/facture-contenu.ts"]) {
    const src = lire(f);
    exige(
      `${f}, le motif d'exonération vient de la règle partagée`,
      /motifExoneration/.test(src) && !franchiseDeduite(src),
      "« taux à zéro » valait « franchise en base, art. 293 B » : une livraison intracommunautaire déclarait par écrit un régime qui n'est pas celui du vendeur",
    );
  }
  {
    const src = lire("lib/invoice-pdf.tsx");
    exige(
      "lib/invoice-pdf.tsx, mentions prises dans contenuFacture, sans franchise déduite du taux",
      /contenuFacture/.test(src) && !franchiseDeduite(src),
      "« taux à zéro » valait « franchise en base, art. 293 B » : une livraison intracommunautaire déclarait par écrit un régime qui n'est pas celui du vendeur",
    );
  }
  contreEpreuve(
    "franchise déduite du seul taux",
    franchiseDeduite,
    'const isFranchise = invoice.tva_rate === 0; const t = "TVA non applicable, art. 293 B du CGI";',
  );
}

console.log("");
console.log("── Cloisonnement et secrets ───────────────────────────────────");
console.log("");

// ── 9. Le secret des tâches planifiées ──────────────────────────────────────
{
  const enDur = (src) => /!==\s*`Bearer \$\{process\.env\.CRON_SECRET\}`/.test(src);
  for (const f of [
    "app/api/cron/cleanup-demo/route.ts",
    "app/api/cron/recurring/route.ts",
    "app/api/cron/send-reminders/route.ts",
    "app/api/cron/superpdp-sync/route.ts",
  ]) {
    const src = lire(f);
    exige(
      `${f.split("/").at(-2)}, contrôle par cronAutorise`,
      /cronAutorise\(req\)/.test(src) && !enDur(src),
      "sans la variable d'environnement, le gabarit produisait « Bearer undefined », devinable, donc ouvert",
    );
  }
  contreEpreuve("comparaison de secret en dur", enDur, "if (auth !== `Bearer ${process.env.CRON_SECRET}`) return;");
}

// ── 10. Le profil lu est celui de l'espace ──────────────────────────────────
for (const f of [
  "app/api/invoices/[id]/download/route.ts",
  "app/api/invoices/[id]/send-email/route.ts",
  "app/api/invoices/[id]/payment-link/route.ts",
  "app/api/invoices/[id]/send-reminder/route.ts",
  "app/api/proposals/[id]/remind/route.ts",
  "app/api/export/fec/route.ts",
]) {
  const src = avecRendu(lire(f));
  exige(
    `${f.replace("app/api/", "")}, profil lu sur l'espace, pas sur la personne`,
    /getWorkspaceProfile/.test(src) && !/from\("profiles"\)[\s\S]{0,200}?eq\("id", user\.id\)/.test(src),
    "un collaborateur générait le PDF avec SON IBAN : le client payait sur le mauvais compte",
  );
}

// ── 11. Le tableau de bord ne s'en remet pas à la seule RLS ─────────────────
{
  // Lecture commune Accueil et Activité (04/12/2026) : un seul `.eq` sert les
  // deux tables, il doit être là, et les deux pages doivent passer par elle.
  const src = lire("lib/tableau-de-bord-lecture.ts");
  const pages = ["app/(dashboard)/dashboard/page.tsx", "app/(dashboard)/stats/page.tsx"].map(lire);
  exige(
    "tableau de bord, filtre d'espace explicite en plus de la RLS",
    /\.eq\("user_id", workspaceId\)/.test(src) && /\.eq\("created_by", membreId\)/.test(src) && pages.every((p) => /lireDonneesTb\(supabase, workspaceId,/.test(p)),
    "les deux requêtes s'en remettaient à une policy qui vit ailleurs, et que `supabase/schema.sql` peut réintroduire trop large",
  );
}

// ── 12. Le devis n'est pas modifiable champ par champ sans liste blanche ────
{
  const src = lire("app/api/proposals/[id]/route.ts");
  exige(
    "devis, PATCH filtré par liste blanche",
    /MODIFIABLES/.test(src) && !/\.update\(body\)/.test(src),
    "`approval_status`, `signed_at`, `signer_ip` et `signature_hash` étaient réinscriptibles : la piste d'audit d'une signature ne prouvait plus rien",
  );
}

// ── 13. Une invitation ne vaut que pour l'adresse invitée ───────────────────
{
  const signup = lire("app/api/team/invite-signup/route.ts");
  exige(
    "invitation, l'adresse créée est celle qui a été invitée",
    /EMAIL_MISMATCH/.test(signup),
    "`email_confirm: true` marquait comme vérifiée une adresse qu'on ne possède pas",
  );
  const accept = lire("app/api/team/accept/[token]/route.ts");
  exige(
    "invitation, l'acceptation vérifie l'adresse côté serveur",
    /user\.email[\s\S]{0,120}invite\.email/.test(accept),
    "le contrôle n'existait que dans le navigateur : le jeton seul ouvrait l'espace",
  );
}

// ── 14. Débrancher la Plateforme Agréée est réservé au propriétaire ─────────
{
  const src = lire("app/api/superpdp/disconnect/route.ts");
  exige(
    "Plateforme Agréée, seul le propriétaire peut débrancher",
    /isTeamMember\(user\.id\)/.test(src),
    "`fermerLigne: true` contournait la garde de `ligne-annuaire` : un collaborateur rendait l'entreprise injoignable dans toute la France",
  );
}

// ── 15. Le devis envoyé par courriel pointe vers le devis ───────────────────
{
  const src = lire("app/api/proposals/[id]/send-email/route.ts");
  exige(
    "courriel de devis, le lien est reconstruit côté serveur",
    /proposalShareUrl\(publicBaseUrl/.test(src) && !/const \{ to, shareUrl/.test(src),
    "un `shareUrl` fourni par l'appelant faisait de la route un relais d'hameçonnage signé SPF/DKIM par getdeviso.fr",
  );
  exige(
    "courriel de devis, les valeurs interpolées sont échappées",
    /echapperHtml/.test(src) && /echapperUrl/.test(src),
    "un nom d'entreprise contenant du HTML entrait tel quel dans le message",
  );
}

console.log("");
console.log("── Ce que le produit promet, il le fait ───────────────────────");
console.log("");

// ── 16. La signature d'un devis laisse une trace durable ────────────────────
{
  const src = lire("app/api/public/proposals/[token]/route.ts");
  exige(
    "signature de devis, notification en base, pas seulement un courriel",
    /notifierProprietaire\([\s\S]{0,200}proposal_signed/.test(src),
    "le seul signal était un courriel dans un `catch` vide : un refus de Resend, et le vendeur n'apprenait jamais qu'il avait décroché la mission",
  );
  exige(
    "refus de devis, idem",
    /notifierProprietaire\([\s\S]{0,200}proposal_declined/.test(src),
    "`NotificationBell` affiche `proposal_declined` depuis toujours ; rien n'insérait la ligne",
  );
  exige(
    "signature de devis, le nom du signataire est échappé dans le courriel",
    /echapperHtml\(signerName/.test(src),
    "il vient du formulaire public : interpolé tel quel, il entre comme du HTML dans un message signé par notre domaine",
  );
  exige(
    "signature de devis, l'échec d'envoi est journalisé",
    !/\} catch \{ \/\* non-blocking \*\/ \}/.test(src),
    "un `catch` vide transforme une panne en absence, et une absence ne se diagnostique pas",
  );
}

// ── 17. Aucun code ne prétend rapprocher un paiement par lien ───────────────
{
  const src = lire("app/api/webhooks/stripe/route.ts");
  exige(
    "webhook, plus de branche morte prétendant rapprocher un paiement par lien",
    !/metadata\?\.invoice_id/.test(src),
    "`payment-link` ne crée plus aucune session Stripe : l'argent va directement chez l'utilisateur, ce webhook ne peut par construction rien en voir. Le code laissait croire l'inverse.",
  );

  const ui = lire("app/(dashboard)/invoices/[id]/page.tsx");
  exige(
    "lien de paiement, l'interface dit que le suivi est manuel",
    /Deviso ne voit pas/.test(ui) && /marquer la facture/.test(ui),
    "l'utilisateur copie un lien depuis son logiciel de facturation et suppose que celui-ci suivra le paiement. Le silence coûtait la déclaration d'encaissement (fr:212).",
  );
}

// ── 18. Le suivi du CA URSSAF promis est réellement affiché ───────────────
// Depuis la refonte du 02/11/2026, la promesse (« suivi du CA URSSAF ») est
// tenue par le graphique du CA encaissé mois par mois et la carte de
// prochaine échéance, qui remplacent l'ancien récapitulatif replié.
{
  // Depuis le 04/12/2026 : courbe du CA encaissé depuis le 1er janvier sur
  // l'Accueil, mois par mois sur Activité, échéance URSSAF dans « À venir ».
  const src = lire("app/(dashboard)/dashboard/page.tsx");
  const activite = lire("app/(dashboard)/stats/page.tsx");
  exige(
    "tableau de bord, le CA encaissé et l'échéance URSSAF sont montés",
    /<CourbeCumul/.test(src) && /<MoisCompare/.test(activite) && /Déclarer votre chiffre d'affaires à l'URSSAF/.test(src),
    "la vitrine promet un suivi du CA URSSAF : sans ces deux widgets, la promesse n'est tenue nulle part",
  );
  exige(
    "suivi du CA, daté de l'encaissement, pas de l'émission",
    /f\.paid_at \|\| f\.issue_date/.test(lire("lib/recettes.ts")),
    "on déclare ce qu'on a perçu sur la période : une facture émise en mars et réglée en avril appartient à avril",
  );
  exige(
    "échéance URSSAF, affichée seulement quand elle s'applique",
    /if \(echeancesUrssaf && !isMember\) \{[\s\S]{0,400}echeanceUrssaf\(aujourdhui\)/.test(src),
    "« 30 avril », « 31 juillet » sont les dates du micro-entrepreneur : les montrer à une société serait une information fausse imprimée par l'outil",
  );
  exige(
    "vue du tableau de bord pilotée par le statut de l'entreprise, jamais devinée du régime de TVA",
    /vueTableauDeBord\(/.test(src) && /echeancesUrssaf = vue\.echeanceUrssaf/.test(src) && !/tva_regime === "franchise"/.test(src),
    "un micro assujetti à la TVA déclare toujours son CA à l'URSSAF, une société en franchise ne le fait jamais : la franchise ne dit pas le statut",
  );
  const statut = lire("lib/statut-entreprise.ts");
  exige(
    "statut de l'entreprise, l'échéance URSSAF réservée au micro",
    /echeanceUrssaf: statut === "micro"/.test(statut) && /if \(vue\.echeanceTva && periodiciteTva/.test(src) && /<StatutAPreciser/.test(src),
    "sans statut, le tableau de bord montrerait les dates URSSAF à des entreprises qui n'en ont pas",
  );
}

console.log("");
if (echecs > 0) {
  console.error(`${echecs} contrôle(s) en échec.`);
  process.exit(1);
}
console.log("check:comptable, toutes les régressions surveillées sont absentes.");
