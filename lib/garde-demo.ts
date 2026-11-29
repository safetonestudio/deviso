import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Aucun compte de démonstration ne déclenche d'effet dans le monde réel.
 *
 * Pourquoi ce fichier existe. La règle était déjà écrite, et elle était juste -
 * dans `lib/stripe-guard.ts` : « tout fichier qui écrit dans Stripe passe par
 * ici », avec un script qui refuse tout nouveau point d'écriture qui
 * l'oublierait. Elle n'avait simplement jamais été étendue aux DEUX AUTRES
 * intégrations qui agissent chez des tiers, et l'audit du 08/09/2026 a montré
 * ce que cela coûtait :
 *
 *   - **Courriel.** Aucune des routes d'envoi ne vérifiait le mode
 *     démonstration. Un visiteur ouvrait la démo depuis la page d'accueil -
 *     sans compte, sans adresse vérifiée, en un clic, ouvrait une facture du
 *     jeu de données fictif, remplaçait l'adresse du client par celle de son
 *     choix, et faisait partir un message depuis `noreply@getdeviso.fr`, avec
 *     pièce jointe, au nom d'une entreprise inventée. Dix par heure et par IP.
 *     Ce n'est pas seulement un abus possible : ce sont les plaintes pour
 *     courrier indésirable qui atterrissent sur la réputation d'expédition du
 *     domaine, donc sur la délivrabilité des factures de tous les clients qui
 *     paient.
 *
 *   - **Chorus Pro.** La route de dépôt n'a aucun contrôle, et PISTE y est en
 *     production. Le jeu de démonstration contient précisément ce qu'il faut :
 *     une facture B2G de 3 120 € adressée à la « Mairie de Saint-Cloud », SIREN
 *     d'une commune réelle. Un visiteur pouvait donc déposer une facture
 *     entièrement fictive à une collectivité, sous le compte AIFE de Deviso.
 *
 *   - **Plateforme Agréée.** Le raccordement OAuth n'était pas gardé non plus.
 *
 * Le point commun de ces trois cas : l'effet sort de la base de données et
 * n'est plus rattrapable par la purge des comptes de démonstration au bout de
 * deux heures. C'est le seul critère qui compte ici, pas la gravité supposée,
 * pas la difficulté d'exploitation.
 */
export async function estCompteDemo(userId: string): Promise<boolean> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("profiles")
    .select("is_demo")
    .eq("id", userId)
    .maybeSingle();
  return Boolean(data?.is_demo);
}

/**
 * Vrai si l'utilisateur est un compte de démonstration OU s'il travaille dans
 * l'espace d'un compte de démonstration (membre ou comptable rattaché).
 *
 * Pourquoi `estCompteDemo` ne suffit pas pour les envois (revue du 29/11/2026).
 * Il regarde la ligne de l'utilisateur connecté, pas celle de l'espace. Or un
 * visiteur de la démo pouvait se fabriquer un VRAI compte membre : invitation
 * depuis la démo (le lien est renvoyé en clair), inscription sur invitation,
 * acceptation. Ce membre n'est pas `is_demo`, il passait donc le garde et
 * envoyait de vrais courriels depuis getdeviso.fr, à l'adresse de son choix,
 * au nom d'une entreprise inventée, sans limite, et survivait à la purge.
 *
 * Une erreur de lecture LÈVE : répondre « pas une démo » ferait partir un
 * envoi réel, répondre « démo » ferait croire à un envoi réussi qui n'a pas eu
 * lieu. L'appelant renvoie alors une erreur, ce qui est honnête.
 */
export async function estEspaceDemo(
  userId: string,
  admin: Pick<ReturnType<typeof createAdminClient>, "from"> = createAdminClient()
): Promise<boolean> {
  const { data: soi, error: e1 } = await admin
    .from("profiles")
    .select("is_demo")
    .eq("id", userId)
    .maybeSingle();
  if (e1) throw new Error(`Garde démo : lecture du profil impossible (${e1.message})`);
  if (soi?.is_demo) return true;

  const { data: liens, error: e2 } = await admin
    .from("team_members")
    .select("owner_id, role")
    .eq("member_id", userId)
    .eq("status", "active");
  if (e2) throw new Error(`Garde démo : lecture des appartenances impossible (${e2.message})`);
  // Un rattachement `comptable` ne compte pas, comme dans `getWorkspaceUserId` :
  // le comptable n'agit jamais dans le dossier de son client, et un vrai cabinet
  // rattaché par erreur à une démo verrait sinon SES PROPRES envois simulés.
  const proprietaires = (liens ?? [])
    .filter((l: { role: string | null }) => l.role !== "comptable")
    .map((l: { owner_id: string | null }) => l.owner_id)
    .filter(Boolean) as string[];
  if (proprietaires.length === 0) return false;

  const { data: demos, error: e3 } = await admin
    .from("profiles")
    .select("id")
    .in("id", proprietaires)
    .eq("is_demo", true);
  if (e3) throw new Error(`Garde démo : lecture des espaces impossible (${e3.message})`);
  return (demos ?? []).length > 0;
}

/**
 * Une invitation émise par un compte de démonstration ne peut faire entrer
 * qu'un autre compte de démonstration (la suite de tests rattache des démos
 * entre elles). Jamais un vrai compte : c'était la porte d'entrée décrite
 * au-dessus d'`estEspaceDemo`, et aussi un contournement de la fermeture des
 * inscriptions pendant la bêta.
 *
 * `accepteurId` null = inscription sur invitation : le compte à créer serait
 * forcément réel, donc refusé si l'invitation vient d'une démo.
 */
export async function invitationDemoRefusee(
  proprietaireId: string,
  accepteurId: string | null,
  admin: Pick<ReturnType<typeof createAdminClient>, "from"> = createAdminClient()
): Promise<boolean> {
  const ids = accepteurId ? [proprietaireId, accepteurId] : [proprietaireId];
  const { data, error } = await admin.from("profiles").select("id, is_demo").in("id", ids);
  if (error) throw new Error(`Garde démo : lecture des profils impossible (${error.message})`);
  const demo = new Map((data ?? []).map((p: { id: string; is_demo: boolean | null }) => [p.id, Boolean(p.is_demo)]));
  if (!demo.get(proprietaireId)) return false;
  return accepteurId ? !demo.get(accepteurId) : true;
}

/** Abonnements et paiements. */
export const MESSAGE_DEMO =
  "Les abonnements ne sont pas disponibles en mode démonstration. Créez un compte pour souscrire.";

/** Tout envoi de courriel vers l'extérieur. */
export const MESSAGE_DEMO_ENVOI =
  "L'envoi d'e-mails est désactivé en mode démonstration : les messages partiraient réellement, " +
  "depuis notre domaine, à l'adresse indiquée. Créez un compte pour envoyer vos documents.";

/** Dépôt chez un tiers : Chorus Pro, Plateforme Agréée. */
export const MESSAGE_DEMO_TIERS =
  "Cette action dépose un document chez un organisme tiers, en production. " +
  "Elle est désactivée en mode démonstration, créez un compte pour l'utiliser.";
