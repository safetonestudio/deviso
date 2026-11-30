# Optimisation du code : diagnostic (29/11/2026)

Établi SANS modifier le code, sur `main` à `cc88731`. Mesures par `wc`, `grep`, `graphify`
(6 013 nœuds, 13 546 liens), `tsc --noEmit`, conseillers de performance Supabase et
statistiques de la base (lecture seule). Quatre balayages par zone (pages, routes API, lib,
scripts) ; les chiffres ci-dessous sont des minimums quand ils viennent d'une recherche
textuelle. Périmètre : structure, lisibilité, performances. Les bugs et failles relèvent de la
session « Revue du code » ; ce qui en a été aperçu au passage est listé en fin de document.

## 1. Verdict en une page

Le code compte environ 73 000 lignes (app 42 600, lib 19 400, components 10 900) et 18 400
lignes de scripts de contrôle.

**Ce qui contredit le mot « spaghetti »**
- `tsc --noEmit` : 0 erreur, `strict: true`. Trois `any` dans tout le dépôt, aucun
  `@ts-ignore`.
- 0 dépendance circulaire dans `lib/` (parcours complet du graphe d'imports).
- 0 composant mort dans `components/`, aucune dépendance npm totalement inutilisée.
- Les règles sensibles ont déjà une source unique : `lib/montants.ts` (arithmétique exacte),
  `lib/droits.ts`, `lib/plans.ts`, `lib/grille-tarifaire.ts`, `lib/public-url.ts`,
  `lib/garde-demo.ts`, `lib/numerotation`.
- 80 contrôles enchaînés par `npm run verify`.

**Ce qui le justifie**
1. **Répétition** plutôt qu'enchevêtrement. Les mêmes quelques lignes sont recopiées des
   dizaines de fois au lieu d'être appelées :
   - formatage d'un montant en euros : 33 `Intl.NumberFormat`, helpers locaux `fmt` ×16,
     `euros` ×7, `fmtDate` ×6, en variantes légèrement différentes ;
   - 11 tableaux de statuts devis/facture recopiés (mêmes libellés, formes différentes) ;
   - 99 préambules d'authentification recopiés dans 73 routes, 102 réponses 401 écrites à la
     main, en trois libellés (« Non autorisé », « Non autorise », « Non authentifié ») ;
   - le bloc « modalités de paiement » (IBAN, lien) reconstruit à la main dans 6 routes ;
   - expéditeur `noreply@getdeviso.fr` écrit dans 11 fichiers, URL de l'app dans 9 à 14.
2. **Cinq pages client géantes** qui mélangent état, appels et règles de calcul :
   `invoices/new` (1 143 lignes, 41 `useState`), `profil` (1 115), `invoices/[id]` (896,
   17 appels `fetch`), `proposals/new` (852), `invoices` (662). Ensemble 4 668 lignes et
   156 `useState`. `invoices/new` et `proposals/new` recopient la même gestion des lignes
   (ajout, retrait, catalogue, durée, totaux).
3. **Trois routes géantes** : `api/demo/start` (1 338 lignes, tout le semis de démo),
   `api/superpdp/invoices/[id]/emettre` (565), `api/webhooks/stripe` (483).
4. **Base non typée** : aucun type généré depuis le schéma Supabase, clients sans type
   `Database`. Toute réponse de requête est un `any` implicite : une colonne mal orthographiée
   ne se voit qu'à l'exécution. C'est le vrai trou de typage, invisible au comptage des `any`.
5. **Pages qui chargent après coup** : 14 pages sur 60 récupèrent leurs données dans le
   navigateur (`useEffect` + `fetch`, ~62 appels) au lieu d'un rendu serveur. Le bon modèle
   existe déjà dans le dépôt (`proposals/page.tsx` serveur + `ProposalsListe` client).
6. **Conventions mêlées** : routes en anglais (`invoices`, `billing`) et en français
   (`factures-recues`, `paiements`) côte à côte ; composants tantôt dans `app/`, tantôt dans
   `components/`. Gênant à la lecture, mais **coûteux et risqué à corriger** (liens, courriels,
   référencement) : à ne pas faire.

**Performances** : pas de problème mesurable aujourd'hui (la base compte 136 factures et
15 profils ; les index des requêtes fréquentes existent). Les points relevés deviennent réels
à quelques centaines de comptes : crons séquentiels sans `maxDuration`, requêtes en boucle,
lecture de l'espace de travail répétée à chaque rendu.

## 2. Constats détaillés

### 2.1 Pages et composants (`app/**` hors API, `components/**`)
- 182 fichiers, 29 600 lignes, 60 pages, 8 gabarits ; 96 fichiers « use client » (53 %),
  dont 20 pages.
- Règles de montant dans l'interface : `invoices/new/page.tsx:180` et `proposals/new`
  (l. 250, 262) arrondissent par `Math.round(x*100)/100`, que `lib/montants.ts` documente
  comme faux sur les demi-centimes ; `invoices/page.tsx:617` recalcule un TTC
  `total_ht * (1 + tva/100)` sans passer par `lib/montants`. Taux de TVA par régime recopiés :
  `invoices/new:32-45`, `proposals/new:39-52`, `profil:19`.
- 10 pages serveur et 2 gabarits interrogent la base directement dans le fichier de page
  (`dashboard` : 5 requêtes).
- Statuts recopiés : devis `dashboard:28`, `ClientCarte:49`, `team:75`, `DevisVue:33`,
  `ProposalsListe:8` ; factures `dashboard:36`, `ClientCarte:57`, `invoices/[id]:43`,
  `InvoicesListe:11`.
- Les jumeaux `invoices/[id]` (l. 201-386) et `DevisVue` (l. 68-156) refont les mêmes actions
  (télécharger, envoyer, relancer, supprimer) alors que `components/document/PageDocument.tsx`
  existe.
- `lib/tarifs-data.ts` (510 lignes de données) est importé par un composant client
  (`landing/TjmSimulator.tsx`) : à mesurer, risque de gonfler le JavaScript de la page
  d'accueil. `lib/blog/registre.ts` n'atteint aucun composant client.

### 2.2 Routes API (`app/api/**`)
- 89 routes, 12 851 lignes, 116 gestionnaires. 50 routes sans aucun `try`.
- Aucun schéma de validation : 37 `await req.json()`, dont 26 castés sans contrôle de forme ;
  vérifications champ par champ à la main.
- Doublons : `invoices/[id]/send-email` ↔ `proposals/[id]/send-email` ;
  `invoices/[id]/send-reminder` ↔ `proposals/[id]/remind` ; `cron/recurring` recopie la
  création de facture de `POST /api/invoices` ; `cabinet/export` ↔ `cabinet/export/alertes`.
- Réponses : `{error}` partout (373), mais 3 crons répondent en texte brut et `{success}` /
  `{ok}` coexistent.
- Routes sans appelant : `urssaf/tdae` (dormante volontaire, à garder),
  `superpdp/invoices/[id]/encaisser` (seulement des tests, à confirmer). Aucune suppression sûre.

### 2.3 Bibliothèque métier (`lib/**`)
- Plus gros : `blog/registre.ts` 1 388 (données pures), `superpdp-achats.ts` 1 016 (25 exports,
  types + lecture + import + correction mêlés), `superpdp-sync.ts` 710, `tarifs-data.ts` 652
  (données + simulateur), `exports-comptables.ts` 633, `superpdp.ts` 563 (30 importeurs).
- Arrondi : `lib/montants.ts` existe (7 importeurs) mais `Math.round(x*100)/100` est réécrit
  23 fois dans 15 fichiers, dont deux fonctions `arrondi` locales
  (`cabinet-dossiers.ts:90`, `cabinet-tva-calendrier.ts:38`).
- `from("profiles")` : 92 appels dans 49 fichiers alors que `getWorkspaceProfile` existe.
- Couches : `lib/droits.ts` renvoie des `NextResponse` (droit et HTTP mêlés, acceptable) ;
  12 modules créent eux-mêmes un client administrateur au lieu de le recevoir (8 autres suivent
  déjà le bon modèle et le reçoivent en paramètre).
- 624 exports, 126 exportés sans raison (usage interne seulement), 16 jamais utilisés.
- `types/index.ts` : `RecurringInvoice` redéfini dans 2 fichiers, `Profile` dans 1.

### 2.4 Scripts et contrôles
- 101 scripts npm ; `verify` en enchaîne 80. Trois façons de lancer un script coexistent
  (`node` 62, `node --experimental-strip-types` 13, `npx -y tsx` 21) ; **`tsx` n'est pas en
  dépendance** : il est retéléchargé à chaque lancement, version non figée.
- `npm run lint` est cassé (`next lint` n'existe plus en Next 16, aucune configuration ESLint) ;
  `eslint`, `eslint-config-next`, `@types/uuid` sont inutiles. `verify` ne lance ni ESLint ni
  `tsc`.
- 4 scripts orphelins : `scripts/palette-clair.mjs`, `scripts/e2e/contre-epreuve-pdf.mjs`,
  `scripts/semis-atelier-lumiere.mjs` (semis ponctuel, à garder), `scripts/audit-cles.ps1`
  (utilitaire manuel cité par CLAUDE.md, à garder).
- 11 scripts relisent `.env.local` à la main au lieu de `secret()` de `scripts/e2e/lib.mjs`,
  dont le parseur corrige un défaut connu : chaque copie peut diverger.
- **Frein principal à toute refactorisation** : les 34 `check-*` lisent le code source par
  expressions régulières et citent ~270 fois des chemins et noms de fonctions précis
  (`check-comptable` 26 fichiers, `check-beta` 21, `check-blog` 18, `check-cadres` 18,
  `check-vitrine-exports` 16). Déplacer ou renommer un fichier casse `verify` sans casser le
  produit. Règle pour l'étape 2 : modifier la source et son contrôle dans le même commit.
- **La plupart des tests tournent contre la PRODUCTION** (`BASE` par défaut = getdeviso.fr
  dans `scripts/e2e/lib.mjs:16`, comptes démo créés en vrai) ; 29 touchent Super PDP, plusieurs
  Stripe et Resend. Ils ne prouvent donc une refactorisation **qu'après sa mise en production**,
  sauf à les pointer vers un serveur local (`E2E_BASE_URL`, pris en charge par 9 fichiers
  seulement). Les contrôles locaux purs (34 `check-*`, `test:montants`, `test:nature`,
  `test:fec`, `test:quadra`, `test:tva-2027`, `test:zip`...) sont relançables sans risque.
- Migrations : 37 fichiers, nommage `AAAAMMJJ[lettre]_`, pas de schéma de départ dans le dépôt.
  Les fusionner n'apporte rien et risque beaucoup : à laisser.

### 2.5 Base de données (lecture seule)
- Volumes : `invoices` 136 lignes, `profiles` 15, `team_members` 8. Index présents sur toutes
  les colonnes filtrées fréquemment (`user_id`, `status`, `created_at`, numéros, jeton de
  partage, `member_id`/`owner_id`).
- `team_members` : 71 284 parcours séquentiels (table de 8 lignes, donc sans coût aujourd'hui),
  signe que `getWorkspaceUserId` (146 appelants, non mémoïsé) est relu plusieurs fois par
  affichage : le gabarit `(dashboard)/layout.tsx:43` puis chaque page.
- Conseiller Supabase : 6 politiques RLS qui réévaluent `auth.uid()` par ligne
  (`superpdp_achats_int`, `urssaf_tdae_*`, `cabinet_invitations`, `cabinet_journal`),
  3 clés étrangères sans index (`beta_candidatures.user_id`, `cabinet_invitations.claimed_by`,
  `cabinet_journal.client_id`), 2 index redondants (`proposals_share_token_idx` doublonne la
  contrainte unique, `idx_notifications_user_id` est couvert par `notifications_user_read_idx`),
  politiques permissives multiples sur `team_members` et `proposal_templates`. Gains
  négligeables à ce volume ; toucher aux politiques RLS relève de la sécurité.
- Crons : `recurring`, `superpdp-sync`, `pointage-paiements`, `send-reminders` parcourent les
  comptes un par un, sans `maxDuration` (seuls `cabinet/export`, `resume-cabinet`, `veille` en
  ont). Requêtes en boucle aussi dans `webhooks/stripe:291,355`, `cabinet/export:90`,
  `superpdp/invoices/[id]/declaration:119`.
- 31 `select("*")` dans les routes ; gain faible.

## 3. Plan proposé

Principe : de petits pas, chacun **sans changement visible pour l'utilisateur**, un commit
chacun, mis en production un par un avec l'accord de Selim. Preuve pour chaque étape :
contrôles concernés de `verify` avant/après, `npm run build:quiet`, traversée des écrans
touchés en compte démo (bureau et téléphone, clair et sombre, titulaire et membre), et pour
les affichages une comparaison du texte rendu avant/après (`get_page_text`).

| # | Étape | Gain | Risque | Coût |
|---|---|---|---|---|
| 1 | Outillage : `tsx` en dépendance de dev, retrait du `lint` cassé et des 3 paquets inutiles, `tsc --noEmit` ajouté à `verify`, retrait de `palette-clair.mjs` et `contre-epreuve-pdf.mjs` | fiabilité des contrôles | nul (aucun code de l'app) | 30 min |
| 2 | Formatage unique : `lib/format.ts` (euros, dates), en conservant chaque variante actuelle à l'identique ; remplacement des ~45 copies | lisibilité, cohérence | faible | 2-3 h |
| 3 | Statuts devis/facture : une seule table de libellés et de couleurs (11 copies) | lisibilité, cohérence visuelle | faible | 1-2 h |
| 4 | Constantes partagées : expéditeurs et URL de l'app via `lib/public-url.ts` et une constante d'expéditeur (`check:emails` à suivre) | moins d'oublis | faible | 1 h |
| 5 | Lecture de l'espace mémoïsée par requête (`cache()` de React) | 1 à 3 requêtes de moins par page | faible | 1 h |
| 6 | Préambule des routes : un utilitaire « utilisateur + espace + droits », appliqué famille par famille (devis, factures, catalogue...), `check-droits` et `test:permissions` adaptés dans le même commit | ~100 blocs en moins | moyen | 1 j en 4-5 commits |
| 7 | Bloc « modalités de paiement » unique (6 copies) | une seule vérité PDF/XML | moyen | 2 h, prouvé par `test:pdf`, `test:conformite` |
| 8 | Types générés depuis Supabase, clients typés, fichier par fichier ; toute erreur révélée part à la session de revue | colonnes vérifiées à la compilation | faible au départ (aucun effet à l'exécution), effort élevé | 1-2 j étalés |
| 9 | Listes en rendu serveur (`invoices`, `paiements`, `team`, `billing`, `catalogue`), sur le modèle de `proposals` | affichage plus rapide, moins de JS | moyen (filtres, rechargement après action) | 0,5 j par page |
| 10 | Découpage de `api/demo/start` en semis par thème | lisibilité du plus gros fichier | faible (`test:demo`, veille) | 0,5 j |
| 11 | Gestion des lignes partagée entre `invoices/new` et `proposals/new` (hook commun), puis découpage de ces pages | le cœur du « spaghetti » visible | élevé (facturation) | 1-2 j, avec `architecte` |
| 12 | Crons : `maxDuration` et traitement par lots bornés | tenue à quelques centaines de comptes | moyen | 0,5 j, plus tard |

Déconseillé : renommer les routes en une seule langue, fusionner les migrations, découper
`lib/blog/registre.ts`, toucher aux politiques RLS au titre de la performance, toucher à
`remapNonEmbeddedFonts()`, à la numérotation, aux gardes démo ou à `lib/beta.ts`.

Ordre recommandé : 1 → 2 → 3 → 4 → 5 (une demi-journée à une journée, risque faible), puis
faire le point avant 6 et au-delà.

## 4. Vu au passage, transmis à la session de revue (non traité ici)

- `lib/devis-donnees.ts:16` crée un client « service role » au chargement du module.
- Routes qui n'utilisent pas l'espace de travail : `api/recurring`, `stripe/checkout`,
  `stripe/portal`, `profile/logo`, `superpdp/factures-recues` (liste) ; à vérifier pour un
  membre d'équipe. Réponse de la revue (29/11) : `api/recurring` corrigé par elle ; `stripe/checkout` et `stripe/portal` sur `user.id` sont voulus (titulaire seul) ; arrondis et `factures-recues` consignés « à décider » dans `docs/qualite/revue-code-2026-11.md`.
- Arrondis `Math.round(x*100)/100` hors `lib/montants.ts` (23 occurrences), notamment dans les
  formulaires de création : risque de centime faux sur les demi-centimes, ce qui change un
  montant, donc hors de cette session.

## 5. Avancement (30/11 et 01/12/2026)

Accord de Selim : « lancer les étapes si elles n'introduisent aucun problème ».

| Étape | État | Preuve |
|---|---|---|
| 1. Outillage | **fait** (`tsx` en dépendance, `check:types` en tête de `verify`, `lint` cassé et 3 paquets inutiles retirés) | contre-épreuve de `check:types`, build, contrôles locaux |
| 2. Formatage unique | **fait** (`lib/format.ts`, 23 copies remplacées) | sorties identiques sur cas limites ; 12 écrans démo identiques au caractère près, ancien code contre nouveau |
| 3. Statuts uniques | **fait le 01/12** (`lib/statuts.ts`, 7 écrans et l'export CSV). Selim a délégué le choix : « Consulté » partout, un ton par statut (Brouillon gris, Envoyé bleu, Consulté orange, Signé/Payée vert, Refusé/Annulée rouge), soit le code déjà décrit par le guide de prise en main. Changement d'affichage voulu. | contrôles locaux, build ; traversée démo : tableau de bord, listes, fiches, clients, équipe, statistiques, au bureau et à 375 px (aucun débordement) |
| 4. Constantes d'expédition et d'URL | **fait le 01/12, en version sûre** : `lib/expediteur.ts` (15 envois) ; `check-emails` reconnaît la constante ET lit désormais les fichiers qui envoient par `envoyerCourriel` (les envois de devis, de factures et les relances lui échappaient) ; `appUrl()` sur les 7 lignes strictement équivalentes, les variantes restent. | expéditeur et `appUrl()` identiques à l'ancien sur tous les cas ; contre-épreuves de `check-emails` sur send-reminder et send-email |
| 5. Espace mémoïsé | **fait** (`cache()` sur `getWorkspaceUserId`, `check-cabinet` adapté) | trace : 1 lecture par page au lieu de 2 ; 7 pages × titulaire/membre identiques ; `test:roles` 50/50 en local |

Le 01/12 :

- `check:comptable` : les 3 échecs venaient du contrôle, resté sur l'ancien emplacement du code (`lib/facture-rendu.ts`, `lib/facture-contenu.ts`). Les mêmes garanties sont exigées au bon endroit ; contre-épreuves faites.
- Espace cabinet traversé avec un compte cabinet de démonstration : 10 pages, local contre production, 8 identiques. Les 2 écarts tiennent au fuseau horaire du serveur (UTC en production). Le journal est corrigé (`dateHeure`, heure de Paris).
- **Reste ouvert** : le mois de l'accueil cabinet (« CA HT cumulé en … ») et le chiffre qui l'accompagne sont calculés à l'heure du serveur. Ils sont cohérents entre eux, mais affichent le mois précédent entre minuit et 1 h (2 h en été). Corriger le calcul touche à la logique comptable, hors de cette optimisation.
- Courriels : aucun envoi réel (il arriverait dans une vraie boîte). Expéditeur et adresse du site sont prouvés identiques ; les montants passent par `euros()`, déjà prouvée identique.
