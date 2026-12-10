-- Limite de débit de la page publique de paiement (/regler, 10/12/2026).
-- Chaque clic « Payer par carte » et chaque retour de Stripe interroge
-- Stripe sur le compte de l'utilisateur : sans limite, un robot muni d'un
-- lien pouvait épuiser le quota d'appels Stripe de ce compte.
-- Table du serveur seul : RLS active, aucune politique.

CREATE TABLE IF NOT EXISTS public.limites_regler (
  cle text NOT NULL,
  fenetre timestamptz NOT NULL,
  nombre integer NOT NULL DEFAULT 0,
  PRIMARY KEY (cle, fenetre)
);
ALTER TABLE public.limites_regler ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.limites_regler FROM anon, authenticated;

-- Incrément atomique (deux requêtes simultanées ne lisent pas le même
-- compte) ; renvoie le total de la fenêtre. Ménage des fenêtres de plus
-- d'un jour au passage.
CREATE OR REPLACE FUNCTION public.compter_visite_regler(p_cle text, p_fenetre timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE n integer;
BEGIN
  INSERT INTO public.limites_regler (cle, fenetre, nombre) VALUES (p_cle, p_fenetre, 1)
  ON CONFLICT (cle, fenetre) DO UPDATE SET nombre = limites_regler.nombre + 1
  RETURNING nombre INTO n;
  DELETE FROM public.limites_regler WHERE fenetre < now() - interval '1 day';
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.compter_visite_regler(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compter_visite_regler(text, timestamptz) TO service_role;
