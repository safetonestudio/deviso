import { NextRequest, NextResponse } from "next/server";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { BETA, STATUT_BETA } from "@/lib/beta";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getWorkspaceUserId } from "@/lib/workspace";
import { exigerTitulaire, ROLE_COMPTABLE } from "@/lib/droits";
import { envoyerCourriel } from "@/lib/resend";
import { inviteEmailHtml } from "@/lib/emails/invite";
import { EXPEDITEUR_DEVISO } from "@/lib/expediteur";
import { appUrl } from "@/lib/public-url";

// GET /api/team, liste les membres de l'équipe du workspace
// Pour un membre invité, retourne les membres de l'owner (pas le sien propre).
export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  // Résoudre l'owner du workspace (pour les membres, c'est l'owner ; pour l'owner, c'est lui-même)
  const admin = createAdminClient();
  const workspaceOwnerId = await getWorkspaceUserId(user.id);

  // Vérifier le plan de l'owner du workspace (pas du membre lui-même)
  const { data: ownerProfile } = await admin
    .from("profiles")
    .select("plan")
    .eq("id", workspaceOwnerId)
    .single();

  if (ownerProfile?.plan !== "pro") return NextResponse.json({ error: "PLAN_REQUIRED" }, { status: 403 });

  const { data: members } = await admin
    .from("team_members")
    .select("id, email, role, status, invited_at, accepted_at, member_id, permissions")
    .eq("owner_id", workspaceOwnerId)
    // Le comptable a sa propre section (acces dedie), il ne figure pas dans
    // la liste des membres d'equipe ni dans les sieges.
    .neq("role", ROLE_COMPTABLE)
    .order("invited_at", { ascending: false });

  return NextResponse.json({ members: members ?? [] });
}

// POST /api/team, inviter un membre (Pro only)
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  // Gérer l'équipe (inviter) est réservé au titulaire.
  const refusT = exigerTitulaire(user.id, await getWorkspaceUserId(user.id));
  if (refusT) return refusT;

  const { data: profile } = await supabase
    .from("profiles")
    .select("plan, full_name, company_name, subscription_status")
    .eq("id", user.id)
    .single();

  if (profile?.plan !== "pro") return NextResponse.json({ error: "PLAN_REQUIRED" }, { status: 403 });
  const corpsRequete = await lireCorps(req);
  if (!corpsRequete) return corpsInvalide();
  const { email } = corpsRequete;
  if (!email || !email.includes("@")) {
    return NextResponse.json({ error: "Email invalide" }, { status: 400 });
  }
  if (email.toLowerCase() === user.email?.toLowerCase()) {
    return NextResponse.json({ error: "Tu ne peux pas t'inviter toi-même" }, { status: 400 });
  }

  const admin = createAdminClient();

  // Vérifier si ce membre existe déjà (re-invitation)
  const { data: existing } = await admin
    .from("team_members")
    .select("id, status")
    .eq("owner_id", user.id)
    .eq("email", email.toLowerCase())
    .maybeSingle();

  // Limite de 10 sièges pour l'offre Pro (uniquement pour les nouveaux membres)
  if (!existing) {
    const { count: seatCount } = await admin
      .from("team_members")
      .select("*", { count: "exact", head: true })
      .eq("owner_id", user.id)
      .neq("role", ROLE_COMPTABLE);

    if ((seatCount ?? 0) >= 10) {
      return NextResponse.json({ error: "SEAT_LIMIT_REACHED" }, { status: 403 });
    }

    // Bêta (lib/beta.ts) : pas d'abonnement Stripe, donc aucun siège facturé.
    // Sans cette limite, un espace en bêta inviterait des collaborateurs sans
    // fin, gratuitement (synchroniserSieges ne fait rien sans abonnement).
    // 3 utilisateurs, titulaire compris, comme la formule Pro ; l'expert-
    // comptable n'est pas compté.
    if (profile?.subscription_status === STATUT_BETA && (seatCount ?? 0) >= BETA.utilisateursMax - 1) {
      return NextResponse.json(
        {
          error: "BETA_LIMITE_EQUIPE",
          message: `Pendant la bêta, un espace compte ${BETA.utilisateursMax} utilisateurs au plus, vous compris. Retirez un collaborateur ou une invitation pour en ajouter un autre.`,
        },
        { status: 403 }
      );
    }
  }

  // Un membre DÉJÀ actif ne se ré-invite pas : le repasser en « pending » lui
  // ferait perdre l'accès (getWorkspaceUserId filtre status=active) tout en
  // laissant son siège facturé jusqu'à une autre opération d'équipe. Pour le
  // retirer, on utilise la suppression, qui réaligne les sièges.
  if (existing && existing.status === "active") {
    return NextResponse.json(
      { error: "MEMBRE_DEJA_ACTIF", message: "Cette personne fait déjà partie de votre équipe." },
      { status: 409 }
    );
  }

  let inviteToken: string;

  if (existing) {
    // Régénérer le token si déjà existant
    const { data: updated } = await admin
      .from("team_members")
      .update({ status: "pending", invite_token: crypto.randomUUID(), accepted_at: null })
      .eq("id", existing.id)
      .select("invite_token")
      .single();
    inviteToken = updated?.invite_token;
  } else {
    const { data: inserted } = await admin
      .from("team_members")
      .insert({ owner_id: user.id, email: email.toLowerCase() })
      .select("invite_token")
      .single();
    inviteToken = inserted?.invite_token;
  }

  if (!inviteToken) return NextResponse.json({ error: "Erreur lors de la création de l'invitation" }, { status: 500 });

  const baseUrl = appUrl();
  const inviteUrl = `${baseUrl}/join/${inviteToken}`;

  // Les comptes de démonstration utilisent un domaine fictif : tenter de leur
  // écrire produit un rejet dur qui dégrade la réputation d'envoi du domaine
  // pour tous les vrais clients.
  const estFictif = email.toLowerCase().endsWith("@deviso.internal");

  // Le filtre `@deviso.internal` empêche d'INVITER un compte de démonstration,
  // pas d'en envoyer une invitation vers l'extérieur : les comptes de
  // démonstration ont le plan Pro, donc accès aux invitations d'équipe. Un
  // visiteur pouvait donc faire partir un courriel « X vous invite » vers
  // l'adresse de son choix. `envoyerCourriel` court-circuite l'envoi réel pour
  // ces comptes, voir lib/resend.ts.
  if (!estFictif) {
    await envoyerCourriel(user.id, {
      from: EXPEDITEUR_DEVISO,
      to: email,
      subject: `${profile?.company_name || profile?.full_name || "Quelqu'un"} t'invite sur Deviso`,
      html: inviteEmailHtml(profile?.full_name ?? "", profile?.company_name ?? "", inviteUrl),
    });
  }

  // Le lien est renvoyé pour que le propriétaire puisse le transmettre lui-même :
  // la remise d'un email n'est jamais garantie, et une invitation perdue en
  // indésirables bloque un collaborateur sans que personne ne comprenne pourquoi.
  return NextResponse.json({ success: true, inviteUrl, emailEnvoye: !estFictif });
}
