import { NextRequest, NextResponse } from "next/server";
import { lireJetonCarte } from "@/lib/paiement-carte-regles";
import { creerSessionCarte, ErreurCarte } from "@/lib/paiement-carte";
import { ipDe, visiteAutorisee } from "@/lib/limite-regler";

type Params = { params: Promise<{ jeton: string }> };

/**
 * Le client clique « Payer par carte » sur la page publique : on crée la page
 * de paiement Stripe au moment du clic et on l'y envoie (303). Aucune session
 * n'est créée à l'avance ni à l'affichage, pour qu'un robot qui suit les liens
 * d'un courriel ne fabrique rien chez Stripe.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const { jeton } = await params;
  const invoiceId = lireJetonCarte(jeton);
  if (!invoiceId) return NextResponse.json({ error: "Lien invalide" }, { status: 404 });
  if (!(await visiteAutorisee(ipDe(req.headers), invoiceId))) {
    return NextResponse.redirect(new URL(`/regler/${jeton}?erreur=TROP`, req.url), 303);
  }
  try {
    const url = await creerSessionCarte(invoiceId);
    return NextResponse.redirect(url, 303);
  } catch (e) {
    const code = e instanceof ErreurCarte ? e.code : "STRIPE";
    if (!(e instanceof ErreurCarte)) console.error("[regler]", e);
    return NextResponse.redirect(new URL(`/regler/${jeton}?erreur=${encodeURIComponent(code)}`, req.url), 303);
  }
}
