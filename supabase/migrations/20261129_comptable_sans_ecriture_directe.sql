-- Revue de code du 29/11/2026 : l'expert-comptable n'écrit plus rien en base.
--
-- Constat (vérifié dans le catalogue de production le 29/11) :
-- `accessible_workspace_ids()` renvoie auth.uid() ET tous les propriétaires
-- dont l'utilisateur est membre actif, SANS distinguer le rôle `comptable`.
-- Or les politiques INSERT/UPDATE de invoices et proposals, et les politiques
-- FOR ALL de contacts, service_catalog et recurring_invoices s'appuient sur
-- elle. Un comptable, avec la clé publique et son propre jeton, pouvait donc
-- modifier par l'API REST de Supabase les factures, devis, contacts, catalogue
-- et modèles récurrents de chacun de ses clients (et faire avancer leur
-- numérotation via les fonctions next_*_number). La « lecture seule garantie
-- côté serveur » ne l'était que dans les routes de l'application.
--
-- Correction : une seconde fonction, `writable_workspace_ids()`, identique
-- mais SANS les rattachements `comptable`, sert à toutes les écritures. La
-- lecture (`accessible_workspace_ids`) est inchangée : le cockpit cabinet lit
-- par le client d'administration, et rien d'autre ne change pour les membres.
--
-- Hors périmètre (décision de Selim, voir docs/qualite/revue-code-2026-11.md) :
-- un MEMBRE garde l'écriture directe sur toutes les colonnes de l'espace.

CREATE OR REPLACE FUNCTION public.writable_workspace_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT auth.uid()
  UNION
  SELECT owner_id FROM public.team_members
  WHERE member_id = auth.uid()
    AND status = 'active'
    AND role IS DISTINCT FROM 'comptable'
$$;

REVOKE ALL ON FUNCTION public.writable_workspace_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.writable_workspace_ids() TO authenticated, service_role;

-- invoices / proposals : insertion et modification.
DROP POLICY IF EXISTS workspace_insert ON public.invoices;
CREATE POLICY workspace_insert ON public.invoices FOR INSERT TO authenticated
  WITH CHECK (user_id IN (SELECT public.writable_workspace_ids()));
DROP POLICY IF EXISTS workspace_update ON public.invoices;
CREATE POLICY workspace_update ON public.invoices FOR UPDATE TO authenticated
  USING (user_id IN (SELECT public.writable_workspace_ids()))
  WITH CHECK (user_id IN (SELECT public.writable_workspace_ids()));

DROP POLICY IF EXISTS workspace_insert ON public.proposals;
CREATE POLICY workspace_insert ON public.proposals FOR INSERT TO authenticated
  WITH CHECK (user_id IN (SELECT public.writable_workspace_ids()));
DROP POLICY IF EXISTS workspace_update ON public.proposals;
CREATE POLICY workspace_update ON public.proposals FOR UPDATE TO authenticated
  USING (user_id IN (SELECT public.writable_workspace_ids()))
  WITH CHECK (user_id IN (SELECT public.writable_workspace_ids()));

-- contacts, service_catalog, recurring_invoices : la politique FOR ALL est
-- scindée en lecture (inchangée) et écriture (sans comptable).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contacts', 'service_catalog', 'recurring_invoices'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS workspace_access ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS workspace_select ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS workspace_insert ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS workspace_update ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS workspace_delete ON public.%I', t);
    EXECUTE format('CREATE POLICY workspace_select ON public.%I FOR SELECT TO authenticated
      USING (user_id IN (SELECT public.accessible_workspace_ids()))', t);
    EXECUTE format('CREATE POLICY workspace_insert ON public.%I FOR INSERT TO authenticated
      WITH CHECK (user_id IN (SELECT public.writable_workspace_ids()))', t);
    EXECUTE format('CREATE POLICY workspace_update ON public.%I FOR UPDATE TO authenticated
      USING (user_id IN (SELECT public.writable_workspace_ids()))
      WITH CHECK (user_id IN (SELECT public.writable_workspace_ids()))', t);
    EXECUTE format('CREATE POLICY workspace_delete ON public.%I FOR DELETE TO authenticated
      USING (user_id IN (SELECT public.writable_workspace_ids()))', t);
  END LOOP;
END $$;

-- proposal_templates : l'insertion par un rattachement d'équipe exclut le comptable.
DROP POLICY IF EXISTS members_insert_templates ON public.proposal_templates;
CREATE POLICY members_insert_templates ON public.proposal_templates FOR INSERT TO authenticated
  WITH CHECK (user_id IN (SELECT public.writable_workspace_ids()));

-- Numérotation : le contrôle d'espace de next_document_seq (appelé par les
-- trois next_*_number) passe sur la fonction d'écriture. Un comptable ne
-- consomme plus de numéro chez son client. Corps identique à la version en
-- production au 29/11, seule la fonction du contrôle change.
CREATE OR REPLACE FUNCTION public.next_document_seq(p_user_id uuid, p_doc_type text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_year INT := EXTRACT(YEAR FROM CURRENT_DATE)::INT;
  v_seq  INT;
BEGIN
  IF auth.role() = 'authenticated'
     AND NOT (p_user_id IN (SELECT writable_workspace_ids())) THEN
    RAISE EXCEPTION 'Numérotation refusée : espace de travail non accessible';
  END IF;

  INSERT INTO document_sequences (user_id, doc_type, year, last_seq)
  VALUES (p_user_id, p_doc_type, v_year, 1)
  ON CONFLICT (user_id, doc_type, year)
  DO UPDATE SET last_seq = document_sequences.last_seq + 1
  RETURNING last_seq INTO v_seq;

  RETURN v_seq;
END;
$function$;
