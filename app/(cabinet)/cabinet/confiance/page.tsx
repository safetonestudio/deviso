import type { Metadata } from "next";
import Link from "next/link";
import { FenetreConfidentialite } from "@/components/cabinet/FenetreConfidentialite";
import { BoutonImprimer } from "@/components/cabinet/BoutonImprimer";
import type { ReactNode } from "react";
import { Lock, KeyRound, ScrollText, FolderDown, Globe, Scale, type LucideIcon } from "lucide-react";

export const metadata: Metadata = { title: "Sécurité et confiance" };

/**
 * Fiche de confiance remise au cabinet (20/11/2026), recommandation de
 * l'étude de marché : les cabinets se méfient des éditeurs (réversibilité,
 * souveraineté, démarchage de leurs clients).
 *
 * Chaque affirmation est vérifiée dans le code ou l'infrastructure le jour de
 * l'écriture, ne rien y ajouter sans l'avoir vérifié :
 * - lecture seule : lib/droits.ts (droitsDe court-circuite le rôle comptable),
 *   gardée par check:comptable-acces et test:comptable ;
 * - rattachement par code à usage unique, retrait par le client : app/api/
 *   cabinet/rejoindre, components/ComptableAcces.tsx ;
 * - journal : lib/cabinet-journal.ts ;
 * - hébergement : projet Supabase en région eu-central-2 (Zurich), fonctions
 *   Vercel en fra1 (Francfort, vercel.json).
 */
export default function CabinetConfiance() {
  // Six engagements en grille de deux colonnes, chacun avec son icône (11/12/2026 :
  // six cadres identiques empilés au centre de l'écran, décalés des autres pages).
  const engagements: { icone: LucideIcon; titre: string; texte: ReactNode }[] = [
    {
      icone: Lock,
      titre: "Lecture seule, garantie par le serveur",
      texte: (
        <>
          Vous consultez les factures, la TVA et les anomalies de vos clients. Vous ne pouvez rien créer, modifier,
          envoyer ni supprimer : la règle est appliquée par le serveur à chaque demande, pas seulement masquée à
          l&apos;écran. Le seul message possible est un signalement, que votre client lit et clôt lui-même.
        </>
      ),
    },
    {
      icone: KeyRound,
      titre: "Votre client décide",
      texte: (
        <>
          L&apos;accès ne s&apos;ouvre que lorsque votre client saisit le code que vous lui avez transmis, à usage
          unique. Il voit le nom de votre cabinet dans ses paramètres et peut retirer l&apos;accès à tout moment.
          L&apos;accès est gratuit pour vous comme pour lui, sans siège facturé.
        </>
      ),
    },
    {
      icone: ScrollText,
      titre: "Tout est tracé",
      texte: (
        <>
          Chaque consultation de dossier et chaque export sont enregistrés avec leur date dans votre{" "}
          <Link href="/cabinet/journal" className="text-indigo-400 hover:text-indigo-300">journal des accès</Link>.
        </>
      ),
    },
    {
      icone: FolderDown,
      titre: "Vos données restent récupérables",
      texte: (
        <>
          Vous exportez à tout moment le FEC (avec ou sans les PDF des factures) ou la liste des factures en CSV,
          pour un dossier ou tout le portefeuille. Votre client exporte de son côté son FEC depuis son espace.
          Aucun format propriétaire n&apos;est nécessaire pour reprendre l&apos;historique ailleurs.
        </>
      ),
    },
    {
      icone: Globe,
      titre: "Hébergement en Europe",
      texte: (
        <>
          La base de données est hébergée à Zurich (Suisse, pays reconnu par la Commission européenne comme
          offrant une protection adéquate des données) ; l&apos;application tourne à Francfort. Les échanges sont
          chiffrés. Les factures électroniques transitent par une plateforme agréée par l&apos;administration
          fiscale, comprise dans l&apos;abonnement de votre client.
        </>
      ),
    },
    {
      icone: Scale,
      titre: "Deviso ne vend pas de comptabilité",
      texte: (
        <>
          Deviso est un outil de gestion pour indépendants et petites entreprises. Il ne propose aucune mission
          comptable et ne démarche pas vos clients pour en vendre une. Votre client reste le vôtre.
        </>
      ),
    },
  ];

  return (
    <div className="w-full max-w-5xl">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="titre-page">Sécurité et confiance</h1>
          <p className="sous-titre-page">Ce que vous pouvez faire dans les dossiers de vos clients, et ce que Deviso garantit.</p>
        </div>
        <BoutonImprimer />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {engagements.map(({ icone: Icone, titre, texte }) => (
          <section key={titre} className="carte p-5 flex gap-4 break-inside-avoid">
            <span className="puce-icone shrink-0 w-9 h-9 rounded-lg flex items-center justify-center" aria-hidden="true">
              <Icone size={17} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] text-ink font-semibold mb-1.5">{titre}</h2>
              <p className="text-sm text-gray-300 leading-relaxed">{texte}</p>
            </div>
          </section>
        ))}
      </div>

      <p className="mt-5 text-[13px] text-gray-400">
        La liste des sous-traitants et la durée de conservation des données figurent dans la{" "}
        <FenetreConfidentialite />.
        Une question : support@getdeviso.fr.
      </p>
    </div>
  );
}
