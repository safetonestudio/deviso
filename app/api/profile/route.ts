import { estStatut } from "@/lib/statut-entreprise";
import { lireCorps, corpsInvalide } from "@/lib/corps-requete";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { getWorkspaceUserId } from "@/lib/workspace";
import { pousserRegimeTva } from "@/lib/superpdp-entreprise";
import { chiffrerMotDePasse } from "@/lib/chorus-pro";
import { validerPlan } from "@/lib/plan-comptes-fec";
import { logicielConnu } from "@/lib/logiciels-comptables";
import { estFrequence, estJour } from "@/lib/cabinet-resume-frequence";

const supabaseAdmin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const workspaceId = await getWorkspaceUserId(user.id);
  const is_owner = user.id === workspaceId;

  // Le mot de passe Chorus Pro ne quitte jamais le serveur : le navigateur
  // apprend seulement s'il est enregistré.
  const { chorus_pro_password, ...profile } = data ?? {};
  return NextResponse.json({
    profile: { ...profile, chorus_pro_password_defini: !!chorus_pro_password },
    is_owner,
  });
}

export async function PATCH(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const body = await lireCorps(req);
  if (!body) return corpsInvalide();
  const allowed = [
    // `address` n'est délibérément pas acceptée en écriture directe : elle est
    // dérivée des champs séparés plus bas. L'accepter permettait de la
    // désynchroniser du code postal et de la ville.
    "full_name", "company_name", "siret", "email", "phone",
    "tva_number", "logo_url", "proposal_template", "proposal_color",
    "tva_regime", "tva_periodicite", "statut_juridique",
    "payment_method", "payment_link_provider", "payment_link_profile",
    "bank_iban", "bank_bic", "bank_account_name",
    "cgv_text",
    "chorus_pro_login", "chorus_pro_password", "chorus_pro_fournisseur_id",
    "chorus_pro_bank_code", "chorus_pro_user_id",
    // Expert-comptable : résumé par e-mail, reçu ou non, rythme et jour (lib/cabinet-resume-frequence.ts).
    "resume_cabinet_hebdo", "resume_cabinet_frequence", "resume_cabinet_jour",
    // Expert-comptable : comptes et journaux de ses FEC (lib/plan-comptes-fec.ts).
    "plan_comptes_fec",
    // Expert-comptable : logiciel de production et PDF joints par défaut (lib/logiciels-comptables.ts).
    "logiciel_comptable", "export_pdf_defaut",
  ];
  const updates = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
  // Aucun champ reconnu : rien à écrire, on le dit (F7, une mise à jour vide
  // finissait en erreur 500 « Cannot coerce the result »).
  const CLES_TRAITEES_A_PART = [
    "address_street", "address_postcode", "address_city", "address_country",
    "subdomain", "reminder_intervals", "reminder_message",
  ];
  if (Object.keys(updates).length === 0 && !CLES_TRAITEES_A_PART.some((k) => k in body)) {
    return NextResponse.json({ error: "Aucun champ modifiable fourni" }, { status: 400 });
  }
  // Mot de passe Chorus Pro : chiffré avant écriture. Vide ou absent = on garde
  // celui déjà enregistré (le formulaire ne le réaffiche jamais).
  if ("chorus_pro_password" in updates) {
    const mdp = updates.chorus_pro_password;
    if (typeof mdp === "string" && mdp.length > 0) updates.chorus_pro_password = chiffrerMotDePasse(mdp);
    else delete updates.chorus_pro_password;
  }
  // Le statut decide de ce que montre le tableau de bord (echeance URSSAF des
  // micros, TVA des assujettis) : une valeur hors liste est refusee.
  if ("plan_comptes_fec" in updates && updates.plan_comptes_fec !== null) {
    const v = validerPlan(updates.plan_comptes_fec);
    if ("erreur" in v) return NextResponse.json({ error: v.erreur }, { status: 400 });
    updates.plan_comptes_fec = v.plan;
  }
  if ("logiciel_comptable" in updates && updates.logiciel_comptable !== null && !logicielConnu(updates.logiciel_comptable)) {
    return NextResponse.json({ error: "Logiciel inconnu" }, { status: 400 });
  }
  if ("export_pdf_defaut" in updates && typeof updates.export_pdf_defaut !== "boolean") {
    return NextResponse.json({ error: "Préférence invalide" }, { status: 400 });
  }
  if ("resume_cabinet_frequence" in updates && !estFrequence(updates.resume_cabinet_frequence)) {
    return NextResponse.json({ error: "Rythme invalide" }, { status: 400 });
  }
  if ("resume_cabinet_jour" in updates && !estJour(updates.resume_cabinet_jour)) {
    return NextResponse.json({ error: "Jour invalide" }, { status: 400 });
  }
  if ("resume_cabinet_hebdo" in updates && typeof updates.resume_cabinet_hebdo !== "boolean") {
    return NextResponse.json({ error: "Préférence invalide" }, { status: 400 });
  }
  if ("statut_juridique" in updates && updates.statut_juridique !== null && !estStatut(updates.statut_juridique)) {
    return NextResponse.json({ error: "Statut d'entreprise inconnu" }, { status: 400 });
  }

  // `address` reste la forme affichable (PDF, en-têtes) mais n'est plus saisie
  // directement : on la recompose depuis les champs structurés, dans un ordre
  // canonique « rue, CP ville ». C'est ce qui rend l'extraction du code postal
  // et de la ville déterministe côté Factur-X, au lieu de deviner dans du texte libre.
  const touchesAddress = ["address_street", "address_postcode", "address_city"].some((k) => k in body);
  if (touchesAddress) {
    const { data: current } = await supabase
      .from("profiles")
      .select("address_street, address_postcode, address_city")
      .eq("id", user.id)
      .single();

    const street   = (("address_street"   in body ? body.address_street   : current?.address_street)   as string | null)?.trim() || null;
    const postcode = (("address_postcode" in body ? body.address_postcode : current?.address_postcode) as string | null)?.trim() || null;
    const city     = (("address_city"     in body ? body.address_city     : current?.address_city)     as string | null)?.trim() || null;

    updates.address_street = street;
    updates.address_postcode = postcode;
    updates.address_city = city;
    updates.address_country = "FR";
    updates.address = [street, [postcode, city].filter(Boolean).join(" ")]
      .filter(Boolean)
      .join(", ") || null;
  }

  // ── Subdomain, Pro only ──
  if ("subdomain" in body) {
    const { data: profile } = await supabaseAdmin
      .from("profiles").select("plan").eq("id", user.id).single();

    if (!["solo", "pro"].includes(profile?.plan ?? "")) {
      return NextResponse.json({ error: "Le sous-domaine est réservé au plan Pro." }, { status: 403 });
    }

    const slug = (body.subdomain as string | null)?.trim().toLowerCase() || null;

    if (slug !== null) {
      if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(slug)) {
        return NextResponse.json(
          { error: "Sous-domaine invalide. 3-30 caractères, lettres minuscules, chiffres et tirets uniquement." },
          { status: 400 }
        );
      }
      const { data: existing } = await supabaseAdmin
        .from("profiles").select("id").eq("subdomain", slug).neq("id", user.id).single();
      if (existing) {
        return NextResponse.json({ error: "Ce sous-domaine est déjà pris." }, { status: 409 });
      }
    }
    updates.subdomain = slug;
  }

  // ── Reminder config, Pro only ──
  if ("reminder_intervals" in body || "reminder_message" in body) {
    const { data: profile } = await supabaseAdmin
      .from("profiles").select("plan").eq("id", user.id).single();

    if (!["solo", "pro"].includes(profile?.plan ?? "")) {
      return NextResponse.json({ error: "Les relances personnalisées sont réservées au plan Pro." }, { status: 403 });
    }

    if ("reminder_intervals" in body) {
      const intervals = body.reminder_intervals;
      if (!Array.isArray(intervals) || intervals.some((v: unknown) => typeof v !== "number" || v < 1 || v > 365)) {
        return NextResponse.json({ error: "Intervalles invalides (nombres entiers entre 1 et 365)." }, { status: 400 });
      }
      if (intervals.length > 10) {
        return NextResponse.json({ error: "Maximum 10 intervalles." }, { status: 400 });
      }
      updates.reminder_intervals = [...new Set(intervals as number[])].sort((a, b) => a - b);
    }

    if ("reminder_message" in body) {
      const msg = (body.reminder_message as string | null)?.trim() || null;
      updates.reminder_message = msg && msg.length <= 500 ? msg : null;
    }
  }

  const { data, error } = await supabase
    .from("profiles")
    .update(updates)
    .eq("id", user.id)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Le régime de TVA vit à deux endroits : ici, et chez la Plateforme Agréée où
  // il commande le calendrier d'e-reporting. Les laisser diverger revient à
  // déclarer au mauvais rythme, ou, si le champ est resté vide chez eux, à voir
  // toutes les factures B2C refusées. On resynchronise donc à chaque
  // enregistrement, en best-effort : le profil est déjà sauvegardé, un échec de
  // transmission ne doit pas le remettre en cause.
  if ("tva_regime" in updates || "tva_periodicite" in updates) {
    // `getWorkspaceUserId`, pas `user.id`. Le raccordement appartient à
    // l'espace de travail, et toutes les autres routes Super PDP l'indexent
    // ainsi. Avec `user.id`, un collaborateur ne trouvait aucun raccordement,
    // repartait avec `non_raccorde`, une raison explicitement exclue du
    // journal juste en dessous, et le changement de périodicité partait dans
    // le vide sans laisser la moindre trace.
    //
    // Mais SEUL le titulaire pousse (revue du 29/11/2026). Le PATCH écrit sur
    // le profil de l'appelant : pour un membre, `data` est SON profil, et ses
    // valeurs écrasaient le régime de TVA de l'entreprise chez la Plateforme
    // Agréée. L'identité fiscale de l'entreprise est un acte de titulaire.
    const workspaceId = await getWorkspaceUserId(user.id);
    if (workspaceId === user.id) {
      const r = await pousserRegimeTva(workspaceId, {
        tva_regime: data.tva_regime,
        tva_periodicite: data.tva_periodicite,
      });
      if (!r.ok && r.raison !== "inconnu") {
        // `non_raccorde` n'est plus filtré : maintenant que l'espace est le bon,
        // cette raison signifie vraiment « pas de raccordement », ce qui mérite
        // d'être vu quand elle arrive après un raccordement réussi.
        console.error(`[profile] régime de TVA non transmis à Super PDP : ${r.raison}`);
      }
    }
  }

  return NextResponse.json({ profile: data });
}
