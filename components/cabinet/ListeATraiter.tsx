import { DemanderAuClient } from "@/components/cabinet/DemanderAuClient";

/**
 * Liste « À traiter » de la fiche d'un dossier (11/12/2026).
 *
 * Avant : jusqu'à quinze phrases à la suite, chacune suivie du même lien vert
 * « Demander au client ». Désormais rangées par thème, la référence technique
 * (numéro de facture, fournisseur, numéros manquants) en petit sous le libellé,
 * et un bouton discret. Les libellés viennent tels quels de
 * lib/cabinet-dossiers.ts : seul le découpage change, jamais le texte envoyé
 * au client par « Demander ».
 */
type Anomalie = { niveau: "rouge" | "orange"; libelle: string };

const THEMES = [
  { id: "plateforme", titre: "Plateforme et réforme", test: /plateforme|annuaire|raccord/i },
  { id: "identite", titre: "Identité et TVA", test: /SIRE[NT]|TVA|franchise|périodicité|régime/i },
  { id: "encaissements", titre: "Encaissements", test: /échue|payée|encaissée|paiement/i },
  { id: "facturation", titre: "Numérotation et activité", test: /numérotation|aucune facture/i },
] as const;

function theme(libelle: string): { id: string; titre: string } {
  if (/^Achats\b/.test(libelle)) return { id: "achats", titre: "Achats à vérifier" };
  return THEMES.find((t) => t.test.test(libelle)) ?? { id: "autres", titre: "Autres points" };
}

/** Sépare le constat de sa référence : « Achats 2026 à vérifier : REF (Fournisseur) : constat ». */
function decouper(libelle: string): { texte: string; ref?: string } {
  const achat = libelle.match(/^Achats(?: \d{4})? à vérifier : (.+?\)) : (.+)$/);
  if (achat) return { texte: majuscule(achat[2]), ref: achat[1] };
  const liste = libelle.match(/^(.*?) \(([^()]*\d[^()]*,[^()]*)\)$/);
  if (liste) return { texte: liste[1], ref: liste[2] };
  return { texte: libelle };
}

const majuscule = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

const ORDRE = ["plateforme", "identite", "encaissements", "facturation", "achats", "autres"];

export function ListeATraiter({ clientId, anomalies }: { clientId: string; anomalies: Anomalie[] }) {
  const groupes = new Map<string, { titre: string; lignes: Anomalie[] }>();
  for (const a of anomalies) {
    const t = theme(a.libelle);
    const g = groupes.get(t.id) ?? { titre: t.titre, lignes: [] };
    g.lignes.push(a);
    groupes.set(t.id, g);
  }
  const ordonnes = ORDRE.filter((id) => groupes.has(id)).map((id) => ({ id, ...groupes.get(id)! }));

  return (
    <div className="grid gap-4">
      {ordonnes.map((g) => {
        const rouge = g.lignes.some((l) => l.niveau === "rouge");
        return (
          <section key={g.id} className="carte overflow-hidden">
            <div className="px-4 py-3 border-b border-ds-border flex items-center justify-between gap-3">
              <h3 className="text-[14.5px] font-semibold text-ink">{g.titre}</h3>
              <span className={`text-[13px] tabular-nums ${rouge ? "text-red-400" : "text-gray-400"}`}>
                {g.lignes.length} point{g.lignes.length > 1 ? "s" : ""}
              </span>
            </div>
            <ul className="divide-y divide-ds-border">
              {g.lignes.map((a) => {
                const { texte, ref } = decouper(a.libelle);
                return (
                  <li key={a.libelle} className="flex items-start gap-3 px-4 py-2.5 text-sm">
                    <span
                      className={`mt-[7px] w-2 h-2 rounded-full shrink-0 ${a.niveau === "rouge" ? "bg-red-500" : "bg-amber-500"}`}
                      aria-hidden="true"
                    />
                    <span className="flex-1 min-w-0">
                      <span className="block text-gray-200">{texte}</span>
                      {ref && <span className="block text-[12.5px] text-gray-500 mt-0.5 break-words">{ref}</span>}
                    </span>
                    <DemanderAuClient clientId={clientId} anomalie={a.libelle} />
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
