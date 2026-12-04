import { redirect } from "next/navigation";
import { estAdmin } from "@/lib/admin";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceUserId } from "@/lib/workspace";
import { droitsDe, ROLE_COMPTABLE, PLANS_ACCES_COMPTABLE } from "@/lib/droits";
import { PAGES_COMPTABLE } from "@/lib/navigation";
import { DashboardThemeProvider, ThemeToggleIcone } from "@/components/DashboardTheme";
import { policesApp } from "@/app/polices-app";
import { MobileNav } from "@/components/MobileNav";
import { SidebarNav } from "@/components/SidebarNav";
import { NotificationBell } from "@/components/NotificationBell";
import { SessionGuard } from "@/components/SessionGuard";
import { SignOutButton } from "@/components/SignOutButton";
import { DemoBanner } from "@/components/DemoSession";
import { SuperPdpSync } from "@/components/SuperPdpSync";
import { Sparkles } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { estCabinet } from "@/lib/cabinet-acces";
import { SupportButton } from "@/components/SupportButton";
import { PlanProvider } from "@/components/PlanContext";
import Script from "next/script";
import { EcranEssaiTermine, BandeauEssaiTermine } from "@/components/EssaiTermine";
import { STATUT_ESSAI_TERMINE } from "@/lib/fin-essai";
import { EcranFinBeta, BandeauFinBeta, MessageActivationBeta, EcranSansInvitation } from "@/components/FinBeta";
import { compteSansInvitation } from "@/lib/beta-acces";
import { activerParAdresse } from "@/lib/beta-candidatures";
import { STATUT_BETA_TERMINEE, BETA_OUVERTE, LIEN_CANDIDATURE } from "@/lib/beta";
import { Suspense } from "react";

// Pages inaccessibles aux membres invités
const MEMBER_RESTRICTED_PATHS = ["/billing", "/paiements", "/stats", "/crm"];

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  // Détection du rôle (owner vs membre invité) + plan workspace
  const headersList = await headers();
  const pathname = headersList.get("x-pathname") || "";
  const workspaceUserId = await getWorkspaceUserId(user.id);
  const isMember = workspaceUserId !== user.id;
  const droits = await droitsDe(user.id, workspaceUserId);

  const [{ data: profile }, { data: workspacePlan }, { data: raccordement }] = await Promise.all([
    supabase.from("profiles").select("full_name, company_name, is_demo, subscription_status, stripe_customer_id, beta_debut, created_at").eq("id", user.id).single(),
    // Le plan est lu sur la ligne du PROPRIÉTAIRE de l'espace. profiles est en
    // RLS « auth.uid() = id » : un invité ne peut pas lire cette ligne avec son
    // propre client, la lecture reviendrait vide et le plan retomberait sur
    // "free", suspendant à tort tout membre d'un espace pourtant payant. On passe
    // donc par le client d'administration, comme getWorkspaceProfile.
    createAdminClient().from("profiles").select("plan").eq("id", workspaceUserId).maybeSingle(),
    // Le raccordement à la plateforme agréée vit dans une table sans politique
    // RLS (elle contient un jeton d'un an) : lecture par la clé de service.
    // On ne lit que le statut, jamais le jeton.
    createAdminClient()
      .from("superpdp_connections")
      .select("session_status")
      .eq("user_id", workspaceUserId)
      .maybeSingle(),
  ]);

  // On ne monte le déclencheur de synchronisation que pour les espaces
  // réellement raccordés : sinon chaque chargement de page ferait un
  // aller-retour inutile pour la quasi-totalité des comptes.
  const synchroniserPdp = raccordement?.session_status === "verified";

  // NOTE : "free" n'est plus un plan commercialisé (supprimé le 30/06/2026).
  // C'est l'état transitoire d'un compte sans abonnement (avant souscription,
  // ou après expiration), les gates Solo/Pro s'appliquent alors partout.
  const plan = workspacePlan?.plan ?? "free";

  // Role de l'invite : un expert-comptable (lecture seule) a un perimetre
  // d'acces distinct d'un membre d'equipe, et reste ouvert des Solo. Le
  // titulaire n'est jamais un invite, on n'interroge donc que pour un membre.
  let isComptable = false;
  if (isMember) {
    const { data: membre } = await createAdminClient()
      .from("team_members")
      .select("role")
      .eq("owner_id", workspaceUserId)
      .eq("member_id", user.id)
      .eq("status", "active")
      .maybeSingle();
    isComptable = membre?.role === ROLE_COMPTABLE;
  }

  // Un compte qui agit comme cabinet (dossiers suivis ou codes en attente) et
  // ne facture pas lui-meme arrive sur son espace cabinet : ni l'interface du
  // micro-entrepreneur, ni son onboarding de facturation, ni une page Activité
  // vide qui lui proposerait de « passer Solo ». Un comptable qui
  // facture aussi via Deviso garde son tableau de bord.
  if (!isMember && (pathname === "/dashboard" || pathname === "/stats" || pathname.startsWith("/onboarding"))) {
    const adminCabinet = createAdminClient();
    if (await estCabinet(adminCabinet, user.id)) {
      const { count } = await adminCabinet
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id);
      if (!count) redirect("/cabinet");
    }
  }

  // Bêta (lib/beta-acces.ts) : un compte ouvert sans invitation, en
  // contournant la page d'inscription, ne voit que l'appel à candidater.
  // Ni démarrage, ni création. Bêta fermée : jamais vrai.
  const sansInvitation =
    !isMember &&
    !profile?.is_demo &&
    !estAdmin(user.email) &&
    (await compteSansInvitation(createAdminClient(), user.id, { plan, ...profile })) &&
    !(await estCabinet(createAdminClient(), user.id));

  // Accepté mais arrivé sans son lien (confirmation d'adresse ouverte ailleurs) :
  // son adresse confirmée suffit à ouvrir sa bêta (lib/beta-candidatures.ts).
  if (sansInvitation && user.email && user.email_confirmed_at) {
    const r = await activerParAdresse(user.id, user.email);
    if (r?.ok) redirect(r.typeAcces === "cabinet" ? "/cabinet?beta=cabinet" : "/dashboard?beta=active");
  }

  // Redirect new owners to onboarding if they haven't set their company name yet
  // Team members (collaborators) are exempt, they use the owner's company profile
  if (!sansInvitation && !profile?.company_name && !pathname.startsWith("/onboarding") && !isMember) {
    redirect("/onboarding");
  }

  // Périmètre d'accès des invités.
  if (isMember) {
    if (isComptable) {
      // Le comptable n'accède qu'à sa liste blanche (PAGES_COMPTABLE), en
      // lecture seule. Tout autre chemin le ramène au tableau de bord.
      const autorise = [...PAGES_COMPTABLE].some(
        (p) => pathname === p || pathname.startsWith(p + "/"),
      );
      if (pathname && !autorise) redirect("/dashboard");
    } else if (MEMBER_RESTRICTED_PATHS.some((p) => pathname.startsWith(p))) {
      redirect("/dashboard");
    }
  }

  /**
   * Le multi-utilisateurs est une fonction du plan Pro : un collaborateur
   * n'accède à un espace que tant que cet espace est Pro.
   *
   * Ce contrôle est un filet, pas le mécanisme principal. Quand un
   * propriétaire redescend en Solo, la route de changement de formule retire
   * elle-même les collaborateurs, après confirmation explicite. Mais cette
   * purge peut échouer, et elle n'est pas la seule façon pour un espace de
   * cesser d'être Pro : un impayé suffit. Sans ce contrôle, l'espace garderait
   * son équipe entière sans que personne ne la paie, et le seul écran capable
   * de la gérer serait devenu inaccessible au propriétaire.
   *
   * On ne supprime rien ici : si l'espace redevient Pro, les collaborateurs
   * retrouvent leur accès tel quel.
   */
  // Le multi-utilisateurs (membres d'équipe) est une fonction Pro. L'accès
  // expert-comptable, lui, est ouvert dès Solo : PLANS_ACCES_COMPTABLE est la
  // source partagée avec la route d'invitation, pour qu'inviter un comptable en
  // Solo et le suspendre à l'entrée ne puissent plus se contredire.
  const planAutorise = isComptable
    ? (PLANS_ACCES_COMPTABLE as readonly string[]).includes(plan)
    : plan === "pro";
  if (isMember && !planAutorise) {
    return (
      <div className="min-h-screen bg-ds-bg flex items-center justify-center px-4">
        <div className="max-w-md text-center">
          <h1 className="text-xl font-semibold text-ink mb-3">
            Cet espace n&apos;est plus partagé
          </h1>
          <p className="text-gray-400 text-sm leading-relaxed">
            {isComptable ? (
              <>
                L&apos;espace de travail auquel tu étais rattaché n&apos;est plus sur une
                formule payante. L&apos;accès expert-comptable est disponible dès l&apos;offre
                Solo. Ton accès est suspendu le temps que son propriétaire la rétablisse,
                rien n&apos;a été supprimé.
              </>
            ) : (
              <>
                L&apos;espace de travail auquel tu étais rattaché n&apos;est plus sur la
                formule Pro, qui est celle qui permet de travailler à plusieurs. Ton accès
                est suspendu le temps que son propriétaire la rétablisse, rien n&apos;a été
                supprimé.
              </>
            )}
          </p>
          <p className="text-gray-500 text-xs mt-6">
            Une question ? Écris-nous à support@getdeviso.fr
          </p>
        </div>
      </div>
    );
  }

  const initials = (profile?.full_name || user.email || "U")
    .split(" ")
    .map((n: string) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  const isDemo = !!profile?.is_demo;

  /**
   * Essai terminé sans carte (lib/fin-essai.ts) : le titulaire voit pourquoi son
   * accès est réduit et comment le rétablir, au lieu d'un espace amputé sans
   * explication. Écran complet sur le tableau de bord (là où mènent la connexion
   * et le courriel de fin d'essai), bandeau sur les autres pages, qui restent
   * consultables. Rien sur Abonnement, qui porte déjà le choix de formule.
   * Un membre d'équipe n'est pas concerné : il voit « Cet espace n'est plus
   * partagé » plus haut, l'ajout de carte appartient au titulaire.
   */
  const essaiTermine =
    !isMember && !isDemo && plan === "free" && profile?.subscription_status === STATUT_ESSAI_TERMINE;
  // Même logique pour la fin de bêta d'un testeur (cron fin-beta, lib/beta.ts).
  const betaTerminee =
    !isMember && !isDemo && plan === "free" && profile?.subscription_status === STATUT_BETA_TERMINEE;
  const surTableauDeBord = pathname === "/dashboard";
  const surAbonnement = pathname.startsWith("/billing");

  return (
    <DashboardThemeProvider className={policesApp}>
    <PlanProvider plan={plan} isMember={isMember} droits={droits}>
      <div className="min-h-screen bg-ds-bg flex overflow-x-clip">
        <MobileNav
          initials={initials}
          userName={profile?.full_name || ""}
          userEmail={user.email || ""}
          isMember={isMember}
          isComptable={isComptable}
          isDemo={isDemo}
        />

        <aside className="hidden lg:flex w-64 nav-panneau border-r border-ds-border flex-col fixed h-full">
          <div className="px-5 pt-4 pb-1 flex items-center justify-between gap-2">
            <a href="/dashboard" className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-[7px] bg-indigo-600 flex items-center justify-center">
                <span className="text-ink font-display font-semibold text-[15px]">D</span>
              </div>
              <span className="font-display font-semibold text-[19px] tracking-tight text-ink">Deviso</span>
              {isDemo && (
                <span className="ml-1 text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30 px-1.5 py-0.5 rounded-sm">
                  Démo
                </span>
              )}
            </a>
            <ThemeToggleIcone />
          </div>

          <SidebarNav isMember={isMember} isComptable={isComptable} />

          <div className="px-3 pb-3 pt-1">
            {isDemo && (
              <a
                href={BETA_OUVERTE ? LIEN_CANDIDATURE : "/signup"}
                className="flex items-center gap-2 w-full mb-3 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-semibold hover:bg-amber-500/20 transition-colors"
              >
                <Sparkles size={16} className="shrink-0" />
                <span>{BETA_OUVERTE ? "Devenir bêta-testeur →" : "Créer mon vrai compte →"}</span>
              </a>
            )}

            {/* Bloc profil */}
            <div className="nav-famille flex items-center gap-3 px-3 py-3 mb-2">
              <div className="w-9 h-9 rounded-full bg-indigo-500/20 text-indigo-400 font-bold text-sm flex items-center justify-center shrink-0">
                {initials}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-ink truncate">
                  {profile?.full_name || "Mon compte"}
                </div>
                <div className="text-xs text-gray-500 truncate">{user.email}</div>
              </div>
            </div>

            {/* Actions profil */}
            <div className="space-y-0.5">
              <SupportButton />
              <SignOutButton isDemo={isDemo} />
            </div>
          </div>
        </aside>

        {/* `pt-14` compensait exactement la barre fixe du haut, qui fait `h-14` :
            le premier élément de chaque page commençait donc pile à sa limite
            basse, collé, sans un pixel d'écart. Visible sur l'encadré de la
            visite guidée, mais le défaut valait pour tous les écrans, c'est
            simplement le premier élément qui le révèle.
            On garde la compensation et on ajoute une vraie respiration. */}
        <main className="flex-1 lg:ml-64 min-w-0">
          {/* Barre du haut (ordinateur) : date du jour, notifications, theme.
              Sur mobile, MobileNav porte deja sa propre barre avec la cloche. */}
          <div className="barre-haut hidden lg:flex sticky top-0 z-30 h-14 items-center justify-between gap-4 px-10 bg-ds-bg/85 backdrop-blur-sm border-b border-ds-border">
            <span className="text-sm text-gray-400 first-letter:uppercase">
              {new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" })}
            </span>
            <div className="flex items-center gap-2">
              <NotificationBell placement="topbar" />
            </div>
          </div>
          <div className="p-4 sm:px-6 lg:px-10 lg:py-6 pt-18">
          <SessionGuard />
          {synchroniserPdp && <SuperPdpSync />}
          {/* Bandeau de démo : un seul, en haut du contenu, sur toutes les
              tailles d'écran. Il porte aussi le battement de cœur, donc il doit
              rester monté quelle que soit la page visitée. Le bouton de sortie
              était auparavant dans la barre latérale, invisible sur mobile et
              noyé parmi les réglages sur ordinateur. */}
          {isDemo && <DemoBanner />}
          {essaiTermine && !surTableauDeBord && !surAbonnement && <BandeauEssaiTermine />}
          {betaTerminee && !surTableauDeBord && !surAbonnement && <BandeauFinBeta />}
          {(surTableauDeBord || pathname.startsWith("/onboarding")) && (
            <Suspense fallback={null}>
              <MessageActivationBeta />
            </Suspense>
          )}
          {sansInvitation ? <EcranSansInvitation /> : essaiTermine && surTableauDeBord ? <EcranEssaiTermine /> : betaTerminee && surTableauDeBord ? <EcranFinBeta /> : children}
          </div>
        </main>
      </div>

    </PlanProvider>
      {/* Crisp Chat Widget */}
      {/* next/script (et non un <script> brut) : un <script> rendu dans l'arbre
          d'un Server Component désynchronise l'hydratation et casse le premier
          composant client rendu en dessous. Script injecte le code hors de
          l'arbre React, après l'interactivité. */}
      <Script id="crisp-widget" strategy="afterInteractive">
        {`
            window.$crisp=[["config","color:theme",["teal"]]];
            window.CRISP_WEBSITE_ID="3eb0e10f-5c5d-4119-b8c3-90edacbdfb61";
            (function(){
              var d=document;
              var s=d.createElement("script");
              s.src="https://client.crisp.chat/l.js";
              s.async=1;
              d.getElementsByTagName("head")[0].appendChild(s);
            })();
          `}
      </Script>
    </DashboardThemeProvider>
  );
}
