-- Revue du 01/12/2026 : les règles des factures et des devis tiennent EN BASE.
--
-- Constat (scripts/e2e/matrice-base.mjs, en production sur un compte de
-- démonstration) : la clé publique Supabase est dans le navigateur et le jeton
-- de session dans le cookie. Un utilisateur connecté peut donc écrire dans les
-- tables sans passer par l'application, et la base laissait faire :
--   - changer le montant et le NUMÉRO d'une facture payée ;
--   - remettre une facture payée en brouillon, en créer une déjà « payée » ;
--   - inventer un dépôt Chorus Pro ou un statut de la Plateforme Agréée ;
--   - pour un membre : marquer une facture envoyée sans en avoir le droit, ou
--     lui faire quitter « payée » (titulaire seul dans les routes).
--
-- Principe : la base ne fait plus confiance à l'application. Des déclencheurs
-- appliquent les règles pour les rôles `authenticated` et `anon`, quel que
-- soit le chemin (route, appel direct de l'API REST). Le client
-- d'administration (`service_role`), qui porte les écritures des plateformes,
-- des crons, de la signature publique et du webhook Stripe, n'est pas concerné.
--
-- Décision du 01/12/2026 (Selim : « mets en place le bon fonctionnement, sur
-- tous les aspects ») tranchant D2 : une facture est FIGÉE dès qu'elle est
-- émise, c'est-à-dire dès qu'elle n'est plus un brouillon. C'est la règle
-- fiscale : une facture émise ne se modifie ni ne se supprime, elle se corrige
-- par un avoir (art. 242 nonies A et 289 du CGI). L'écran ne modifiait de toute
-- façon jamais le contenu d'une facture après sa création ; seules des
-- écritures directes le pouvaient.
--
-- FACTURES
--   0. Création réservée au serveur : la politique d'insertion des
--      utilisateurs est retirée. Les routes de création et d'avoir insèrent
--      par le client d'administration, avec le numéro tiré de la séquence ;
--      un appel direct ne peut plus choisir son numéro.
--   1. Colonnes du serveur : identité (id, user_id, created_by, created_at),
--      numéro, état chez les tiers (superpdp_*, chorus_pro_*). Jamais
--      modifiables par l'utilisateur.
--   2. Facture figée (émise, transmise ou déposée) : contenu inchangeable, ne
--      redevient pas brouillon, ne passe pas « annulée » (on annule par un
--      avoir, sinon elle sortirait du FEC sans contrepartie), ne se supprime pas.
--   3. Actes : encaisser, quitter « payée », toucher à la date ou au mode de
--      règlement sont au titulaire seul ; passer à « envoyée » ou changer le
--      lien de paiement (repris dans les relances) exige le droit
--      `envoyer_facture` pour un membre.
--
-- DEVIS
--   1. Colonnes du serveur : identité, lien public, piste de signature
--      (signed_at, signer_*, signature_hash), approbation, date de lecture.
--   2. Seule la signature du client (route publique, serveur) rend un devis
--      « signé ». Un devis signé ne quitte plus cet état, son contenu ne
--      change plus (l'empreinte de signature porte sur ce contenu) et il ne
--      se supprime pas.
--   3. Passer à « envoyé » exige le droit `envoyer_devis` pour un membre.

-- Droit d'un membre sur un acte, lu par le serveur (la lecture de
-- team_members ne dépend ainsi pas des politiques RLS de l'appelant).
CREATE OR REPLACE FUNCTION public.membre_peut(p_owner uuid, p_acte text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE((
    SELECT (tm.permissions ->> p_acte) = 'true'
      FROM public.team_members tm
     WHERE tm.member_id = auth.uid() AND tm.owner_id = p_owner
       AND tm.status = 'active' AND tm.role IS DISTINCT FROM 'comptable'
     LIMIT 1), false);
$$;
REVOKE ALL ON FUNCTION public.membre_peut(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.membre_peut(uuid, text) TO authenticated;

-- ── Factures ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.invoices_integrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  titulaire boolean;
  figee boolean;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status IS DISTINCT FROM 'draft' OR OLD.superpdp_invoice_id IS NOT NULL OR OLD.chorus_pro_ref IS NOT NULL THEN
      RAISE EXCEPTION 'Facture émise : elle ne se supprime pas, établissez un avoir' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft'
       OR NEW.paid_at IS NOT NULL OR NEW.payment_mode IS NOT NULL
       OR NEW.superpdp_invoice_id IS NOT NULL OR NEW.superpdp_status IS NOT NULL
       OR NEW.superpdp_status_date IS NOT NULL OR NEW.superpdp_error IS NOT NULL
       OR NEW.superpdp_encaisse_at IS NOT NULL OR NEW.superpdp_emission_debutee_at IS NOT NULL
       OR NEW.chorus_pro_ref IS NOT NULL OR NEW.chorus_pro_submitted_at IS NOT NULL
       OR NEW.chorus_pro_status IS NOT NULL OR NEW.chorus_pro_status_date IS NOT NULL
       OR NEW.chorus_pro_motif_rejet IS NOT NULL OR NEW.chorus_pro_depot_debute_at IS NOT NULL THEN
      RAISE EXCEPTION 'Facture : une facture naît brouillon, sans encaissement ni état chez les tiers' USING ERRCODE = '42501';
    END IF;
    IF NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Facture : l''auteur est l''utilisateur connecté' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- 1. Colonnes du serveur.
  IF (NEW.id, NEW.user_id, NEW.created_by, NEW.created_at, NEW.invoice_number)
       IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.created_by, OLD.created_at, OLD.invoice_number)
     OR (NEW.superpdp_invoice_id, NEW.superpdp_status, NEW.superpdp_status_date, NEW.superpdp_error,
         NEW.superpdp_encaisse_at, NEW.superpdp_emission_debutee_at, NEW.superpdp_adresse_source)
       IS DISTINCT FROM (OLD.superpdp_invoice_id, OLD.superpdp_status, OLD.superpdp_status_date, OLD.superpdp_error,
         OLD.superpdp_encaisse_at, OLD.superpdp_emission_debutee_at, OLD.superpdp_adresse_source)
     OR (NEW.chorus_pro_ref, NEW.chorus_pro_submitted_at, NEW.chorus_pro_status, NEW.chorus_pro_status_date,
         NEW.chorus_pro_motif_rejet, NEW.chorus_pro_depot_debute_at)
       IS DISTINCT FROM (OLD.chorus_pro_ref, OLD.chorus_pro_submitted_at, OLD.chorus_pro_status, OLD.chorus_pro_status_date,
         OLD.chorus_pro_motif_rejet, OLD.chorus_pro_depot_debute_at) THEN
    RAISE EXCEPTION 'Facture : numéro, propriétaire et état chez les tiers sont écrits par le serveur seul' USING ERRCODE = '42501';
  END IF;

  -- 2. Facture figée dès l'émission.
  figee := OLD.status IS DISTINCT FROM 'draft' OR OLD.superpdp_invoice_id IS NOT NULL OR OLD.chorus_pro_ref IS NOT NULL;
  IF figee THEN
    IF NEW.status IN ('draft', 'cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Facture émise : elle ne redevient pas brouillon et ne s''annule que par un avoir' USING ERRCODE = '42501';
    END IF;
    IF (NEW.items, NEW.total_ht, NEW.total_ttc, NEW.tva_rate, NEW.issue_date, NEW.due_date,
        NEW.payment_terms, NEW.notes, NEW.invoice_type, NEW.deposit_percentage, NEW.linked_invoice_id,
        NEW.operation_category, NEW.payment_on_debit, NEW.type_code, NEW.proposal_id, NEW.language,
        NEW.client_name, NEW.client_email, NEW.client_company, NEW.client_siren, NEW.client_vat_number,
        NEW.client_address, NEW.client_street, NEW.client_postcode, NEW.client_city, NEW.client_country,
        NEW.client_directory_address, NEW.delivery_address,
        NEW.seller_name, NEW.seller_company, NEW.seller_siren, NEW.seller_tva_number, NEW.seller_address,
        NEW.seller_street, NEW.seller_postcode, NEW.seller_city, NEW.seller_country)
       IS DISTINCT FROM
       (OLD.items, OLD.total_ht, OLD.total_ttc, OLD.tva_rate, OLD.issue_date, OLD.due_date,
        OLD.payment_terms, OLD.notes, OLD.invoice_type, OLD.deposit_percentage, OLD.linked_invoice_id,
        OLD.operation_category, OLD.payment_on_debit, OLD.type_code, OLD.proposal_id, OLD.language,
        OLD.client_name, OLD.client_email, OLD.client_company, OLD.client_siren, OLD.client_vat_number,
        OLD.client_address, OLD.client_street, OLD.client_postcode, OLD.client_city, OLD.client_country,
        OLD.client_directory_address, OLD.delivery_address,
        OLD.seller_name, OLD.seller_company, OLD.seller_siren, OLD.seller_tva_number, OLD.seller_address,
        OLD.seller_street, OLD.seller_postcode, OLD.seller_city, OLD.seller_country) THEN
      RAISE EXCEPTION 'Facture émise : son contenu ne change plus, établissez un avoir' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- 3. Actes.
  titulaire := COALESCE(auth.uid() = OLD.user_id, false);
  IF NOT titulaire THEN
    IF NEW.status IS DISTINCT FROM OLD.status AND (NEW.status IN ('paid', 'cancelled') OR OLD.status = 'paid')
       OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
       OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode THEN
      RAISE EXCEPTION 'Facture : encaisser ou annuler est réservé au titulaire' USING ERRCODE = '42501';
    END IF;
    IF ((NEW.status = 'sent' AND OLD.status IS DISTINCT FROM 'sent')
        OR (NEW.payment_link_url, NEW.stripe_payment_link_id) IS DISTINCT FROM (OLD.payment_link_url, OLD.stripe_payment_link_id))
       AND NOT public.membre_peut(OLD.user_id, 'envoyer_facture') THEN
      RAISE EXCEPTION 'Facture : envoyer ou changer le lien de paiement exige le droit « envoyer une facture »' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invoices_integrite ON public.invoices;
CREATE TRIGGER invoices_integrite
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoices_integrite();

-- ── Devis ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.proposals_integrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'signed' THEN
      RAISE EXCEPTION 'Devis signé : il ne se supprime pas' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft'
       OR NEW.signed_at IS NOT NULL OR NEW.signer_name IS NOT NULL OR NEW.signer_ip IS NOT NULL
       OR NEW.signer_user_agent IS NOT NULL OR NEW.signature_hash IS NOT NULL
       OR NEW.approval_status IS NOT NULL OR NEW.viewed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Devis : un devis naît brouillon, sans signature' USING ERRCODE = '42501';
    END IF;
    IF NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Devis : l''auteur est l''utilisateur connecté' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- 1. Colonnes du serveur.
  IF (NEW.id, NEW.user_id, NEW.created_by, NEW.created_at, NEW.share_token, NEW.viewed_at, NEW.approval_status,
      NEW.signed_at, NEW.signer_name, NEW.signer_ip, NEW.signer_user_agent, NEW.signature_hash)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.created_by, OLD.created_at, OLD.share_token, OLD.viewed_at, OLD.approval_status,
      OLD.signed_at, OLD.signer_name, OLD.signer_ip, OLD.signer_user_agent, OLD.signature_hash) THEN
    RAISE EXCEPTION 'Devis : signature, lien public et approbation sont écrits par le serveur seul' USING ERRCODE = '42501';
  END IF;

  -- 2. Signature.
  IF NEW.status = 'signed' AND OLD.status IS DISTINCT FROM 'signed' THEN
    RAISE EXCEPTION 'Devis : seule la signature du client le rend « signé »' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'signed' THEN
    IF NEW.status IS DISTINCT FROM 'signed' THEN
      RAISE EXCEPTION 'Devis signé : il le reste' USING ERRCODE = '42501';
    END IF;
    IF (NEW.title, NEW.description, NEW.items, NEW.total_ht, NEW.tva_rate, NEW.total_ttc, NEW.valid_until,
        NEW.payment_terms, NEW.notes, NEW.proposal_number, NEW.client_name, NEW.client_email, NEW.client_company,
        NEW.client_address, NEW.client_siren, NEW.client_street, NEW.client_postcode, NEW.client_city, NEW.client_country)
       IS DISTINCT FROM
       (OLD.title, OLD.description, OLD.items, OLD.total_ht, OLD.tva_rate, OLD.total_ttc, OLD.valid_until,
        OLD.payment_terms, OLD.notes, OLD.proposal_number, OLD.client_name, OLD.client_email, OLD.client_company,
        OLD.client_address, OLD.client_siren, OLD.client_street, OLD.client_postcode, OLD.client_city, OLD.client_country) THEN
      RAISE EXCEPTION 'Devis signé : son contenu ne change plus' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- 3. Actes.
  IF NOT COALESCE(auth.uid() = OLD.user_id, false)
     AND NEW.status = 'sent' AND OLD.status IS DISTINCT FROM 'sent'
     AND NOT public.membre_peut(OLD.user_id, 'envoyer_devis') THEN
    RAISE EXCEPTION 'Devis : envoyer exige le droit « envoyer un devis »' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS proposals_integrite ON public.proposals;
CREATE TRIGGER proposals_integrite
  BEFORE INSERT OR UPDATE OR DELETE ON public.proposals
  FOR EACH ROW EXECUTE FUNCTION public.proposals_integrite();

-- ── Création de facture réservée au serveur (règle 0) ───────────────────────
DROP POLICY IF EXISTS workspace_insert ON public.invoices;
