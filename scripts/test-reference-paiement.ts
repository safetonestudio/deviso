/**
 * Test du code de paiement (référence de créancier ISO 11649).
 *
 * Vérifie : le vecteur officiel, la validité de centaines de numéros tirés, la
 * détection d'une faute de frappe sur un chiffre, et les cas où le code ne doit
 * pas apparaître (avoir, facture antérieure au début, brouillon sans numéro).
 *
 * Usage : npx tsx scripts/test-reference-paiement.ts
 */
import {
  referencePaiement, formaterReference, referenceValide, codePaiementFacture, DEBUT_CODE_PAIEMENT,
} from "@/lib/reference-paiement";

let echecs = 0;
const verifie = (nom: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  ok  " : "ÉCHEC "} ${nom}${ok ? "" : ` ${detail}`}`);
  if (!ok) echecs++;
};

// Vecteur officiel ISO 11649.
verifie("vecteur officiel 539007547034 -> RF18539007547034", referencePaiement("539007547034") === "RF18539007547034", String(referencePaiement("539007547034")));
verifie("mise en forme par groupes de 4", formaterReference("RF18539007547034") === "RF18 5390 0754 7034", formaterReference("RF18539007547034"));
verifie("corps : « 2026-041 » -> 2026041", referencePaiement("2026-041")?.slice(4) === "2026041");
verifie("corps : « AC-2026-041 » -> AC2026041", referencePaiement("AC-2026-041")?.slice(4) === "AC2026041");
verifie("corps : minuscules passées en majuscules", referencePaiement("ac-2026-041") === referencePaiement("AC-2026-041"));
verifie("corps vide -> null", referencePaiement("---") === null && referencePaiement("") === null);
verifie("corps de 22 caractères -> null", referencePaiement("A".repeat(22)) === null);
verifie("corps de 21 caractères accepté", referencePaiement("A".repeat(21)) !== null);

// Numéros tirés.
let graine = 20261208;
const alea = () => { graine |= 0; graine = (graine + 0x6d2b79f5) | 0; let t = Math.imul(graine ^ (graine >>> 15), 1 | graine); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const entier = (n: number) => Math.floor(alea() * n);
const numeros: string[] = [];
for (let i = 0; i < 400; i++) {
  const a = 2026 + entier(5), n = 1 + entier(999);
  numeros.push(`${a}-${String(n).padStart(3, "0")}`, `AC-${a}-${String(n).padStart(3, "0")}`, String(1000 + entier(99000)));
}
let invalides = 0, fautesNonVues = 0, fautes = 0;
for (const num of numeros) {
  const ref = referencePaiement(num)!;
  if (!referenceValide(ref) || !referenceValide(formaterReference(ref))) invalides++;
  // Faute de frappe : un chiffre remplacé par un autre (dans le corps).
  const positions = [...ref].map((c, i) => (i >= 4 && /\d/.test(c) ? i : -1)).filter((i) => i >= 0);
  if (positions.length) {
    const i = positions[entier(positions.length)];
    const nouveau = String((Number(ref[i]) + 1 + entier(9)) % 10);
    const faux = ref.slice(0, i) + nouveau + ref.slice(i + 1);
    fautes++;
    if (referenceValide(faux)) fautesNonVues++;
  }
}
verifie(`${numeros.length} numéros tirés : toutes les références sont valides`, invalides === 0, `${invalides} invalide(s)`);
verifie(`${fautes} fautes de frappe sur un chiffre : toutes détectées`, fautesNonVues === 0, `${fautesNonVues} non détectée(s)`);
verifie("référence mal formée refusée", !referenceValide("RF00") && !referenceValide("XX18539007547034") && !referenceValide(""));

// Quand le code apparaît.
const base = { invoice_number: "2026-041", issue_date: DEBUT_CODE_PAIEMENT, type_code: "380", invoice_type: "standard" };
verifie("facture émise au début : code présent et valide", (() => { const c = codePaiementFacture(base); return !!c && referenceValide(c); })());
verifie("facture antérieure au début -> null", codePaiementFacture({ ...base, issue_date: "2026-12-07" }) === null);
verifie("avoir (type_code 381) -> null", codePaiementFacture({ ...base, type_code: "381" }) === null);
verifie("avoir (invoice_type) -> null", codePaiementFacture({ ...base, invoice_type: "avoir" }) === null);
verifie("brouillon sans numéro -> null", codePaiementFacture({ ...base, invoice_number: null }) === null);

process.exit(echecs ? 1 : 0);
