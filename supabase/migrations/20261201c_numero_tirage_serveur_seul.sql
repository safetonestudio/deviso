-- Suite de 20261201b_numero_a_l_emission.sql, appliquée APRÈS le déploiement
-- du code qui ne tire plus le numéro à la création (01/12/2026).
--
-- Tirer un numéro sans émettre de facture, c'est créer un trou dans la série
-- (CGI, ann. II, art. 242 nonies A). Seuls le serveur (client
-- d'administration) et les fonctions de la base (numeroter_facture, sous
-- SECURITY DEFINER) tirent désormais un numéro.
--
-- Cette migration pose aussi les garde-fous de invoices_integrite liés au
-- numéro (voir plus bas), qui ne tolèrent plus l'ancien code.
REVOKE EXECUTE ON FUNCTION public.next_invoice_number(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.next_acompte_number(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_invoice_number(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.next_acompte_number(uuid) TO service_role;

-- ── Intégrité : un numéro attribué ne disparaît plus ───────────────────
-- Reprend invoices_integrite (20261201_factures_integrite_en_base.sql) avec
-- quatre ajouts, marqués « numéro » :
--   - un brouillon numéroté ne se supprime pas (ce serait un trou) ;
--   - sa date d'émission et son type (donc sa série) ne changent plus ;
--   - une création directe ne peut pas porter de numéro ;
--   - une facture annulée ne revient pas en circulation.
-- Ces garde-fous cassent l'ancien code (qui tire le numéro à la création et
-- supprime des brouillons numérotés) : ils ne sont donc posés qu'APRÈS le
-- déploiement, d'où cette migration et non 20261201b.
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
    -- numéro
    IF OLD.invoice_number IS NOT NULL THEN
      RAISE EXCEPTION 'Facture numérotée : la supprimer laisserait un trou dans la numérotation, annulez-la' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft'
       OR NEW.invoice_number IS NOT NULL -- numéro
       OR NEW.paid_at IS NOT NULL OR NEW.payment_mode IS NOT NULL
       OR NEW.superpdp_invoice_id IS NOT NULL OR NEW.superpdp_status IS NOT NULL
       OR NEW.superpdp_status_date IS NOT NULL OR NEW.superpdp_error IS NOT NULL
       OR NEW.superpdp_encaisse_at IS NOT NULL OR NEW.superpdp_emission_debutee_at IS NOT NULL
       OR NEW.chorus_pro_ref IS NOT NULL OR NEW.chorus_pro_submitted_at IS NOT NULL
       OR NEW.chorus_pro_status IS NOT NULL OR NEW.chorus_pro_status_date IS NOT NULL
       OR NEW.chorus_pro_motif_rejet IS NOT NULL OR NEW.chorus_pro_depot_debute_at IS NOT NULL THEN
      RAISE EXCEPTION 'Facture : une facture naît brouillon, sans numéro, sans encaissement ni état chez les tiers' USING ERRCODE = '42501';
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

  -- numéro : une facture annulée ne revient pas en circulation.
  IF OLD.status = 'cancelled' AND NEW.status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'Facture annulée : elle ne revient pas en circulation' USING ERRCODE = '42501';
  END IF;

  -- numéro : date et série d'un document numéroté sont fixées.
  IF OLD.invoice_number IS NOT NULL
     AND (NEW.issue_date, NEW.invoice_type) IS DISTINCT FROM (OLD.issue_date, OLD.invoice_type) THEN
    RAISE EXCEPTION 'Facture numérotée : sa date d''émission et son type ne changent plus (chronologie de la numérotation)' USING ERRCODE = '42501';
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
