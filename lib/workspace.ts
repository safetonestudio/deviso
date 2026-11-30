import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Retourne l'ID du workspace (owner) pour un utilisateur donné.
 * Si l'utilisateur est membre d'une équipe, retourne l'ID du propriétaire.
 * Sinon retourne l'ID de l'utilisateur lui-même.
 *
 * Mémoïsé par `cache()` (29/11/2026) : pendant UN rendu serveur, le gabarit
 * `(dashboard)/layout.tsx` et la page posaient chacun la même question à la
 * base. React ne mémoïse que dans l'arbre des Server Components d'une même
 * requête ; dans une route API, un cron ou un script, l'appel passe tel quel,
 * sans cache, comme avant.
 */
export const getWorkspaceUserId = cache(async function getWorkspaceUserId(
  userId: string
): Promise<string> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("team_members")
    .select("owner_id, role")
    .eq("member_id", userId)
    .eq("status", "active");
  // Une ERREUR de lecture n'est pas « aucune appartenance ». Retomber en silence
  // sur `userId` ferait créer les documents d'un membre sous SON propre espace -
  // numéro tiré d'une autre séquence, doublon de numérotation, facture invisible
  // pour l'entreprise. On refuse plutôt que de deviner.
  if (error) {
    throw new Error(`Résolution de l'espace de travail impossible : ${error.message}`);
  }
  // Un comptable peut être rattaché à plusieurs clients, et ses lignes ne
  // résolvent JAMAIS vers un dossier client : il travaille depuis son cockpit
  // cabinet, pas en se connectant dans le compte de chaque client. Seule une
  // vraie appartenance d'équipe (role != comptable) résout vers le propriétaire.
  const membreEquipe = (data ?? []).find((m) => m.role !== "comptable");
  return membreEquipe?.owner_id ?? userId;
});

/**
 * Retourne true si l'utilisateur est un membre d'équipe (pas le owner).
 */
export async function isTeamMember(userId: string): Promise<boolean> {
  const workspaceId = await getWorkspaceUserId(userId);
  return workspaceId !== userId;
}

/**
 * Lit le profil du propriétaire d'un espace de travail.
 *
 * Passe obligatoirement par le client d'administration. La table `profiles`
 * reste volontairement en RLS par utilisateur : sa ligne contient l'IBAN, les
 * identifiants Chorus Pro et les références Stripe, et la RLS ne sait pas
 * restreindre par colonne. Un membre d'équipe ne doit donc jamais la lire
 * directement, mais les routes ont besoin du plan et des coordonnées de
 * l'entreprise pour fonctionner. C'est ce détour qui concilie les deux.
 *
 * Sans lui, un collaborateur recevait un 403 « plan insuffisant » parce que la
 * lecture du profil renvoyait zéro ligne.
 */
export async function getWorkspaceProfile<T = Record<string, unknown>>(
  workspaceId: string,
  columns: string
): Promise<T | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("profiles")
    .select(columns)
    .eq("id", workspaceId)
    .maybeSingle();
  return (data as T) ?? null;
}
