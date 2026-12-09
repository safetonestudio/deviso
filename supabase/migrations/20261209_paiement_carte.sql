-- Paiement par carte des factures, par Stripe Connect (décision de Selim, 09/12/2026).
--
-- Montage : chaque utilisateur a SON compte Stripe, connecté à la plateforme
-- Deviso ; les paiements sont créés directement sur ce compte (« direct
-- charges »), Stripe y prélève ses frais, Deviso ne prend aucune commission et
-- ne détient jamais les fonds. Étude : docs/reference/paiement-carte-etude-2026-12-09.md.
--
-- Tables écrites par le SERVEUR SEUL (client d'administration) : aucune
-- politique d'écriture pour `authenticated`. Les utilisateurs de l'espace les
-- lisent (affichage), jamais ne les modifient : un statut « payé », des frais,
-- un versement se constatent chez Stripe, ils ne se déclarent pas.

-- ── Compte Stripe connecté de l'espace ──────────────────────────────────────
-- Une ligne par espace ET par monde (test / réel) : un compte de test et un
-- compte réel coexistent sans jamais s'effacer (revue du 09/12 : supprimer la
-- ligne d'un monde rendait orphelins les paiements de ses sessions encore
-- ouvertes).
CREATE TABLE IF NOT EXISTS public.stripe_comptes_connectes (
  -- Identifiant de l'ESPACE (titulaire), pas de la personne connectée.
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  livemode boolean NOT NULL,
  stripe_account_id text NOT NULL UNIQUE,
  charges_enabled boolean NOT NULL DEFAULT false,
  payouts_enabled boolean NOT NULL DEFAULT false,
  details_submitted boolean NOT NULL DEFAULT false,
  -- Réglages de l'utilisateur.
  carte_active boolean NOT NULL DEFAULT true,
  -- Au-delà de ce montant TTC, la carte n'est pas proposée (NULL = sans plafond).
  carte_plafond numeric(12,2) CHECK (carte_plafond IS NULL OR carte_plafond > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, livemode)
);

ALTER TABLE public.stripe_comptes_connectes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lecture_espace ON public.stripe_comptes_connectes;
CREATE POLICY lecture_espace ON public.stripe_comptes_connectes FOR SELECT TO authenticated
  USING (user_id IN (SELECT public.accessible_workspace_ids()));

-- ── Paiements par carte constatés ───────────────────────────────────────────
-- Une ligne par session de paiement réussie : paiement (client → compte
-- d'attente) et frais, dans l'export comptable.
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

-- ── Versements de Stripe vers la banque de l'utilisateur ────────────────────
-- Le montant EXACT du virement reçu (qui peut regrouper des paiements d'autres
-- périodes, et des ventes faites hors Deviso) et sa date d'arrivée : l'écriture
-- de banque de l'export est celle-ci, pour se retrouver telle quelle au relevé.
CREATE TABLE IF NOT EXISTS public.versements_carte (
  payout_id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  stripe_account_id text NOT NULL,
  livemode boolean NOT NULL,
  montant numeric(12,2) NOT NULL,
  arrive_le timestamptz NOT NULL,
  -- paid | failed : un versement échoué après coup ne compte plus.
  statut text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS versements_carte_user ON public.versements_carte(user_id, arrive_le);

ALTER TABLE public.versements_carte ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lecture_espace ON public.versements_carte;
CREATE POLICY lecture_espace ON public.versements_carte FOR SELECT TO authenticated
  USING (user_id IN (SELECT public.accessible_workspace_ids()));

-- ── Choix par facture ───────────────────────────────────────────────────────
-- Retirer la carte d'une facture précise (par défaut, elle est proposée dès que
-- l'espace l'a activée). Pas du contenu de facture : modifiable après
-- l'émission. Mais c'est un acte d'envoi : un membre doit avoir le droit
-- « envoyer une facture », gardé ici en base et pas seulement par la route
-- (revue du 09/12), par un déclencheur dédié qui ne touche pas invoices_integrite.
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS carte_retiree boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.invoices_carte_retiree()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF NEW.carte_retiree IS DISTINCT FROM OLD.carte_retiree
     AND NOT COALESCE(auth.uid() = OLD.user_id, false)
     AND NOT public.membre_peut(OLD.user_id, 'envoyer_facture') THEN
    RAISE EXCEPTION 'Facture : retirer ou remettre la carte exige le droit « envoyer une facture »' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invoices_carte_retiree ON public.invoices;
CREATE TRIGGER invoices_carte_retiree BEFORE UPDATE OF carte_retiree ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoices_carte_retiree();
