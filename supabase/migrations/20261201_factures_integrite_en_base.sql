-- Revue du 01/12/2026 : les règles de la facture tiennent aussi EN BASE.
--
-- Constat (scripts/e2e/matrice-base.mjs, en production sur un compte de
-- démonstration) : la clé publique Supabase est dans le navigateur et le jeton
-- de session dans le cookie. Un utilisateur connecté peut donc écrire dans la
-- table `invoices` sans passer par l'application, et la base laissait faire :
--   - changer le montant et le NUMÉRO d'une facture payée ;
--   - remettre une facture payée en brouillon (la route renvoie 409) ;
--   - inventer un dépôt Chorus Pro ou un statut de la Plateforme Agréée ;
--   - pour un membre de l'équipe : marquer une facture envoyée ou payée sans
--     en avoir le droit (les routes exigent `envoyer_facture` / le titulaire).
--
-- Correction : un déclencheur qui applique, pour les rôles `authenticated` et
-- `anon` seulement, EXACTEMENT les règles que les routes appliquent déjà. Il
-- n'en ajoute aucune (la question « une facture envoyée doit-elle rester
-- modifiable ? » est la décision D2, pas tranchée ici). Le client
-- d'administration (`service_role`), qui porte les écritures des plateformes,
-- des crons et du webhook Stripe, n'est pas concerné.
--
-- Règles :
--   1. Colonnes que seul le serveur écrit : identité de la ligne (id, user_id,
--      created_by, created_at), numéro, état chez les tiers (superpdp_*,
--      chorus_pro_*). Jamais modifiables par l'utilisateur ; à la création,
--      vides, et la facture naît brouillon.
--   2. Facture figée (transmise à la Plateforme Agréée, déposée sur Chorus Pro,
--      ou payée), même définition que app/api/invoices/[id]/route.ts : son
--      contenu ne change plus, et elle ne redevient pas brouillon.
--   3. Actes : encaisser, annuler, quitter « payée », toucher à la date ou au
--      mode de règlement sont au titulaire seul ; passer à « envoyée » exige le
--      droit `envoyer_facture` pour un membre. Mêmes règles que la route.

CREATE OR REPLACE FUNCTION public.invoices_integrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  titulaire boolean;
  peut_envoyer boolean;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft'
       OR NEW.paid_at IS NOT NULL
       OR NEW.superpdp_invoice_id IS NOT NULL OR NEW.superpdp_status IS NOT NULL
       OR NEW.superpdp_status_date IS NOT NULL OR NEW.superpdp_error IS NOT NULL
       OR NEW.superpdp_encaisse_at IS NOT NULL OR NEW.superpdp_emission_debutee_at IS NOT NULL
       OR NEW.chorus_pro_ref IS NOT NULL OR NEW.chorus_pro_submitted_at IS NOT NULL
       OR NEW.chorus_pro_status IS NOT NULL OR NEW.chorus_pro_status_date IS NOT NULL
       OR NEW.chorus_pro_motif_rejet IS NOT NULL OR NEW.chorus_pro_depot_debute_at IS NOT NULL THEN
      RAISE EXCEPTION 'Facture : une facture naît brouillon, sans état chez les tiers' USING ERRCODE = '42501';
    END IF;
    -- L'auteur d'une facture est celui qui la crée, pas un nom choisi.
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

  -- 2. Facture figée.
  IF OLD.superpdp_invoice_id IS NOT NULL OR OLD.chorus_pro_ref IS NOT NULL OR OLD.status = 'paid' THEN
    IF NEW.status = 'draft' THEN
      RAISE EXCEPTION 'Facture émise : elle ne redevient pas brouillon, créez un avoir' USING ERRCODE = '42501';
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
      RAISE EXCEPTION 'Facture émise : son contenu ne change plus, créez un avoir' USING ERRCODE = '42501';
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
    IF NEW.status = 'sent' AND OLD.status IS DISTINCT FROM 'sent' THEN
      SELECT COALESCE((tm.permissions ->> 'envoyer_facture')::boolean, false) INTO peut_envoyer
        FROM public.team_members tm
       WHERE tm.member_id = auth.uid() AND tm.owner_id = OLD.user_id
         AND tm.status = 'active' AND tm.role IS DISTINCT FROM 'comptable'
       LIMIT 1;
      IF NOT COALESCE(peut_envoyer, false) THEN
        RAISE EXCEPTION 'Facture : envoyer exige le droit « envoyer une facture »' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invoices_integrite ON public.invoices;
CREATE TRIGGER invoices_integrite
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoices_integrite();
