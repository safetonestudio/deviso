-- Régime de TVA du vendeur figé sur la facture (11/12/2026, audit comptable).
--
-- La mention d'exonération (« TVA non applicable, art. 293 B du CGI » ou non)
-- était déduite de la présence d'un numéro de TVA sur la facture. Deux erreurs
-- en sortaient : une micro-entreprise en franchise qui a un numéro de TVA
-- (obligatoire pour acheter des services dans l'UE, art. 286 ter) perdait la
-- mention 293 B ; un assujetti qui n'avait pas saisi son numéro recevait une
-- mention 293 B fausse. Le régime du profil (profiles.tva_regime) est désormais
-- copié sur la facture par la base, et lib/exoneration.ts le lit en priorité.
--
-- Copié à la création et tant que la facture est un brouillon (le régime peut
-- changer avant l'émission) ; jamais après : une facture émise garde le régime
-- sous lequel elle a été émise. Toujours écrit par la base, quelle que soit la
-- valeur envoyée. Profil sans régime renseigné, et factures déjà émises : NULL : lib/exoneration.ts
-- garde pour elles l'ancienne lecture (on ne réécrit pas le passé).

ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS seller_tva_regime text;

CREATE OR REPLACE FUNCTION public.invoices_regime_vendeur()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.invoice_type = 'avoir' AND NEW.linked_invoice_id IS NOT NULL THEN
    -- Un avoir corrige une facture : il en garde le régime, même si le profil
    -- a changé depuis (franchise perdue au 1er janvier, avoir sur une facture
    -- de décembre émise en franchise : la mention 293 B doit y rester).
    IF TG_OP = 'INSERT' OR OLD.status = 'draft' THEN
      SELECT f.seller_tva_regime INTO NEW.seller_tva_regime
      FROM public.invoices f WHERE f.id = NEW.linked_invoice_id;
    ELSE
      NEW.seller_tva_regime := OLD.seller_tva_regime;
    END IF;
  ELSIF TG_OP = 'INSERT' OR OLD.status = 'draft' THEN
    SELECT p.tva_regime INTO NEW.seller_tva_regime
    FROM public.profiles p WHERE p.id = NEW.user_id;
  ELSE
    NEW.seller_tva_regime := OLD.seller_tva_regime;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invoices_regime_vendeur ON public.invoices;
CREATE TRIGGER invoices_regime_vendeur
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoices_regime_vendeur();
