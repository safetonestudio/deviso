-- Numéro de facture attribué À L'ÉMISSION, par la base (01/12/2026).
--
-- Constat : le numéro était tiré à la CRÉATION du brouillon. Supprimer un
-- brouillon laissait donc un trou définitif dans la série, alors que l'article
-- 242 nonies A de l'annexe II du CGI exige une numérotation chronologique,
-- continue et sans doublon. Un trou est la première chose qu'un contrôleur ou
-- un expert-comptable cherche.
--
-- Décision (Selim, 01/12/2026) : « officialiser le numéro du document à sa
-- validation ». Mise en œuvre :
--
--   1. Un brouillon n'a PAS de numéro (colonne rendue nullable).
--   2. Le numéro est attribué PAR LA BASE, dans la même transaction que le
--      passage à « envoyée » ou « payée » (déclencheur invoices_numerotation,
--      tous rôles confondus). Le compteur (document_sequences) est une table :
--      si l'émission échoue, la transaction annule aussi l'incrément, aucun
--      numéro n'est perdu. Aucun chemin (route, cron, écriture directe) ne peut
--      émettre une facture sans numéro ni en choisir un.
--   3. Chronologie : la date d'émission ne précède jamais celle d'une facture
--      déjà numérotée et n'est jamais dans le futur ; sinon elle devient la
--      date du jour (heure de Paris), l'échéance décalée d'autant.
--   4. L'envoi par e-mail a besoin du numéro AVANT de changer le statut (le PDF
--      joint le porte) : officialiser_facture() numérote le brouillon sans le
--      changer d'état. Si l'envoi échoue ensuite, le brouillon garde son
--      numéro ; il ne peut plus être supprimé (ce serait un trou), seulement
--      corrigé et renvoyé, ou annulé (le numéro reste alors dans la série).
--   5. Une facture de solde ou un avoir ne s'émet pas avant le document qu'il
--      référence (son numéro figure sur le document, BT-25).
--   6. Les fonctions de tirage ne sont plus exécutables par les utilisateurs
--      (migration 20261201c, après déploiement) : un appel direct consommait
--      un numéro pour rien, c'est-à-dire un trou.
--   7. Un paiement daté d'avant l'émission est refusé (PAIEMENT_AVANT_EMISSION) :
--      la date d'émission peut être ramenée à aujourd'hui, une facture ne peut
--      être encaissée avant d'exister. Une facture annulée n'est jamais numérotée.
--
-- Compatibilité : cette migration est appliquée AVANT le déploiement et doit
-- laisser fonctionner l'ancien code encore en ligne (qui tire le numéro à la
-- création, supprime des brouillons numérotés, etc.). Les garde-fous de
-- invoices_integrite qui contredisent l'ancien code (suppression d'un brouillon
-- numéroté, verrou de date et de type, refus d'un numéro à la création) sont
-- donc dans 20261201c, appliquée APRÈS le déploiement.
--
-- Année du numéro et date d'émission : heure de Paris (CURRENT_DATE est en UTC,
-- une facture émise le 1er janvier à 0 h 30 prenait l'année précédente).

ALTER TABLE public.invoices ALTER COLUMN invoice_number DROP NOT NULL;

-- ── Date du jour en France ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.date_paris()
RETURNS date
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$ SELECT (now() AT TIME ZONE 'Europe/Paris')::date $$;

CREATE OR REPLACE FUNCTION public.next_document_seq(p_user_id uuid, p_doc_type text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_year INT := EXTRACT(YEAR FROM public.date_paris())::INT;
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
$$;

CREATE OR REPLACE FUNCTION public.next_invoice_number(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_year   TEXT := TO_CHAR(public.date_paris(), 'YYYY');
  v_numero TEXT;
  v_essais INT  := 0;
BEGIN
  IF auth.uid() IS NOT NULL
     AND p_user_id NOT IN (SELECT accessible_workspace_ids()) THEN
    RAISE EXCEPTION 'Numerotation refusee : espace % non autorise', p_user_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    v_numero := v_year || '-' || formater_seq(next_document_seq(p_user_id, 'invoice'));
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM invoices
      WHERE user_id = p_user_id AND invoice_number = v_numero
    );
    v_essais := v_essais + 1;
    IF v_essais > 1000 THEN
      RAISE EXCEPTION 'Numerotation facture bloquee pour % : 1000 numeros consecutifs deja pris', p_user_id;
    END IF;
  END LOOP;
  RETURN v_numero;
END;
$$;

CREATE OR REPLACE FUNCTION public.next_acompte_number(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_year   TEXT := TO_CHAR(public.date_paris(), 'YYYY');
  v_numero TEXT;
  v_essais INT  := 0;
BEGIN
  IF auth.uid() IS NOT NULL
     AND p_user_id NOT IN (SELECT accessible_workspace_ids()) THEN
    RAISE EXCEPTION 'Numerotation refusee : espace % non autorise', p_user_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    v_numero := 'AC-' || v_year || '-' || formater_seq(next_document_seq(p_user_id, 'invoice_acompte'));
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM invoices
      WHERE user_id = p_user_id AND invoice_number = v_numero
    );
    v_essais := v_essais + 1;
    IF v_essais > 1000 THEN
      RAISE EXCEPTION 'Numerotation acompte bloquee pour % : 1000 numeros consecutifs deja pris', p_user_id;
    END IF;
  END LOOP;
  RETURN v_numero;
END;
$$;

-- (6. Le retrait du droit de tirage aux utilisateurs est dans
-- 20261201c_numero_tirage_serveur_seul.sql, appliquée APRÈS le déploiement :
-- la version précédente de l'application tire encore le numéro à la création
-- avec la session de l'utilisateur.)

-- ── Attribution du numéro (règle unique) ───────────────────────────────
-- Reçoit la facture, la renvoie numérotée et datée. Appelée par le
-- déclencheur et par officialiser_facture(), jamais directement.
CREATE OR REPLACE FUNCTION public.numeroter_facture(f public.invoices)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  aujourdhui date := public.date_paris();
  derniere   date;
  ecart      int;
BEGIN
  IF f.invoice_number IS NOT NULL THEN
    RETURN f;
  END IF;

  -- 5. Le document référencé doit être émis (numéroté) avant.
  IF f.invoice_type IN ('solde', 'avoir') AND f.linked_invoice_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM invoices WHERE id = f.linked_invoice_id AND status NOT IN ('sent', 'paid')) THEN
    RAISE EXCEPTION 'DOCUMENT_LIE_NON_EMIS : émettez d''abord la facture d''acompte ou la facture d''origine, son numéro doit figurer sur ce document'
      USING ERRCODE = 'P0001';
  END IF;

  -- Le tirage verrouille le compteur de la série jusqu'à la fin de la
  -- transaction : les émissions simultanées d'un même espace se suivent, et la
  -- lecture de la dernière date ci-dessous voit celles déjà validées.
  f.invoice_number := CASE WHEN f.invoice_type = 'acompte'
                           THEN public.next_acompte_number(f.user_id)
                           ELSE public.next_invoice_number(f.user_id) END;

  -- 3. Chronologie.
  SELECT max(issue_date) INTO derniere
    FROM invoices
   WHERE user_id = f.user_id AND invoice_number IS NOT NULL AND id IS DISTINCT FROM f.id;
  IF f.issue_date IS NULL OR f.issue_date > aujourdhui
     OR (derniere IS NOT NULL AND f.issue_date < derniere) THEN
    ecart := aujourdhui - COALESCE(f.issue_date, aujourdhui);
    f.issue_date := aujourdhui;
    IF f.due_date IS NOT NULL THEN
      f.due_date := GREATEST(f.due_date + ecart, aujourdhui);
    END IF;
  END IF;

  -- Un paiement ne précède pas l'émission : la date d'émission a pu être
  -- ramenée à aujourd'hui ci-dessus, la date d'encaissement est à corriger.
  IF f.paid_at IS NOT NULL
     AND f.paid_at::date < f.issue_date THEN
    RAISE EXCEPTION 'PAIEMENT_AVANT_EMISSION : une facture ne peut pas être encaissée avant son émission (émission le %), corrigez la date d''encaissement', f.issue_date
      USING ERRCODE = 'P0001';
  END IF;

  RETURN f;
END;
$$;
REVOKE ALL ON FUNCTION public.numeroter_facture(public.invoices) FROM PUBLIC, anon, authenticated;

-- 2. À l'émission, pour tous les rôles.
CREATE OR REPLACE FUNCTION public.invoices_numerotation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Une facture annulée n'est jamais numérotée, ni remise en circulation
  -- (le refus de la remise en circulation est dans invoices_integrite).
  IF TG_OP = 'UPDATE' AND OLD.status = 'cancelled' THEN
    RETURN NEW;
  END IF;
  IF NEW.invoice_number IS NULL AND NEW.status IN ('sent', 'paid') THEN
    NEW := public.numeroter_facture(NEW);
  END IF;
  RETURN NEW;
END;
$$;

-- Le nom place ce déclencheur APRÈS invoices_integrite (ordre alphabétique) :
-- le contrôle des colonnes du serveur voit encore le numéro d'origine.
DROP TRIGGER IF EXISTS invoices_numerotation ON public.invoices;
CREATE TRIGGER invoices_numerotation
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoices_numerotation();

-- 4. Numéroter un brouillon avant son envoi par e-mail (serveur seul).
CREATE OR REPLACE FUNCTION public.officialiser_facture(p_invoice_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  f public.invoices;
BEGIN
  SELECT * INTO f FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Facture introuvable' USING ERRCODE = 'P0002';
  END IF;
  IF f.invoice_number IS NOT NULL THEN
    RETURN f.invoice_number;
  END IF;
  IF f.status = 'cancelled' THEN
    RAISE EXCEPTION 'Facture annulée : elle ne s''émet pas' USING ERRCODE = 'P0001';
  END IF;
  f := public.numeroter_facture(f);
  UPDATE invoices
     SET invoice_number = f.invoice_number, issue_date = f.issue_date, due_date = f.due_date
   WHERE id = p_invoice_id;
  RETURN f.invoice_number;
END;
$$;
REVOKE ALL ON FUNCTION public.officialiser_facture(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.officialiser_facture(uuid) TO service_role;
