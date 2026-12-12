"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import Image from "next/image";
import { Building2, FileText, ShieldCheck, type LucideIcon } from "lucide-react";
import type { Profile, TvaRegime } from "@/types";
import { STATUTS } from "@/lib/statut-entreprise";
import { UpgradeBanner } from "@/components/UpgradeBanner";
import { GuidedTourBanner } from "@/components/GuidedTourBanner";
import { SuperPdpCard } from "@/components/SuperPdpCard";
import { ComptableAcces } from "@/components/ComptableAcces";
import { PERIODICITES_TVA } from "@/lib/superpdp-constantes";
import { canName } from "@/lib/plans";

const TVA_REGIMES: { value: TvaRegime; label: string; rate: number; description: string }[] = [
  { value: "franchise",    label: "Franchise en base : TVA non applicable (art. 293 B CGI)", rate: 0,    description: "Micro-entrepreneur ou CA sous le seuil (37 500 €/an services)" },
  { value: "normal",       label: "TVA 20% : Taux normal",                                   rate: 20,   description: "La plupart des prestations de services et ventes" },
  { value: "intermediaire",label: "TVA 10% : Taux intermédiaire",                            rate: 10,   description: "Restauration, travaux de rénovation, transport de personnes" },
  { value: "reduit",       label: "TVA 5,5% : Taux réduit",                                  rate: 5.5,  description: "Alimentation, livres, abonnements énergie, équipements handicap" },
  { value: "super_reduit", label: "TVA 2,1% : Taux super réduit",                            rate: 2.1,  description: "Médicaments remboursés, presse, spectacles vivants" },
];

// Accordeon natif pour les sections reglees une fois : le contenu reste monte
// (l'etat des formulaires est preserve), seule la hauteur est repliee. Reduit la
// densite de la page sans rien retirer (retour UX 28/09).
function SectionRepliable({
  id,
  titre,
  sousTitre,
  droite,
  children,
}: {
  id?: string;
  titre: string;
  sousTitre?: React.ReactNode;
  droite?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="carte p-6">
      <div className="flex items-start justify-between gap-3 mb-5">
        <div className="min-w-0">
          <h2 className="font-semibold text-ink">{titre}</h2>
          {sousTitre && <div className="text-sm text-gray-500 mt-1.5">{sousTitre}</div>}
        </div>
        {droite && <div className="shrink-0">{droite}</div>}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

// Menu lateral ancre des reglages : on saute a une section d'un clic plutot que
// de derouler toute la page (retour Selim 02/11, scroll interminable).
const PARAM_SECTIONS: { titre: string; icone: LucideIcon; liens: { id: string; label: string }[] }[] = [
  { titre: "Entreprise", icone: Building2, liens: [
    { id: "logo", label: "Logo" },
    { id: "identite", label: "Identité" },
    { id: "statut-tva", label: "Statut & TVA" },
    { id: "legal", label: "Informations légales" },
  ] },
  { titre: "Documents", icone: FileText, liens: [
    { id: "documents", label: "Apparence" },
    { id: "sous-domaine", label: "Sous-domaine" },
    { id: "relances", label: "Relances" },
    { id: "cgv", label: "CGV" },
  ] },
  { titre: "Conformité", icone: ShieldCheck, liens: [
    { id: "raccordement", label: "Plateforme Agréée" },
    { id: "chorus", label: "Chorus Pro" },
    { id: "comptable", label: "Expert-comptable" },
  ] },
];

// Les reglages du profil partagent un seul formulaire et un seul bouton
// d'enregistrement. Les autres ont leur propre bouton.
const PARAM_CORE = ["logo", "identite", "statut-tva", "legal", "documents"];

// Maitre / detail facon reglages macOS : le menu liste tous les reglages, seul
// celui sur lequel on clique s'affiche a droite. Fini le defilement et les
// accordeons fermes.
function ParametresNav({ actif, onSelect }: { actif: string; onSelect: (id: string) => void }) {
  return (
    <>
    {/* Sur téléphone le menu latéral n'existe pas : un sélecteur donne accès aux
        mêmes réglages (audit mobile 04/11 : onze réglages étaient injoignables). */}
    <div className="lg:hidden">
      <label htmlFor="param-section" className="block text-sm text-gray-500 mb-2">
        Réglage affiché
      </label>
      <select
        id="param-section"
        value={actif}
        onChange={(e) => onSelect(e.target.value)}
        className="w-full bg-ds-surface border border-ds-border text-ink rounded-lg px-3 py-3 text-base focus:outline-hidden focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30"
      >
        {PARAM_SECTIONS.map((groupe) => (
          <optgroup key={groupe.titre} label={groupe.titre}>
            {groupe.liens.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
    <nav className="hidden lg:block lg:self-start lg:sticky lg:top-[88px] space-y-7 text-[15px]">
      {PARAM_SECTIONS.map((groupe) => {
        const Icone = groupe.icone;
        return (
          <div key={groupe.titre}>
            <div className="flex items-center gap-2.5 px-3.5 mb-2.5 text-gray-500">
              <Icone size={15} className="shrink-0" />
              <span className="text-[12px] font-semibold tracking-wide">{groupe.titre}</span>
            </div>
            <ul className="space-y-1">
              {groupe.liens.map((l) => {
                const estActif = actif === l.id;
                return (
                  <li key={l.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(l.id)}
                      aria-current={estActif ? "true" : undefined}
                      className={`block w-full text-left rounded-lg px-3.5 py-2 transition-colors ${
                        estActif
                          ? "bg-indigo-500/10 text-indigo-400 font-semibold"
                          : "text-gray-400 hover:text-ink hover:bg-ds-elevated"
                      }`}
                    >
                      {l.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
    </>
  );
}

export default function ProfilPage() {
  const [profile, setProfile] = useState<Partial<Profile>>({});
  const [loading, setLoading] = useState(true);
  const [isOwner, setIsOwner] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  // Subdomain state
  const [subdomainInput, setSubdomainInput] = useState("");
  const [subdomainStatus, setSubdomainStatus] = useState<"idle" | "checking" | "available" | "taken" | "invalid">("idle");
  const [savingSubdomain, setSavingSubdomain] = useState(false);
  const [subdomainSaved, setSubdomainSaved] = useState(false);
  const checkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reminder config state (Pro)
  const [reminderIntervals, setReminderIntervals] = useState<number[]>([]);
  const [intervalInput, setIntervalInput] = useState("");
  const [reminderMessage, setReminderMessage] = useState("");
  const [savingReminders, setSavingReminders] = useState(false);

  // Chorus Pro state
  const [chorusLogin, setChorusLogin] = useState("");
  const [chorusPassword, setChorusPassword] = useState("");
  // Le mot de passe enregistré n'est jamais renvoyé : on sait seulement qu'il existe.
  const [chorusPasswordDefini, setChorusPasswordDefini] = useState(false);
  const [chorusFournisseurId, setChorusFournisseurId] = useState("");
  const [chorusBankCode, setChorusBankCode] = useState("");
  const [chorusUserId, setChorusUserId] = useState("");
  const [savingChorus, setSavingChorus] = useState(false);
  const [chorusSaved, setChorusSaved] = useState(false);
  const [remindersSaved, setRemindersSaved] = useState(false);

  // CGV state
  const [cgvText, setCgvText] = useState("");
  const [savingCgv, setSavingCgv] = useState(false);
  const [cgvSaved, setCgvSaved] = useState(false);

  useEffect(() => {
    fetch("/api/profile")
      .then((r) => r.json())
      .then((d) => {
        setIsOwner(d.is_owner ?? true);
        if (d.profile) {
          setProfile(d.profile);
          setSubdomainInput(d.profile.subdomain || "");
          setReminderIntervals(d.profile.reminder_intervals ?? [3, 7]);
          setReminderMessage(d.profile.reminder_message || "");
          // CGV
          setCgvText(d.profile.cgv_text || "");
          // Chorus Pro
          if (d.profile.chorus_pro_login) setChorusLogin(d.profile.chorus_pro_login);
          setChorusPasswordDefini(!!d.profile.chorus_pro_password_defini);
          if (d.profile.chorus_pro_fournisseur_id) setChorusFournisseurId(String(d.profile.chorus_pro_fournisseur_id));
          if (d.profile.chorus_pro_bank_code) setChorusBankCode(String(d.profile.chorus_pro_bank_code));
          if (d.profile.chorus_pro_user_id) setChorusUserId(String(d.profile.chorus_pro_user_id));
        }
      })
      .finally(() => setLoading(false));
  }, []);

  function set(field: keyof Profile, value: string) {
    setProfile((p) => ({ ...p, [field]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    // N'envoyer QUE les champs du formulaire principal, pas reminder_intervals, subdomain, chorus_pro_*
    // qui déclenchent des checks de plan dans le backend et bloquent la sauvegarde pour les non-Pro
    const mainFields = {
      full_name: profile.full_name ?? null,
      company_name: profile.company_name ?? null,
      siret: profile.siret ?? null,
      // On envoie les champs séparés, jamais `address` : elle est recomposée par
      // l'API. Renvoyer l'ancienne valeur composée écrasait la saisie.
      address_street: profile.address_street ?? null,
      address_postcode: profile.address_postcode ?? null,
      address_city: profile.address_city ?? null,
      email: profile.email ?? null,
      phone: profile.phone ?? null,
      tva_number: profile.tva_number ?? null,
      tva_regime: profile.tva_regime ?? null,
      statut_juridique: profile.statut_juridique ?? null,
      // Transmise à la plateforme agréée par l'API, où elle commande le
      // calendrier d'e-reporting. L'oublier ici la perdrait en silence.
      tva_periodicite: profile.tva_periodicite ?? null,
      proposal_template: profile.proposal_template ?? null,
      proposal_color: profile.proposal_color ?? null,
      // `require_approval` se règle sur la page Équipe. Le renvoyer d'ici
      // réécrivait la valeur chargée à l'ouverture de la page, annulant un
      // changement fait entre-temps ailleurs.
    };
    const res = await fetch("/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mainFields),
    });
    const data = await res.json();
    if (!res.ok) { setError(data.error || "Erreur"); setSaving(false); return; }
    setProfile((p) => ({ ...p, ...data.profile }));
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    setSaving(false);
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingLogo(true);
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/profile/logo", { method: "POST", body: fd });
    const data = await res.json();
    if (res.ok) setProfile((p) => ({ ...p, logo_url: data.logo_url }));
    else alert(data.error || "Erreur upload");
    setUploadingLogo(false);
  }

  async function handleLogoDelete() {
    await fetch("/api/profile/logo", { method: "DELETE" });
    setProfile((p) => ({ ...p, logo_url: null }));
  }

  // ── Subdomain ──────────────────────────────────────────────────────────────
  const checkSubdomain = useCallback(async (slug: string) => {
    const clean = slug.trim().toLowerCase();
    if (!clean) { setSubdomainStatus("idle"); return; }
    if (clean === profile.subdomain) { setSubdomainStatus("idle"); return; }
    if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(clean)) { setSubdomainStatus("invalid"); return; }
    setSubdomainStatus("checking");
    const res = await fetch(`/api/profile/subdomain-check?slug=${encodeURIComponent(clean)}`);
    const data = await res.json();
    setSubdomainStatus(data.available ? "available" : "taken");
  }, [profile.subdomain]);

  function handleSubdomainChange(val: string) {
    const clean = val.toLowerCase().replace(/[^a-z0-9-]/g, "");
    setSubdomainInput(clean);
    setSubdomainStatus("idle");
    setSubdomainSaved(false);
    if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
    if (clean.length >= 3) checkTimerRef.current = setTimeout(() => checkSubdomain(clean), 600);
  }

  async function handleSaveSubdomain() {
    setSavingSubdomain(true);
    const res = await fetch("/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subdomain: subdomainInput.trim().toLowerCase() || null }),
    });
    const data = await res.json();
    if (res.ok) {
      setProfile((p) => ({ ...p, subdomain: data.profile.subdomain }));
      setSubdomainStatus("idle");
      setSubdomainSaved(true);
      setTimeout(() => setSubdomainSaved(false), 4000);
    } else {
      setSubdomainStatus("taken");
    }
    setSavingSubdomain(false);
  }

  // ── Reminders ──────────────────────────────────────────────────────────────
  function addInterval() {
    const val = parseInt(intervalInput.trim(), 10);
    if (isNaN(val) || val < 1 || val > 365) return;
    if (reminderIntervals.includes(val)) { setIntervalInput(""); return; }
    if (reminderIntervals.length >= 10) return;
    setReminderIntervals((prev) => [...prev, val].sort((a, b) => a - b));
    setIntervalInput("");
  }

  function removeInterval(day: number) {
    setReminderIntervals((prev) => prev.filter((d) => d !== day));
  }

  async function handleSaveReminders() {
    setSavingReminders(true);
    const res = await fetch("/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reminder_intervals: reminderIntervals,
        reminder_message: reminderMessage || null,
      }),
    });
    if (res.ok) {
      setRemindersSaved(true);
      setTimeout(() => setRemindersSaved(false), 3000);
    }
    setSavingReminders(false);
  }

  async function handleSaveCgv() {
    setSavingCgv(true);
    const res = await fetch("/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cgv_text: cgvText || null }),
    });
    if (res.ok) {
      setCgvSaved(true);
      setTimeout(() => setCgvSaved(false), 3000);
    }
    setSavingCgv(false);
  }

  const DEFAULT_CGV = `ARTICLE 1, PÉRIMÈTRE
Les prestations sont définies dans le devis accepté. Toute demande de modification hors périmètre fera l'objet d'un avenant chiffré et accepté avant exécution.

ARTICLE 2, ACOMPTE ET PAIEMENT
Un acompte de 30 % est exigible à la commande. Le solde est dû à réception de la facture. En cas de retard, des pénalités de 3× le taux légal sont dues de plein droit, ainsi qu'une indemnité forfaitaire de 40 € (art. L441-6 C.Com.).

ARTICLE 3, PROPRIÉTÉ INTELLECTUELLE
Les droits de propriété intellectuelle sur les livrables sont cédés au client à compter du paiement intégral de la prestation. En cas de non-paiement, le prestataire conserve l'intégralité des droits.

ARTICLE 4, RÉVISIONS
Le nombre de révisions incluses est précisé dans le devis. Toute modification supplémentaire sera facturée au tarif horaire en vigueur.

ARTICLE 5, RESPONSABILITÉ
Le prestataire est tenu à une obligation de moyens. Sa responsabilité ne peut excéder le montant total de la prestation facturée.

ARTICLE 6, CONFIDENTIALITÉ
Chaque partie s'engage à garder confidentielles les informations échangées dans le cadre de cette mission pendant la durée de la mission et 2 ans après sa conclusion.

ARTICLE 7, RÉSILIATION
En cas d'annulation après acceptation du devis, les prestations déjà réalisées restent dues intégralement, et un dédit de 30 % du montant restant sera facturé.

ARTICLE 8, DROIT APPLICABLE
Les présentes CGV sont soumises au droit français. Tout litige relève de la compétence exclusive des tribunaux du ressort du siège du prestataire.`;

  async function handleSaveChorus() {
    setSavingChorus(true);
    const res = await fetch("/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chorus_pro_login: chorusLogin || null,
        // Vide = garder le mot de passe enregistré (voir PATCH /api/profile).
        chorus_pro_password: chorusPassword || undefined,
        chorus_pro_fournisseur_id: chorusFournisseurId ? parseInt(chorusFournisseurId) : null,
        chorus_pro_bank_code: chorusBankCode ? parseInt(chorusBankCode) : null,
        chorus_pro_user_id: chorusUserId ? parseInt(chorusUserId) : null,
      }),
    });
    if (res.ok) {
      setChorusSaved(true);
      if (chorusPassword) { setChorusPasswordDefini(true); setChorusPassword(""); }
      setTimeout(() => setChorusSaved(false), 3000);
    }
    setSavingChorus(false);
  }

  const selectedRegime = TVA_REGIMES.find((r) => r.value === profile.tva_regime) ?? TVA_REGIMES[0];
  const inputCls = "w-full bg-ds-bg border border-ds-border text-ink placeholder:text-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-hidden focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30";
  const [vue, setVue] = useState<string>("identite");
  // Lien direct vers un réglage (« /profil#raccordement ») : sans cela, tout
  // lien ouvrait l'identité. « #tva » est l'ancien nom de « statut-tva ».
  useEffect(() => {
    const suivre = () => {
      const ancre = window.location.hash.slice(1);
      const cible = ancre === "tva" ? "statut-tva" : ancre;
      if (PARAM_SECTIONS.some((g) => g.liens.some((l) => l.id === cible))) setVue(cible);
    };
    suivre();
    window.addEventListener("hashchange", suivre);
    return () => window.removeEventListener("hashchange", suivre);
  }, []);
  const subdomainChanged = subdomainInput.trim().toLowerCase() !== (profile.subdomain || "");
  const canSaveSubdomain = subdomainChanged && (subdomainStatus === "available" || subdomainInput.trim() === "");

  if (loading) return <div className="text-center py-16 text-gray-500">Chargement…</div>;

  // ── Vue simplifiée pour les membres invités ─────────────────────────────
  if (isOwner === false) {
    return (
      <div className="max-w-2xl mx-auto space-y-8">
        <div>
          <h1 className="titre-page">Mon profil</h1>
          <p className="sous-titre-page">
            Ces informations apparaissent sur les devis et factures que tu crées.
          </p>
        </div>

        <section className="carte p-6 space-y-4">
          <h2 className="text-sm font-semibold text-gray-400">Informations personnelles</h2>

          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">Prénom et nom</label>
            <input aria-label="Prénom et nom"
              className={inputCls}
              value={profile.full_name || ""}
              onChange={(e) => setProfile({ ...profile, full_name: e.target.value })}
              placeholder="Thomas Dupont"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">Email professionnel</label>
            <input aria-label="Email professionnel"
              className={inputCls}
              type="email"
              value={profile.email || ""}
              onChange={(e) => setProfile({ ...profile, email: e.target.value })}
              placeholder="thomas@exemple.fr"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">Téléphone</label>
            <input aria-label="Téléphone"
              className={inputCls}
              value={profile.phone || ""}
              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
              placeholder="+33 6 00 00 00 00"
            />
          </div>

          {error && <p className="text-red-400 text-sm">{error}</p>}

          <button
            onClick={async () => {
              setSaving(true);
              setError("");
              const res = await fetch("/api/profile", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ full_name: profile.full_name, email: profile.email, phone: profile.phone }),
              });
              if (!res.ok) setError("Erreur lors de la sauvegarde.");
              else { setSaved(true); setTimeout(() => setSaved(false), 3000); }
              setSaving(false);
            }}
            disabled={saving}
            className="w-full bg-indigo-600 hover:bg-indigo-700 text-ink font-semibold py-2 rounded-lg text-sm disabled:opacity-60 transition-colors"
          >
            {saving ? "Enregistrement…" : saved ? "✓ Enregistré" : "Enregistrer"}
          </button>
        </section>

        <div className="carte p-6">
          <p className="text-sm text-gray-500">
            Les paramètres de l&apos;entreprise (SIRET, IBAN, abonnement, etc.) sont gérés par le propriétaire du compte.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full">
      <GuidedTourBanner pageKey="profil" />
      <div className="en-tete-page mb-16">
        <h1 className="titre-page">Mon profil</h1>
        <p className="sous-titre-page">Ces informations apparaîtront automatiquement sur tes devis et factures.</p>
      </div>

      <div className="grid lg:grid-cols-[260px_minmax(0,1fr)] gap-8 lg:gap-14">
        <ParametresNav actif={vue} onSelect={setVue} />
        <div className="min-w-0 max-w-[880px] space-y-6">


      {PARAM_CORE.includes(vue) && (
      <form onSubmit={handleSubmit} className="space-y-6">
        {vue === "logo" && (<>
        {/* Logo */}
        <section id="logo" className="carte p-6 scroll-mt-24">
          <h2 className="font-semibold text-ink mb-4">Logo</h2>
          {profile.plan === "free" ? (
            <UpgradeBanner variant="logo_blocked" />
          ) : (
            <div className="flex items-center gap-5">
              <div className="w-20 h-20 rounded-xl border border-ds-border bg-ds-elevated flex items-center justify-center overflow-hidden shrink-0">
                {profile.logo_url
                  ? <Image src={profile.logo_url} alt="Logo" width={80} height={80} className="object-contain w-full h-full" unoptimized />
                  : <Building2 size={26} className="text-gray-600" />}
              </div>
              <div>
                <p className="text-sm text-gray-400 mb-2">PNG, JPG, WebP ou SVG · max 2 Mo<br />Apparaîtra sur tes devis et factures.</p>
                <div className="flex gap-2">
                  <input ref={logoInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={handleLogoUpload} />
                  <button type="button" onClick={() => logoInputRef.current?.click()} disabled={uploadingLogo}
                    className="text-sm font-medium px-3 py-1.5 rounded-lg border border-ds-border hover:bg-ds-elevated text-gray-300 disabled:opacity-50 transition-colors">
                    {uploadingLogo ? "Upload…" : profile.logo_url ? "Changer" : "Importer"}
                  </button>
                  {profile.logo_url && (
                    <button type="button" onClick={handleLogoDelete}
                      className="text-sm font-medium px-3 py-1.5 rounded-lg border border-red-500/30 text-red-400 transition-colors">
                      Supprimer
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>

        </>)}
        {vue === "identite" && (<>
        {/* Identité */}
        <section id="identite" className="carte p-6 space-y-4 scroll-mt-24">
          <h2 className="font-semibold text-ink">Identité</h2>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">Prénom & Nom</label>
              <input aria-label="Prénom & Nom" value={profile.full_name || ""} onChange={(e) => set("full_name", e.target.value)} placeholder="Selim Martin" className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">Nom de l&apos;entreprise</label>
              <input aria-label="Nom de l'entreprise" value={profile.company_name || ""} onChange={(e) => set("company_name", e.target.value)} placeholder="Safetone Studio" className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">Email professionnel</label>
              <input aria-label="Email professionnel" type="email" value={profile.email || ""} onChange={(e) => set("email", e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">Téléphone</label>
              <input aria-label="Téléphone" value={profile.phone || ""} onChange={(e) => set("phone", e.target.value)} placeholder="+33 6 00 00 00 00" className={inputCls} />
            </div>
            {/* Adresse en champs séparés : l'EN 16931 exige la rue (BT-35), le code
                postal (BT-38) et la ville (BT-37) comme éléments distincts du XML.
                Les déduire d'un champ libre par expression régulière produisait des
                factures non conformes sans que personne ne le voie. */}
            <div className="col-span-2">
              <label className="block text-xs font-medium text-gray-400 mb-1">Adresse</label>
              <input aria-label="Adresse" value={profile.address_street || ""} onChange={(e) => set("address_street", e.target.value)} placeholder="24 Avenue de Gradignan" className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">Code postal</label>
              <input aria-label="Code postal" value={profile.address_postcode || ""} onChange={(e) => set("address_postcode", e.target.value)} placeholder="33170" inputMode="numeric" maxLength={10} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">Ville</label>
              <input aria-label="Ville" value={profile.address_city || ""} onChange={(e) => set("address_city", e.target.value)} placeholder="Gradignan" className={inputCls} />
            </div>
          </div>
        </section>

        </>)}
        {vue === "statut-tva" && (<>
        {/* Statut de l'entreprise */}
        <section id="statut-tva" className="carte p-6 space-y-4 scroll-mt-24">
          <h2 className="font-semibold text-ink">Statut de l&apos;entreprise</h2>
          <p className="text-xs text-gray-500">Il adapte ton tableau de bord : échéances URSSAF et cotisations pour un micro-entrepreneur, échéances de TVA si tu y es assujetti.</p>
          <div className="space-y-2">
            {STATUTS.map((st) => (
              <label key={st.value}
                className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                  profile.statut_juridique === st.value ? "border-indigo-500 bg-indigo-500/10" : "border-ds-border hover:border-zinc-600"
                }`}>
                <input type="radio" name="statut_juridique" value={st.value}
                  checked={profile.statut_juridique === st.value}
                  onChange={() => set("statut_juridique", st.value)} className="mt-0.5 accent-indigo-600" />
                <div>
                  <div className="text-sm font-medium text-ink">{st.label}</div>
                  <div className="text-xs text-gray-500 mt-0.5">{st.description}</div>
                </div>
              </label>
            ))}
          </div>
        </section>

        {/* TVA */}
        <section className="carte p-6 space-y-4">
          <h2 className="font-semibold text-ink">Régime TVA</h2>
          <p className="text-xs text-gray-500">Ce réglage pré-remplit automatiquement le taux TVA sur tous tes nouveaux devis et factures.</p>
          <div className="space-y-2">
            {TVA_REGIMES.map((regime) => (
              <label key={regime.value}
                className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                  profile.tva_regime === regime.value || (!profile.tva_regime && regime.value === "franchise")
                    ? "border-indigo-500 bg-indigo-500/10" : "border-ds-border hover:border-zinc-600"
                }`}>
                <input type="radio" name="tva_regime" value={regime.value}
                  checked={profile.tva_regime === regime.value || (!profile.tva_regime && regime.value === "franchise")}
                  onChange={() => set("tva_regime", regime.value)} className="mt-0.5 accent-indigo-600" />
                <div>
                  <div className="text-sm font-medium text-ink">{regime.label}</div>
                  <div className="text-xs text-gray-500 mt-0.5">{regime.description}</div>
                </div>
              </label>
            ))}
          </div>
          <div className="bg-ds-elevated rounded-lg p-3 border border-ds-border">
            <div className="text-xs font-semibold text-gray-500 mb-1">Mention affichée sur tes documents</div>
            {selectedRegime.value === "franchise"
              ? <p className="text-xs text-gray-400 italic">TVA non applicable, art. 293 B du CGI</p>
              : <p className="text-xs text-gray-400 italic">TVA {selectedRegime.rate}% applicable · Taux en vigueur à la date d&apos;émission</p>}
          </div>

          {/* Périodicité de déclaration, assujettis uniquement.
              Distincte du régime ci-dessus : celui-là fixe le taux, celle-ci le
              calendrier de déclaration. La plateforme agréée l'exige pour
              l'e-reporting ; sans elle, les factures aux particuliers sont
              refusées. En franchise, il n'y a rien à déclarer : la question ne
              se pose pas et n'est donc pas posée. */}
          {selectedRegime.value !== "franchise" && (
            <div className="space-y-2 pt-1">
              <div className="text-sm font-medium text-ink">Périodicité de déclaration de TVA</div>
              <p className="text-xs text-gray-500">
                Transmise à la plateforme agréée : elle détermine le rythme auquel tes ventes aux
                particuliers sont déclarées à l&apos;administration. Sans elle, ces factures sont refusées.
              </p>
              <div className="grid gap-2 sm:grid-cols-3">
                {PERIODICITES_TVA.map((p) => (
                  <label key={p.value}
                    className={`flex items-center gap-2 p-3 rounded-xl border cursor-pointer transition-colors ${
                      profile.tva_periodicite === p.value
                        ? "border-indigo-500 bg-indigo-500/10" : "border-ds-border hover:border-zinc-600"
                    }`}>
                    <input type="radio" name="tva_periodicite" value={p.value}
                      checked={profile.tva_periodicite === p.value}
                      onChange={() => set("tva_periodicite", p.value)} className="accent-indigo-600" />
                    <span className="text-xs text-ink">{p.label}</span>
                  </label>
                ))}
              </div>
              {!profile.tva_periodicite && (
                <p className="text-xs text-amber-400/90">
                  Non renseignée : tes factures à des particuliers seront refusées par la plateforme agréée.
                </p>
              )}
            </div>
          )}
        </section>

        </>)}
        {vue === "legal" && (<>
        {/* Légal */}
        <section className="carte p-6 space-y-4">
          <h2 className="font-semibold text-ink">Informations légales</h2>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">SIRET <span className="text-gray-500">(14 chiffres)</span></label>
              <input value={profile.siret || ""} onChange={(e) => set("siret", e.target.value)} placeholder="123 456 789 00012" className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-1">N° TVA intracommunautaire <span className="text-gray-500">(si assujetti)</span></label>
              <input value={profile.tva_number || ""} onChange={(e) => set("tva_number", e.target.value)} placeholder="FR12345678901"
                disabled={selectedRegime.value === "franchise"} className={`${inputCls} disabled:opacity-50`} />
              {selectedRegime.value === "franchise" && <p className="text-xs text-gray-500 mt-1">Non applicable en franchise de TVA</p>}
            </div>
          </div>
        </section>

        </>)}
        {vue === "documents" && (<>
        {/* Apparence */}
        {canName(profile.plan, "accentColor") ? (
          <SectionRepliable id="documents" titre="Apparence des documents" sousTitre="Choisis le style de tes devis et factures envoyés aux clients.">
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-2">Modèle des devis et des factures</label>
              <div className="grid grid-cols-3 gap-4">
                {[
                  { value: "classic", label: "Classique" },
                  { value: "modern",  label: "Moderne" },
                  { value: "epure",   label: "Épuré" },
                ].map((t) => {
                  const selected = (profile.proposal_template || "classic") === t.value;
                  const color = profile.proposal_color || "#4f46e5";
                  return (
                    <button key={t.value} type="button"
                      onClick={() => set("proposal_template" as keyof Profile, t.value)}
                      className={`relative rounded-xl border-2 p-3 transition-all text-left ${selected ? "border-indigo-500 bg-indigo-500/10" : "border-ds-border hover:border-zinc-600"}`}>
                      <div className="rounded-md bg-ds-bg border border-ds-border overflow-hidden aspect-3/4 p-3 mb-3">
                        {/* Vignettes fidèles aux trois modèles des devis ET des factures
                            (lib/invoice-pdf.tsx, FeuilleDocument) : Classique en aplats,
                            Moderne avec une bande en tête, Épuré sans aplat. */}
                        {t.value === "classic" && (
                          <div className="h-full flex flex-col">
                            <div className="text-[11px] font-bold tracking-wide mb-2" style={{ color }}>FACTURE</div>
                            <div className="flex justify-between gap-2 mb-2.5">
                              <div className="space-y-1"><div className="h-1.5 w-14 rounded-sm bg-ink/25" /><div className="h-1 w-10 rounded-sm bg-ink/15" /></div>
                              <div className="space-y-1 flex flex-col items-end"><div className="h-1.5 w-12 rounded-sm bg-ink/25" /><div className="h-1 w-8 rounded-sm bg-ink/15" /></div>
                            </div>
                            <div className="h-2.5 rounded-xs" style={{ backgroundColor: color }} />
                            <div className="space-y-1.5 mt-2">
                              <div className="h-1.5 w-full rounded-sm bg-ink/10" />
                              <div className="h-1.5 w-full rounded-sm bg-ink/10" />
                            </div>
                            <div className="mt-auto flex justify-end"><div className="h-3 w-16 rounded-xs" style={{ backgroundColor: color }} /></div>
                          </div>
                        )}
                        {t.value === "modern" && (
                          <div className="h-full flex flex-col">
                            <div className="-mx-3 -mt-3 mb-2.5 px-3 py-2.5 flex items-center" style={{ backgroundColor: color }}>
                              <span className="text-[11px] font-bold tracking-wide" style={{ color: "#ffffff" }}>FACTURE</span>
                            </div>
                            <div className="flex justify-between gap-2 mb-2.5">
                              <div className="space-y-1"><div className="h-1.5 w-14 rounded-sm bg-ink/25" /><div className="h-1 w-10 rounded-sm bg-ink/15" /></div>
                              <div className="space-y-1 flex flex-col items-end"><div className="h-1.5 w-12 rounded-sm bg-ink/25" /><div className="h-1 w-8 rounded-sm bg-ink/15" /></div>
                            </div>
                            <div className="h-2.5 rounded-xs" style={{ backgroundColor: color }} />
                            <div className="space-y-1.5 mt-2">
                              <div className="h-1.5 w-full rounded-sm bg-ink/10" />
                              <div className="h-1.5 w-full rounded-sm bg-ink/10" />
                            </div>
                            <div className="mt-auto flex justify-end"><div className="h-3 w-16 rounded-xs" style={{ backgroundColor: color }} /></div>
                          </div>
                        )}
                        {t.value === "epure" && (
                          <div className="h-full flex flex-col">
                            <div className="text-[11px] font-bold tracking-wide" style={{ color }}>FACTURE</div>
                            <div className="h-px my-2" style={{ backgroundColor: color }} />
                            <div className="flex justify-between gap-2 mb-2.5">
                              <div className="space-y-1"><div className="h-1.5 w-14 rounded-sm bg-ink/25" /><div className="h-1 w-10 rounded-sm bg-ink/15" /></div>
                              <div className="space-y-1 flex flex-col items-end"><div className="h-1.5 w-12 rounded-sm bg-ink/25" /><div className="h-1 w-8 rounded-sm bg-ink/15" /></div>
                            </div>
                            <div className="h-px bg-ink/20" />
                            <div className="space-y-1.5 mt-2">
                              <div className="h-1.5 w-full rounded-sm bg-ink/10" />
                              <div className="h-1.5 w-full rounded-sm bg-ink/10" />
                            </div>
                            <div className="mt-auto flex justify-end"><div className="h-0.5 w-16" style={{ backgroundColor: color }} /></div>
                          </div>
                        )}
                      </div>
                      <div className="text-xs font-semibold text-gray-300">{t.label}</div>
                      {selected && <div className="absolute top-2 right-2 w-4 h-4 rounded-full bg-indigo-500 flex items-center justify-center"><span className="text-ink text-xs">✓</span></div>}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-400 mb-2">Couleur d&apos;accent</label>
              <div className="flex items-center gap-2 flex-wrap">
                {["#4f46e5", "#2563eb", "#0891b2", "#059669", "#d97706", "#dc2626", "#7c3aed", "#0f172a"].map((c) => (
                  <button key={c} type="button" onClick={() => set("proposal_color" as keyof Profile, c)}
                    className="w-8 h-8 rounded-full border-2 transition-all"
                    style={{ backgroundColor: c, borderColor: (profile.proposal_color || "#4f46e5") === c ? "#a5b4fc" : "transparent", transform: (profile.proposal_color || "#4f46e5") === c ? "scale(1.15)" : "scale(1)" }} />
                ))}
                <div className="flex items-center gap-1.5 ml-1">
                  <input type="color" value={profile.proposal_color || "#4f46e5"}
                    onChange={(e) => set("proposal_color" as keyof Profile, e.target.value)}
                    className="w-8 h-8 rounded-sm cursor-pointer border border-ds-border" />
                  <span className="text-xs text-gray-500">Personnalisée</span>
                </div>
              </div>
            </div>
          </SectionRepliable>
        ) : (
          <section className="bg-ds-elevated border border-ds-border rounded-xl p-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="font-semibold text-gray-300">Apparence des documents</h2>
                <p className="text-xs text-gray-500 mt-0.5">Templates personnalisés, couleur d&apos;accent : disponible dès le plan Solo.</p>
              </div>
              <span className="shrink-0 text-xs font-semibold bg-indigo-500/20 text-indigo-300 px-2.5 py-1 rounded-full">Solo</span>
            </div>
          </section>
        )}

        </>)}
        {error && <p className="text-red-400 text-sm">{error}</p>}
        <div className="flex justify-end pt-1">
          <button type="submit" disabled={saving}
            className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-ink rounded-lg px-6 py-2.5 text-sm font-semibold transition-colors">
            {saving ? "Enregistrement…" : saved ? "✓ Enregistré !" : "Enregistrer le profil"}
          </button>
        </div>
      </form>
      )}

      {vue === "sous-domaine" && (<>
      {/* ── Sous-domaine ── */}
      {canName(profile.plan, "subdomain") ? (
        <SectionRepliable id="sous-domaine" titre="Sous-domaine personnalisé" sousTitre={<>Tes devis seront accessibles via <span className="text-indigo-400 font-mono">ton-nom.getdeviso.fr</span>.</>}>
          {profile.subdomain && (
            <div className="flex items-center gap-2 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
              <span className="text-emerald-400 text-sm">✓</span>
              <span className="text-sm text-emerald-300 font-mono">{profile.subdomain}.getdeviso.fr</span>
              <span className="text-xs text-emerald-500 ml-1">· Actif</span>
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">Choisir un sous-domaine</label>
            <div className="flex items-center">
              <div className="relative flex-1">
                <input type="text" value={subdomainInput} onChange={(e) => handleSubdomainChange(e.target.value)}
                  placeholder="mon-agence" maxLength={30}
                  className={`w-full bg-ds-bg border rounded-l-lg px-3 py-2.5 text-sm text-ink placeholder:text-gray-600 focus:outline-hidden focus:ring-1 transition-colors ${ subdomainStatus === "available" ? "border-emerald-500 focus:ring-emerald-500/30" : subdomainStatus === "taken" || subdomainStatus === "invalid" ? "border-red-500 focus:ring-red-500/30" : "border-ds-border focus:border-indigo-500 focus:ring-indigo-500/30" }`} />
                {subdomainStatus === "checking" && (
                  <div className="absolute right-3 top-1/2 -translate-y-1/2">
                    <div className="w-3.5 h-3.5 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin" />
                  </div>
                )}
              </div>
              <div className="bg-ds-elevated border border-l-0 border-ds-border rounded-r-lg px-3 py-2.5 text-sm text-gray-400 whitespace-nowrap">.getdeviso.fr</div>
            </div>
            {subdomainStatus === "available" && <p className="text-xs text-emerald-400 mt-1.5">✓ Disponible !</p>}
            {subdomainStatus === "taken" && <p className="text-xs text-red-400 mt-1.5">✗ Ce sous-domaine est déjà pris.</p>}
            {subdomainStatus === "invalid" && <p className="text-xs text-red-400 mt-1.5">Format invalide : 3 à 30 caractères, lettres, chiffres et tirets.</p>}
            {subdomainSaved && <p className="text-xs text-emerald-400 mt-1.5">✓ Sous-domaine enregistré !</p>}
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={handleSaveSubdomain} disabled={savingSubdomain || !canSaveSubdomain}
              className="px-4 py-2 bg-indigo-600 text-ink text-sm font-semibold rounded-lg hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
              {savingSubdomain ? "Enregistrement…" : "Enregistrer"}
            </button>
            {profile.subdomain && (
              <button type="button" onClick={() => { setSubdomainInput(""); setSubdomainStatus("idle"); handleSaveSubdomain(); }}
                className="px-4 py-2 border border-ds-border text-gray-400 text-sm rounded-lg hover:bg-ds-elevated transition-colors">
                Supprimer
              </button>
            )}
          </div>
          <p className="text-xs text-gray-500 border-t border-ds-border pt-3">
            Le lien de partage de tes devis utilisera automatiquement ce sous-domaine.
          </p>
        </SectionRepliable>
      ) : (
        <section className="bg-ds-elevated border border-ds-border rounded-xl p-5 mt-6">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-semibold text-gray-300">Sous-domaine personnalisé</h2>
              <p className="text-xs text-gray-500 mt-0.5">Partage tes devis via <span className="font-mono">ton-nom.getdeviso.fr</span> : disponible dès le plan Solo.</p>
            </div>
            <span className="shrink-0 text-xs font-semibold bg-indigo-500/20 text-indigo-300 px-2.5 py-1 rounded-full">Solo</span>
          </div>
        </section>
      )}


      </>)}
      {vue === "relances" && (<>
      {/* ── Relances programmables ── */}
      {canName(profile.plan, "remindersCustom") ? (
        <SectionRepliable id="relances" titre="Relances automatiques" sousTitre="Définis tes propres délais de relance (en jours après envoi) et un message personnalisé inclus dans chaque email.">

          {/* Intervalles */}
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-2">
              Délais de relance <span className="text-gray-600">(jours après envoi)</span>
            </label>
            <div className="flex flex-wrap gap-2 mb-3">
              {reminderIntervals.map((day) => (
                <span key={day} className="inline-flex items-center gap-1.5 bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-sm font-medium px-3 py-1 rounded-full">
                  J+{day}
                  <button type="button" onClick={() => removeInterval(day)}
                    className="text-indigo-400 hover:text-red-400 transition-colors leading-none ml-0.5">
                    ×
                  </button>
                </span>
              ))}
              {reminderIntervals.length === 0 && (
                <span className="text-xs text-gray-500 italic">Aucun délai configuré : relances désactivées</span>
              )}
            </div>
            <div className="flex gap-2">
              <input
                type="number"
                min="1"
                max="365"
                value={intervalInput}
                onChange={(e) => setIntervalInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addInterval())}
                placeholder="ex: 5"
                className="w-28 bg-ds-bg border border-ds-border text-ink placeholder:text-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-hidden focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30"
              />
              <button type="button" onClick={addInterval}
                disabled={!intervalInput || reminderIntervals.length >= 10}
                className="px-3 py-2 bg-ds-elevated border border-ds-border text-gray-300 text-sm rounded-lg hover:bg-zinc-700 disabled:opacity-40 transition-colors">
                + Ajouter J+{intervalInput || "…"}
              </button>
            </div>
            <p className="text-xs text-gray-600 mt-1.5">Maximum 10 délais · Entre 1 et 365 jours</p>
          </div>

          {/* Message personnalisé */}
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">
              Message personnalisé <span className="text-gray-600">(optionnel)</span>
            </label>
            <textarea
              value={reminderMessage}
              onChange={(e) => setReminderMessage(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Bonjour, je me permets de vous relancer concernant ce devis. N'hésitez pas à me contacter si vous avez des questions."
              className="w-full bg-ds-bg border border-ds-border text-ink placeholder:text-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-hidden focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30 resize-none"
            />
            <div className="flex justify-between items-center mt-1">
              <p className="text-xs text-gray-600">Affiché en encadré vert dans l&apos;email de relance</p>
              <p className="text-xs text-gray-600">{reminderMessage.length}/500</p>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button type="button" onClick={handleSaveReminders} disabled={savingReminders}
              className="px-4 py-2 bg-indigo-600 text-ink text-sm font-semibold rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors">
              {savingReminders ? "Enregistrement…" : "Enregistrer"}
            </button>
            {remindersSaved && <span className="text-xs text-emerald-400">✓ Relances enregistrées !</span>}
          </div>

          <div className="bg-ds-elevated border border-ds-border rounded-lg px-4 py-3">
            <p className="text-xs text-gray-500 leading-relaxed">
              <strong className="text-gray-400">Exemple :</strong> avec J+2, J+7, J+30 : le client reçoit une relance 2 jours, 7 jours, puis 30 jours après l&apos;envoi du devis.
              Les relances s&apos;arrêtent automatiquement dès que le devis est signé ou refusé.
            </p>
          </div>
        </SectionRepliable>
      ) : (
        <section className="bg-ds-elevated border border-ds-border rounded-xl p-5 mt-6">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-semibold text-gray-300">Relances automatiques personnalisées</h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Choisis tes délais (J+2, J+10…) et un message sur-mesure : disponible dès le plan Solo.
              </p>
            </div>
            <span className="shrink-0 text-xs font-semibold bg-indigo-500/20 text-indigo-300 px-2.5 py-1 rounded-full">Solo</span>
          </div>
        </section>
      )}

      </>)}
      {vue === "chorus" && (<>
      {/* ── Chorus Pro (B2G, Réforme 2026) ── */}
      <SectionRepliable
        id="chorus"
        titre="Chorus Pro"
        droite={<span className="text-xs font-semibold bg-blue-500/15 text-blue-300 border border-blue-500/20 px-2 py-0.5 rounded-full">Réforme 2026 · B2G</span>}
        sousTitre="Pour déposer tes factures auprès du service public (collectivités, ministères, hôpitaux) en un clic. Laisse vide si tu ne factures pas le secteur public."
      >

        <div className="bg-blue-500/5 border border-blue-500/15 rounded-lg px-4 py-3">
          <p className="text-xs text-blue-300 leading-relaxed">
            <strong>Prérequis :</strong> crée un compte technique sur{" "}
            <a href="https://chorus-pro.gouv.fr" target="_blank" rel="noopener noreferrer" className="underline hover:text-blue-200">
              chorus-pro.gouv.fr
            </a>{" "}
            → Mon compte → Gérer mes comptes techniques. L&apos;identifiant a le format{" "}
            <code className="bg-blue-500/10 px-1 rounded-sm">TECH_1_xxxxx@cpro.fr</code>.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">
              Identifiant compte technique
            </label>
            <input aria-label="Identifiant compte technique"
              type="text"
              value={chorusLogin}
              onChange={(e) => setChorusLogin(e.target.value)}
              placeholder="TECH_1_xxxxx@cpro.fr"
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">
              Mot de passe compte technique
            </label>
            <input aria-label="Mot de passe compte technique"
              type="password"
              value={chorusPassword}
              onChange={(e) => setChorusPassword(e.target.value)}
              placeholder={chorusPasswordDefini ? "Enregistré (laisse vide pour le garder)" : "Mot de passe du compte technique"}
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">
              ID structure (idFournisseur)
            </label>
            <input aria-label="ID structure (idFournisseur)"
              type="number"
              value={chorusFournisseurId}
              onChange={(e) => setChorusFournisseurId(e.target.value)}
              placeholder="ex: 26262962"
              className={inputCls}
            />
            <p className="text-xs text-gray-600 mt-1">Chorus Pro → Mes structures → colonne ID</p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">
              Code coordonnées bancaires
            </label>
            <input aria-label="Code coordonnées bancaires"
              type="number"
              value={chorusBankCode}
              onChange={(e) => setChorusBankCode(e.target.value)}
              placeholder="ex: 144050"
              className={inputCls}
            />
            <p className="text-xs text-gray-600 mt-1">Chorus Pro → Mes structures → Coordonnées bancaires</p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-400 mb-1.5">
              ID utilisateur courant <span className="text-gray-600">(optionnel)</span>
            </label>
            <input
              type="number"
              value={chorusUserId}
              onChange={(e) => setChorusUserId(e.target.value)}
              placeholder="ex: 65336344681929"
              className={inputCls}
            />
            <p className="text-xs text-gray-600 mt-1">Chorus Pro → Mon compte → Informations personnelles</p>
          </div>
        </div>

        <div className="flex items-center gap-3 pt-1">
          <button type="button" onClick={handleSaveChorus} disabled={savingChorus}
            className="px-4 py-2 bg-indigo-600 text-ink text-sm font-semibold rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors">
            {savingChorus ? "Enregistrement…" : "Enregistrer"}
          </button>
          {chorusSaved && <span className="text-xs text-emerald-400">✓ Connexion Chorus Pro enregistrée !</span>}
        </div>
      </SectionRepliable>

      </>)}
      {vue === "cgv" && (<>
      {/* ── CGV ── */}
      <SectionRepliable
        id="cgv"
        titre="Conditions Générales de Vente"
        sousTitre="Rédigées une fois, annexées automatiquement à chaque devis PDF. Le client voit la mention « Acceptation de ce devis vaut acceptation des CGV ci-jointes »."
      >
        {!cgvText && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setCgvText(DEFAULT_CGV)}
              className="text-xs text-indigo-400 hover:text-indigo-300 border border-indigo-500/30 px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap"
            >
              Utiliser le modèle
            </button>
          </div>
        )}
        <textarea
          value={cgvText}
          onChange={(e) => setCgvText(e.target.value)}
          rows={14}
          placeholder="Rédige tes conditions générales de vente ici, ou clique sur « Utiliser le modèle » pour partir d'une base complète…"
          className="w-full bg-ds-bg border border-ds-border text-ink placeholder:text-gray-600 rounded-lg px-3 py-2.5 text-sm focus:outline-hidden focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30 resize-y mt-3 font-mono leading-relaxed"
        />
        <div className="flex items-center gap-3 mt-3">
          <button
            type="button"
            onClick={handleSaveCgv}
            disabled={savingCgv}
            className="px-4 py-2 bg-indigo-600 text-ink text-sm font-semibold rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors"
          >
            {savingCgv ? "Enregistrement…" : "Enregistrer"}
          </button>
          {cgvText && (
            <button
              type="button"
              onClick={() => setCgvText("")}
              className="text-xs text-gray-600 hover:text-gray-400 transition-colors"
            >
              Supprimer les CGV
            </button>
          )}
          {cgvSaved && <span className="text-xs text-emerald-400">✓ CGV enregistrées !</span>}
        </div>
      </SectionRepliable>

      </>)}
      {vue === "raccordement" && (<>
      <SuperPdpCard />
      </>)}
      {vue === "comptable" && (<>
      <SectionRepliable
        id="comptable"
        titre="Expert-comptable"
        sousTitre="Donne un accès gratuit en lecture seule à ton comptable (devis, factures, exports FEC). Il n'occupe aucune place dans ton équipe."
      >
        <ComptableAcces />
      </SectionRepliable>
      </>)}
        </div>
      </div>
    </div>
  );
}
