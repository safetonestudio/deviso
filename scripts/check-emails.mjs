#!/usr/bin/env node
/**
 * Contrôle statique des emails destinés aux clients.
 *
 * Deux défauts trouvés par Selim en regardant sa boîte de réception, qu'aucune
 * assertion HTTP ne pouvait voir :
 *
 *  1. Les relances partaient au nom de « Deviso » alors que le devis initial
 *     partait au nom du prestataire. Le client recevait donc un rappel de
 *     paiement d'une société inconnue, ça ressemble à de l'hameçonnage et ça
 *     abîme la crédibilité de l'émetteur.
 *
 *  2. Les corps de message étaient écrits sans accents : « en attente de
 *     reglement », « Montant du », « deja effectue ». Dans un email commercial
 *     français, ça fait immédiatement amateur, voire spam.
 *
 * Usage : node scripts/check-emails.mjs
 */

import { readFileSync } from "node:fs";
import { globSync } from "node:fs";

// lib/relances.ts : les relances clients du cron send-reminders, extraites le
// 20/11/2026 pour que la veille quotidienne rejoue la même sélection. Elles
// partent chez le client, la règle les suit.
const GABARITS_HORS_ROUTE = ["lib/relances.ts"];
const fichiers = [...globSync("app/api/**/*.ts"), ...GABARITS_HORS_ROUTE];
// `envoyerCourriel` (lib/resend.ts) compte aussi : jusqu'au 01/12/2026 seul
// `resend.emails.send` l'était, et les relances, envois de devis et de factures,
// qui passent tous par envoyerCourriel, échappaient au contrôle.
const envoie = (f, src) =>
  src.includes("resend.emails.send") || src.includes("envoyerCourriel(") || GABARITS_HORS_ROUTE.includes(f.replace(/\\/g, "/"));
let echecs = 0;

// ── 1. Expéditeur ────────────────────────────────────────────────────────────
// Seuls les messages réellement émis par Deviso peuvent porter son nom :
// l'invitation d'un collaborateur et la demande de validation interne.
//
// Le critère est le DESTINATAIRE, pas le contenu : un message adressé au
// prestataire lui-même est bien envoyé par Deviso, et signer du nom de sa
// propre entreprise n'aurait aucun sens. Un message adressé à SON client, si.
const NOM_DEVISO_LEGITIME = [
  "app/api/team/route.ts",
  // « Votre devis vient d'être signé / refusé » : destinataire = le
  // propriétaire du devis. Ce fichier passait jusqu'ici sans être vu, non
  // parce qu'il respectait la règle mais parce que l'adresse transitait par
  // une variable (`fromAddress`) que ce contrôle ne suivait pas. La variable
  // a disparu, le contrôle voit enfin le fichier, et l'exemption est écrite.
  "app/api/public/proposals/[token]/route.ts",
  // Vus depuis que envoyerCourriel compte (01/12/2026) ; destinataire = un
  // utilisateur de Deviso, jamais le client d'un prestataire :
  "app/api/cron/pointage-paiements/route.ts", // le titulaire : « ces factures sont-elles payées ? »
  "app/api/cron/resume-cabinet/route.ts", // le cabinet comptable : son résumé
  "app/api/team/comptable/route.ts", // l'expert-comptable invité dans l'espace
  "app/api/webhooks/stripe/route.ts", // l'abonné : son abonnement Deviso
];

for (const f of fichiers) {
  const src = readFileSync(f, "utf8");
  if (!envoie(f, src)) continue;
  const chemin = f.replace(/\\/g, "/");
  if (NOM_DEVISO_LEGITIME.some((l) => chemin.endsWith(l))) continue;

  // L'adresse en clair, OU la constante partagée de lib/expediteur.ts : le
  // regroupement de l'adresse ne doit pas rendre ce contrôle aveugle.
  if (/from:\s*("Deviso <|EXPEDITEUR_DEVISO\b)/.test(src)) {
    console.error(
      `✗ ${chemin}, envoi au nom de « Deviso » : le client doit reconnaître son prestataire`
    );
    echecs++;
  }
}

// ── 2. Accents ───────────────────────────────────────────────────────────────
// Mots français courants dans ces messages, écrits sans accent.
const SANS_ACCENT = [
  ["deja", "déjà"], ["repondu", "répondu"], ["effectue", "effectué"],
  ["reglement", "règlement"], ["Envoye", "Envoyé"], ["Montant du<", "Montant dû<"],
  ["echeance", "échéance"], ["penalites", "pénalités"], ["creer", "créer"],
  ["refuse ", "refusé "], ["signe ", "signé "], ["traite.", "traité."],
];

for (const f of fichiers) {
  const src = readFileSync(f, "utf8");
  if (!envoie(f, src)) continue;

  src.split("\n").forEach((ligne, i) => {
    const t = ligne.trim();
    // On ignore les commentaires : ils ne partent pas chez le client.
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
    for (const [faux, juste] of SANS_ACCENT) {
      // Bornes de mot : sans elles, « Envoye » matchait l'identifiant
      // `emailEnvoye`, qui ne part evidemment pas chez le client.
      const esc = faux.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const motif = new RegExp(
        (/^\w/.test(faux) ? "\\b" : "") + esc + (/\w$/.test(faux) ? "\\b" : "")
      );
      if (motif.test(ligne)) {
        console.error(
          `✗ ${f.replace(/\\/g, "/")}:${i + 1}, « ${faux} » sans accent, attendu « ${juste} »`
        );
        echecs++;
        return;
      }
    }
  });
}

// ── 3. Le pied de page « via Deviso » doit être conditionnel ────────────────
// Décision du 12/08 : badge visible uniquement pour les inscrits sans essai.
// L'essai de 14 jours donne la formule complète, badge retiré compris, c'est
// ce que la grille tarifaire annonce. Un pied de page écrit en dur réintroduit
// la marque chez un client payant, exactement ce qu'on vient de corriger.
for (const f of fichiers) {
  const src = readFileSync(f, "utf8");
  if (!envoie(f, src)) continue;
  const chemin = f.replace(/\\/g, "/");
  if (NOM_DEVISO_LEGITIME.some((l) => chemin.endsWith(l))) continue;

  // Un lien vers getdeviso.fr en dur dans le HTML, hors du helper.
  const enDur = src
    .split("\n")
    .some((l) => /href="https:\/\/getdeviso\.fr"/.test(l) && !l.includes("piedDePageMarque"));
  if (enDur) {
    console.error(
      `✗ ${chemin}, pied de page « via Deviso » écrit en dur : il apparaîtra chez les abonnés. Utiliser piedDePageMarque().`
    );
    echecs++;
  }
}

if (echecs === 0) {
  console.log("✓ Emails clients, expéditeur au nom du prestataire, textes accentués, marque conditionnelle");
}
process.exit(echecs > 0 ? 1 : 0);
