import { NextResponse } from "next/server";

/**
 * Lire le corps JSON d'une requête sans jamais faire d'erreur 500.
 *
 * Pourquoi (revue du 01/12/2026, F7). Une vingtaine de routes faisaient
 * `await req.json()` sans garde : un corps illisible levait une exception, et
 * un corps valide mais qui n'est pas un objet (`null`, `[]`, `42`) passait,
 * puis plantait à la première lecture de champ. Dans les deux cas : erreur 500,
 * un chemin que personne n'avait prévu, et parfois le message brut de la base
 * renvoyé à l'appelant. La matrice des routes (scripts/e2e/matrice-routes.mjs)
 * envoie ces corps à chaque route et exige une réponse 4xx.
 */

/** Le corps s'il est un objet JSON, `null` sinon (illisible, tableau, scalaire, `null`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function lireCorps(req: Request): Promise<Record<string, any> | null> {
  try {
    const c: unknown = await req.json();
    return c !== null && typeof c === "object" && !Array.isArray(c) ? (c as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Pour les routes qui lisent déjà le corps dans un `try` : lève si ce n'est pas un objet. */
export function exigerObjet<T>(c: unknown): T {
  if (c === null || typeof c !== "object" || Array.isArray(c)) throw new Error("Corps de requête : objet JSON attendu");
  return c as T;
}

export function corpsInvalide() {
  return NextResponse.json(
    { error: "CORPS_INVALIDE", message: "Requête illisible : un objet JSON est attendu." },
    { status: 400 }
  );
}
