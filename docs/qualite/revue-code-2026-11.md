# Revue de code, 29/11/2026 : bugs et failles

Objet : chercher ce qui est **faux ou dangereux** (la structure est traitée à part, session « Optimisation du code »).
Méthode : cinq balayages par domaine (routes API, base et RLS, argent et conformité, intégrations tierces et démo, interface et dépendances), chaque constat revérifié dans le code. Les points de base ont été tranchés dans le **catalogue réel** de production (lecture seule : définitions de fonctions, politiques, droits ; aucune donnée client lue). Les corrections ont été relues par un agent indépendant qui n'avait que les promesses.

Branche : `claude/revue-code-239757`. Test ajouté : `npm run test:revue-2026-11` (hors `verify`, il coûte deux comptes démo).

## Statuts

- **Corrigé** : code modifié, relu, compilé.
- **Corrigé, en attente d'application** : écrit, relu, contre-épreuve faite en production, PAS encore appliqué.
- **À décider** : non corrigé, il faut l'accord de Selim (choix produit, ou correction risquée).

---

## 1. Grave

| # | Gravité | Où | Scénario | Statut |
|---|---|---|---|---|
| C1 | Critique | `lib/resend.ts`, `app/api/team/route.ts`, `team/invite-signup`, `team/accept`, `cabinet/rejoindre` | Un visiteur ouvre la démo (sans compte), invite une adresse, reçoit le lien d'invitation, s'inscrit avec : il obtient un **vrai compte confirmé**, membre de la démo mais pas « démo » lui-même. Le garde ne regardait que la personne connectée : ce membre envoyait de **vrais courriels depuis getdeviso.fr**, à l'adresse de son choix, au nom d'une entreprise inventée, sans limite, et survivait à la purge. Même chemin : contournement de la fermeture des inscriptions de la bêta. Variante : un vrai cabinet rattaché par erreur à une démo. | **Corrigé** : une invitation de démo ne fait entrer que des démos (`invitationDemoRefusee`), l'envoi vérifie l'espace (`estEspaceDemo`), Chorus vérifie l'espace. |
| C2 | Critique | Base : `accessible_workspace_ids()` et politiques d'écriture | L'expert-comptable, « en lecture seule garantie », pouvait **écrire directement en base** (API Supabase, avec son propre jeton) chez chacun de ses clients : modifier une facture, créer un modèle récurrent que le cron envoie, ajouter au catalogue, consommer un numéro de facture. **Prouvé en production le 29/11** sur des comptes démo (6 échecs du test). 5 comptables actifs en base, dont un vrai cabinet. | **Corrigé et appliqué en production le 30/11** (accord de Selim) : migration `20261129_comptable_sans_ecriture_directe.sql`. |
| E1 | Élevé | `app/api/cron/recurring` | L'inscription est ouverte côté Supabase. Un compte gratuit, créé en un clic, écrit directement un modèle récurrent avec l'adresse de son choix : le cron émettait chaque mois une facture numérotée envoyée depuis getdeviso.fr. Le cron ne vérifiait pas la formule. | **Corrigé** : le cron n'émet que pour une formule qui inclut les récurrentes. |
| E2 | Élevé | `app/api/recurring` | Un comptable (lecture seule) créait, modifiait, supprimait les modèles récurrents de son client ; un membre sans le droit « envoyer une facture » créait un modèle qui envoie des factures. | **Corrigé** : règle d'espace commune (comptable exclu), droit `envoyer_facture` exigé. |
| E3 | Élevé | `app/api/cron/recurring` | Un modèle en pause depuis juillet, réactivé fin novembre, envoyait **une facture par jour** au client jusqu'à rattraper le retard (5 factures numérotées en 5 jours). | **Corrigé** : une seule facture, la suivante dans le futur. |
| E4 | Élevé | `app/api/invoices/[id]` (PATCH) | Une facture déposée sur Chorus ou payée se « dégelait » : référence Chorus remise à vide (puis contenu réécrit, puis second dépôt chez la collectivité), ou retour en brouillon, ou sortie de « payée » par un simple membre. | **Corrigé** : références Chorus non modifiables, jamais de retour en brouillon d'une facture émise, sortie de « payée » réservée au titulaire. |
| E5 | Élevé | `app/api/profile` | Un membre qui enregistrait son profil écrasait le **régime de TVA de l'entreprise chez la Plateforme Agréée** avec ses propres valeurs. | **Corrigé** : seul le titulaire pousse. |
| M1 | Moyen | `app/api/cron/recurring` | Le numéro était tiré avant la réservation de l'échéance : deux passages simultanés du cron brûlaient un numéro (trou de numérotation). | **Corrigé** : numéro tiré après ; échec de numérotation = échéance rendue pour le lendemain. |

**Ce qui a été traversé :**
- C2 : contre-épreuve faite **en production** (le comptable écrit : 6 échecs du test). Après application, le même test doit passer ; non relancé puisque la migration n'est pas appliquée.
- C1 : test écrit (l'inscription sur invitation de démo doit répondre 403) ; contre-épreuve faite en production (répond « adresse déjà prise », c'est-à-dire qu'elle allait jusqu'à la création de compte). La traversée locale avec la correction est consignée en fin de document.
- E1, E2, E3, E4, E5, M1 : **écrits, compilés, relus, non traversés** (le cron ne s'exécute qu'en production ; aucune vraie facture n'a été émise pour l'éprouver).

---

## 2. À décider par Selim

### Élevé

| # | Où | Ce qui se passe | Recommandation |
|---|---|---|---|
| D1 | Base, politiques `invoices` / `proposals` | Un **membre** (pas le comptable) peut écrire directement en base toutes les colonnes : poser « payée », changer un numéro, défiger une facture transmise à la PA, **fabriquer une signature de devis**. Les gardes des routes ne servent que dans l'application. | Retirer l'écriture directe aux membres (les routes écrivent par le client d'administration) ou un déclencheur d'inaltérabilité sur les factures émises. Changement structurant : à tester route par route. |
| D2 | `app/api/invoices/[id]` | Une facture **envoyée** au client reste entièrement modifiable (lignes, date, même le type « avoir », qui inverse son sens dans le FEC) et **supprimable** ; une facture annulée sort du FEC sans avoir. Trou de numérotation possible (art. 242 nonies A). | Figer dès l'envoi et passer par l'avoir. Change l'usage : décision produit. |
| D3 | `lib/invoice-xml.ts`, `lib/facture-contenu.ts` | Avec un seul taux, l'en-tête TVA reprend le taux de la facture, pas celui de la ligne : ligne à 10 % sur facture à 20 % = PDF « TVA 20 % : 10 € », XML rejeté par la PA (BR-CO-17). En franchise, une ligne à 20 % produit « TVA non applicable » avec de la TVA dans le total (TVA due). Vérifié dans le code. | Prendre le taux du groupe unique ; refuser une TVA de ligne en franchise. Touche Factur-X : à faire avec `test:conformite`. |
| D4 | Webhook Stripe | Événements non ordonnés : un « impayé » rejoué après le paiement repasse un client payant en gratuit (ou l'inverse). Deux onglets de paiement ouverts = deux abonnements ; la résiliation de l'un coupe l'accès alors que l'autre est actif. | Relire l'abonnement chez Stripe à chaque événement ; filtrer la résiliation sur l'abonnement enregistré. |
| D5 | `transcription`, `superpdp/achats/extraction`, `proposals/generate` | IA sans limite ni garde démo (transcription, extraction) : n'importe qui ouvre une démo et fait tourner OpenAI aux frais de Deviso. Le quota de génération (20/jour) se contourne par requêtes parallèles ; brief sans longueur maximale. | Quota par espace, garde démo, compteur atomique. |
| D6 | Dépendance `openai` 4.104 | Vulnérabilité haute connue (et `zod` par elle). La correction impose la version 7 (changement d'API). | Migrer le client OpenAI (3 fichiers). |

### Moyen

- **Arrondi serveur différent de l'écran** (`app/api/invoices`, `invoices/[id]`, `proposals`, cron récurrent ; 23 occurrences hors `lib/montants.ts`) : 1,5 × 10,03 = 15,05 à l'écran, 15,04 en base, PDF, XML, FEC.
- **Devis signé modifiable**, totaux repris tels quels du navigateur (`proposals/[id]`) ; un devis brouillon, annulé ou expiré reste **signable** sur la page publique.
- **Solde** : les acomptes en brouillon sont déduits (`invoices/new`) : 3 000 € HT non facturés dans l'exemple.
- **Modèle récurrent** : montant de ligne cru tel quel, sans recalcul quantité × prix.
- **HTML non échappé dans les courriels** (facture, relances, invitation, relances automatiques) : un nom commercial contenant un lien l'injecte dans le message.
- **Relances manuelles illimitées**, et rappel de paiement possible sur une facture payée ou annulée.
- **Adresse de contact du profil** non vérifiée, utilisée comme adresse de réponse et pour les notifications ; **lien de paiement** non validé côté serveur (seul le navigateur exige `https:`).
- **Bêta contournable** : tout compte peut créer une ligne `cabinet_invitations` (politique « propriétaire »), ce qui le fait passer pour un cabinet et ouvre l'application.
- **Déclarations falsifiables par le titulaire lui-même** (achats à l'étranger, URSSAF) : statut « transmis » posable en base.
- **Redirection après connexion** non validée (`login?next=https://faux-site`).
- **CSP** avec `unsafe-eval` (react-pdf) ; `@sentry/nextjs` vulnérabilité modérée.

### Faible

Dates calculées en UTC (une facture émise à 0 h 30 le 1er prend le mois précédent) ; `invoice_number` accepté du navigateur à la création ; numéro attribué dès le brouillon (trou si supprimé) ; jour 29-31 des récurrentes par l'API seulement ; verrou d'émission Super PDP non rendu sur deux sorties ; échecs Resend ignorés (invitation annoncée « envoyée ») ; logo SVG accepté ; clé de chiffrement Chorus dérivée de la clé de service ; facture liée lue sans filtre d'espace au dépôt Chorus ; contacts modifiables par un membre ; restrictions de pages inertes sur sous-domaine (les API restent gardées) ; jetons d'invitation sans expiration ; factures reçues filtrées par la seule RLS (`factures-recues/page.tsx`) ; contrôles de numérotation `next_*_number` qui testent encore l'ancienne fonction (sans effet, `next_document_seq` refuse).

---

## 3. Écartés après vérification (faux positifs)

- Numérotation appelable sans connexion : **faux**, les fonctions ne sont pas exécutables par le rôle anonyme (catalogue).
- Tables sans RLS, compteurs de limite de la démo effaçables, jeton Super PDP lisible : **faux**, RLS active partout, tables sans politique fermées.
- Stockage ouvert en écriture : **faux**, aucune politique d'écriture ; seul `avatars` est public en lecture.
- Webhook Stripe non signé, crons sans secret, admin mal comparé, OAuth Super PDP sans `state`, injection dans les filtres : **vérifiés sans défaut**.
- XSS par `dangerouslySetInnerHTML` : contenus statiques uniquement.
- Secrets dans le dépôt : aucun.

## 4. Carte de couverture

**Lu en entier ou sur le chemin sensible** : une soixantaine de routes `app/api` (liste dans le rapport du sous-agent « routes », équipe, factures, devis, profil, Stripe, Super PDP, cabinet, bêta, démo, IA), les 37 migrations, les politiques et fonctions réelles en base, `lib/workspace`, `lib/droits`, `lib/garde-demo`, `lib/resend`, `lib/tva`, `lib/montants`, `lib/numerotation`, le cron récurrent.

**Survolé seulement (recherche ciblée)** : exports (FEC, CSV, livre des recettes), avoir, feuille, lien de paiement, PDF de devis, achats Super PDP, e-reporting, URSSAF, les autres crons.

**Pas examiné** : `lib/facturx.ts` et le rendu PDF en détail ; `export-quadra`, `achats-export`, `recettes` au-delà d'un survol ; `lib/equipe-solo`, `lib/fin-essai` en profondeur ; la conversion devis vers facture côté serveur ; les pages de l'interface (aucune traversée navigateur, ni téléphone, ni thème) ; la configuration réelle de Supabase Auth (inscription, redirections) et de Vercel (limites de corps).

## 5. Mise en production du 30/11

Migration appliquée, code déployé (`5093993`, `check:prod` vert). En production :
`test:revue-2026-11` **10/10** ; non-régression `test:roles` 50/50, `test:permissions` 27/27, `test:equipe` 27/27, `test:promises` 22/22, `test:crons` 19/19, `test:devis` 11/11, `test:envois` 20/20.

## 6. Traversée locale du 29/11

Serveur de la branche lancé sur le poste (`next start`, même base de production, comptes démo seulement), puis `E2E_BASE_URL=http://localhost:3100 node scripts/e2e/revue-2026-11.mjs` :
- inscription sur invitation de démo : **403 INVITATION_DEMO** (production actuelle : 409, c'est-à-dire jusqu'à la création de compte) ;
- écritures directes du comptable : **toujours acceptées**, normal tant que la migration n'est pas appliquée ;
- non traversés : acceptation d'invitation de démo par un vrai compte (il faudrait un vrai compte), `cabinet/rejoindre` depuis une démo, garde Chorus.

**`verify`** : non relancé en entier (il crée des comptes démo et interroge la production). Contrôles statiques concernés verts ; `check:comptable` échoue sur 3 contrôles **antérieurs**, dans des fichiers non modifiés (`invoices/[id]/download`, `lib/invoice-pdf.tsx`).
