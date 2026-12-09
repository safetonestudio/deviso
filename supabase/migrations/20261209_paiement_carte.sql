-- Paiement par carte des factures, par Stripe Connect (décision de Selim, 09/12/2026).
--
-- Montage : chaque utilisateur a SON compte Stripe, connecté à la plateforme
-- Deviso ; les paiements sont créés directement sur ce compte (« direct
-- charges »), Stripe y prélève ses frais, Deviso ne prend aucune commission et
-- ne détient jamais les fonds. Étude : docs/reference/paiement-carte-etude-2026-12-09.md.
--
-- Deux tables écrites par le SERVEUR SEUL (client d'administration) : aucune
-- politique d'écriture pour `authenticated`. Les utilisateurs de l'espace les
-- lisent (affichage), jamais ne les modifient : un statut « payé » ou des frais
-- se constatent chez Stripe, ils ne se déclarent pas.

-- ── Compte Stripe connecté de l'espace ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.stripe_comptes_connectes (
  -- Identifiant de l'ESPACE (titulaire), pas de la personne connectée.
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  stripe_account_id text NOT NULL UNIQUE,
  -- Un compte de test n'est jamais utilisé avec la clé réelle, et inversement.
  livemode boolean NOT NULL,
  charges_enabled boolean NOT NULL DEFAULT false,
  payouts_enabled boolean NOT NULL DEFAULT false,
  details_submitted boolean NOT NULL DEFAULT false,
  -- Réglages de l'utilisateur.
  carte_active boolean NOT NULL DEFAULT true,
  -- Au-delà de ce montant TTC, la carte n'est pas proposée (NULL = sans plafond).
  carte_plafond numeric(12,2) CHECK (carte_plafond IS NULL OR carte_plafond > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.stripe_comptes_connectes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lecture_espace ON public.stripe_comptes_connectes;
CREATE POLICY lecture_espace ON public.stripe_comptes_connectes FOR SELECT TO authenticated
  USING (user_id IN (SELECT public.accessible_workspace_ids()));

-- ── Paiements par carte constatés ───────────────────────────────────────────
-- Une ligne par session de paiement réussie. Les dates servent aux trois
-- écritures comptables : paiement (client → compte d'attente), frais, versement
-- en banque (compte d'attente → banque).
CREATE TABLE IF NOT EXISTS public.paiements_carte (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  stripe_account_id text NOT NULL,
  livemode boolean NOT NULL,
  checkout_session_id text NOT NULL UNIQUE,
  payment_intent_id text UNIQUE,
  charge_id text UNIQUE,
  montant numeric(12,2) NOT NULL,
  devise text NOT NULL DEFAULT 'eur',
  frais numeric(12,2),
  net numeric(12,2),
  paye_le timestamptz NOT NULL,
  disponible_le timestamptz,
  payout_id text,
  verse_le timestamptz,
  rembourse_montant numeric(12,2) NOT NULL DEFAULT 0,
  rembourse_le timestamptz,
  litige_le timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS paiements_carte_invoice ON public.paiements_carte(invoice_id);
CREATE INDEX IF NOT EXISTS paiements_carte_user ON public.paiements_carte(user_id);
CREATE INDEX IF NOT EXISTS paiements_carte_payout ON public.paiements_carte(payout_id);

ALTER TABLE public.paiements_carte ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lecture_espace ON public.paiements_carte;
CREATE POLICY lecture_espace ON public.paiements_carte FOR SELECT TO authenticated
  USING (user_id IN (SELECT public.accessible_workspace_ids()));

-- ── Choix par facture ───────────────────────────────────────────────────────
-- Retirer la carte d'une facture précise (par défaut, elle est proposée dès que
-- l'espace l'a activée). Ce n'est pas du contenu de facture : modifiable après
-- l'émission, le déclencheur invoices_integrite ne le couvre pas.
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS carte_retiree boolean NOT NULL DEFAULT false;
