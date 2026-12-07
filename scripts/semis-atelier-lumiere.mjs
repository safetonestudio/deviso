/**
 * Jeu de donnees du compte de test du bac a sable (23/11/2026).
 *
 * « Atelier Lumière », photographe-videaste, EI au reel assujettie a la TVA,
 * rattache au cabinet de demonstration (team_members, role comptable). Sert a
 * juger l'interface, rien d'autre. Avant ce script, ses donnees etaient une
 * annee d'activite factice semee a la main, plus les restes de dizaines de
 * passages de tests (factures « REFUS-E2E », brouillons, transmissions au bac
 * a sable) : aucune ligne ne portait sa nature (bien / prestation).
 *
 * Ce que fait le script, et rien d'autre :
 *   - verifie l'identite du compte (identifiant, adresse, raison sociale) et
 *     refuse tout autre compte ;
 *   - efface SES factures, devis, offres du catalogue, factures recurrentes et
 *     compteurs de numerotation (en base seulement : AUCUN appel a la
 *     Plateforme Agreee, les factures deja transmises au bac a sable n'ont
 *     aucune portee fiscale) ;
 *   - ne touche PAS : profil, raccordement Super PDP, factures recues, achats a
 *     l'etranger, contacts, rattachement au cabinet ;
 *   - resseme un catalogue de 12 offres avec leur nature (dont deux ventes de
 *     biens : tirages d'art et album), une annee de factures (novembre 2025 a
 *     aujourd'hui, environ trois par mois, prestations, biens et mixtes), six
 *     devis, et remet les compteurs au niveau de ce qui est ecrit.
 *
 * La nature de chaque facture est DEDUITE de ses lignes par la regle unique de
 * l'application (lib/nature-operation.ts), et ses totaux viennent de
 * lib/tva.ts : memes calculs que la route de creation.
 *
 * Depuis le 07/12/2026, le jeu est calcule par lib/demo-comptes.ts (douze mois
 * glissants, brouillon sans numero, devis non expires), le meme code que le
 * bouton « Remettre a neuf » de /admin. Ce script n'en est que l'entree en ligne
 * de commande.
 *
 * Usage : node scripts/semis-atelier-lumiere.mjs [--essai]   (lit .env.local ;
 *         --essai calcule et affiche sans rien ecrire)
 */
import { createClient } from "@supabase/supabase-js";
import { secret } from "./e2e/lib.mjs";
import { remettreAtelierLumiere } from "../lib/demo-comptes.ts";

const admin = createClient(secret("NEXT_PUBLIC_SUPABASE_URL"), secret("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { autoRefreshToken: false, persistSession: false },
});
const essai = process.argv.includes("--essai");
const r = await remettreAtelierLumiere(admin, new Date(), { essai });
console.log(`${essai ? "Essai, rien n'est ecrit : " : ""}${r.factures} factures (${r.premiere} a ${r.derniere}, ${r.enRetard} en retard), ${r.devis} devis, ${r.offres} offres.`);
