# Revue du 01/12/2026 : changer de méthode pour trouver les bugs

Demande de Selim : « dans l'optique de la distribution par les experts-comptables, le logiciel doit être en béton armé. Chaque audit trouvait des bugs majeurs : change d'approche, de méthodes et de tests pour tous les déceler. »

## 1. Pourquoi chaque audit trouvait de nouvelles failles

Ce n'était pas de la malchance. Trois causes de fond expliquent les failles graves des audits précédents.

1. **Les règles vivaient dans l'application, pas dans la base.**
   - La clé publique de la base est dans le navigateur, et le jeton de session dans le cookie. Tout utilisateur connecté peut donc écrire dans la base sans passer par l'application.
   - Une règle tenue seulement par une route n'est pas une règle.
   - Les failles C1 et C2 de novembre, et le défaut F1 ci-dessous, ont exactement cette forme.
2. **Les contrôles automatiques surveillaient des listes écrites à la main.**
   - `check-droits`, `check-effets-reels`, `check-comptable` vérifient les fichiers qu'on leur a nommés : « si tu ajoutes une route, ajoute-la ici ».
   - Ce qui n'était pas listé n'était jamais regardé, et c'est là que tombait la faille suivante.
3. **Les tests vérifiaient les cas que quelqu'un avait pensé à écrire.**
   - Les montants étaient testés dans la bibliothèque de calcul, jamais sur le chemin réel jusqu'à la base. Le serveur utilisait pourtant une autre formule d'arrondi (F2).

## 2. La nouvelle méthode

Cinq principes, chacun traduit en test exécutable.

| Principe | Ce que ça change | Test |
|---|---|---|
| **Découvrir, pas lister.** Le test trouve lui-même toutes les surfaces. Une surface non déclarée fait échouer le test. | On ne peut plus ajouter une table ou une route sans dire qui a le droit d'y toucher. | `test:matrice-base` lit les 25 tables et 10 fonctions de la base. `test:matrice-routes` lit les 89 routes. |
| **Toutes les combinaisons, pas des exemples.** Chaque opération × chaque rôle (anonyme, étranger, comptable, membre, titulaire). | Plus de trou entre deux cas pensés à la main. | Les deux matrices : environ 880 vérifications. |
| **Contourner l'application.** On attaque la base directement, avec le jeton d'un vrai compte de démonstration. | Une règle qui ne tient que dans la route est démasquée. | Section « contournements » de `test:matrice-base`. |
| **Tirer les cas au hasard et vérifier des règles.** Des milliers de factures générées, et les règles de la norme vérifiées sur chacune. | Les combinaisons rares (une ligne à 0 % au milieu de lignes à 20 %) sortent d'elles-mêmes. | `test:proprietes-facturx` (4 000 factures, 44 000 règles EN 16931). `test:montants-serveur` cherche d'abord les cas qui départagent deux formules d'arrondi, puis les envoie au vrai serveur. |
| **Entrées hostiles.** JSON cassé, types faux, valeurs absurdes (TVA à 250 %, prix de 10^308). | Une erreur 500 est un chemin que personne n'a prévu. | Section « entrées invalides » de `test:matrice-routes`. |

Deux règles de tenue s'y ajoutent.

- **Écarts connus nommés.**
  - Chaque défaut déjà constaté est inscrit avec sa référence. Il est rappelé à chaque exécution et ne bloque pas.
  - Tout nouvel échec bloque.
  - Un écart connu qui se met à passer bloque aussi, pour qu'on le retire de la liste.
  - La suite ne peut ainsi ni rester rouge en permanence, ni être « verdie » en silence.
- **Contre-épreuve systématique.** Chaque test a été lancé contre la production avant correction, pour prouver qu'il voit le défaut. Les tests statiques fabriquent eux-mêmes un cas fautif.

Lancement de toute la batterie : `npm run test:beton`. Elle utilise quatre comptes de démonstration (propriétaire, membre, revue-comptable, promesses).

## 3. Ce que la nouvelle méthode a trouvé

### Corrigé dans le code (branche `claude/revue-code-239757`)

| Réf | Gravité | Défaut | Preuve |
|---|---|---|---|
| F2 | Moyen (argent) | Le serveur arrondissait chaque ligne avec l'ancienne formule, que `test:montants` démontre fausse. L'écran affichait 0,5 × 2,01 € = 1,01 €, la facture enregistrait 1,00 €. Sur dix lignes ordinaires, la facture perdait 0,10 €. Le défaut touchait la création et la modification d'une facture, la création d'un devis et les factures récurrentes. | `test:montants-serveur` : en production avant correction, 3/15. Corrigé, 15/15. |
| F4 | Moyen (conformité) | Une facture ou un devis acceptait un taux de TVA de 250 %, de −20 % ou de 7 % (abrogé). Un prix de 10^308 donnait une facture à 0 €. | Même test. |
| F5 | Moyen | La modification d'un devis reprenait les totaux envoyés par le navigateur, sans lien avec les lignes. Un devis à signer pouvait afficher « TTC 999 999 € » sur des lignes à 100 €. | Même test. |
| F6 | Faible | La liste des champs acceptés à la création de facture citait `title`, une colonne inexistante : erreur 500. | Nouveau contrôle `check:listes-blanches` : chaque champ accepté par une route doit exister dans sa table. |
| F11 | **Élevé** (conformité) | Le numéro de facture envoyé par l'appelant était repris tel quel à la création. Un appel direct choisissait son numéro, ce qui cassait la séquence continue exigée (art. 242 nonies A). Contre-épreuve : « CHOISI-… » accepté en production. Le numéro vient désormais toujours de la séquence. | `test:montants-serveur`. |
| F12 | Moyen | Les modèles de factures récurrentes n'avaient aucun contrôle de taux ni de montant. Le cron émettait et envoyait sans relecture une facture à 250 %. Un montant démesuré dans un seul modèle faisait planter la boucle : plus aucune facture récurrente n'était émise ce jour-là, pour aucun compte. Contrôle ajouté à la création du modèle et au cron, qui écarte le modèle fautif et continue. | Même test (création). Le cron n'est jamais lancé depuis le poste. |
| F13 | Faible | Un taux vide valait 0 %. Un produit quantité × prix démesuré passait le contrôle, puis plantait après numérotation. L'écran de devis arrondissait encore à l'ancienne une ligne de catalogue horaire. | Même test. |

Relecture indépendante (agent séparé, qui n'a reçu que les promesses) :
- elle a trouvé F11, F12 et F13, ainsi qu'un défaut **dans la migration elle-même** : l'avoir d'une facture déposée sur Chorus Pro serait devenu impossible, car l'avoir recopiait une marque de dépôt. C'est corrigé dans la route d'avoir ;
- ses deux points « à vérifier » sont levés dans le catalogue de production : toutes les colonnes citées existent, `items` est bien `jsonb`, et la politique `member_select` existe.

Mise en œuvre : un seul fichier, `lib/lignes-document.ts`, porte le total exact d'une ligne et le contrôle des taux et montants. Les quatre routes l'appellent.

### Décisions du 01/12/2026 et leur mise en œuvre

Selim : « mets en place le bon fonctionnement que tu juges le meilleur sur tous les aspects, corrige le reste de la manière la plus pertinente ».

| Réf | Gravité | Défaut | Décision et correctif |
|---|---|---|---|
| F1 | **Élevé** | En contournant l'application, la base laissait faire ce que les routes interdisent :<br>• changer montant et numéro d'une facture payée ;<br>• la remettre en brouillon ;<br>• inventer un dépôt Chorus Pro ou un statut de la Plateforme Agréée ;<br>• créer une facture déjà « payée » ;<br>• pour un membre sans droit : marquer « envoyée ». | **La base ne fait plus confiance à l'application.** Les déclencheurs `invoices_integrite` et `proposals_integrite` (migration `20261201_factures_integrite_en_base.sql`) appliquent les règles quel que soit le chemin. Les écritures du serveur (plateformes, crons, signature publique, Stripe) ne sont pas concernées. |
| D2 / F10 | **Élevé** | Une facture envoyée restait modifiable et supprimable. Une facture payée se « dégelait » en deux gestes. | **Facture figée dès l'émission** : le contenu ne change plus, elle ne redevient pas brouillon, ne s'annule pas par son statut (sinon elle sortirait du FEC sans contrepartie) et ne se supprime pas. On corrige par un avoir (art. 242 nonies A et 289 du CGI). Appliqué dans la route, à l'écran (la suppression n'est proposée que pour un brouillon) et en base. L'écran ne modifiait de toute façon jamais une facture après sa création : aucun usage n'est perdu. |
| F14 | Moyen | Un devis signé restait modifiable, ce qui invalidait l'empreinte de signature. | **Devis signé figé** : ni le contenu ni le statut ne changent. Seule la signature du client le rend « signé ». La piste de signature, l'approbation, le lien public et la date de lecture sont écrits par le serveur seul. |
| D3 | Élevé | Taux de ligne différent du taux de la facture : la TVA était calculée au taux de la ligne mais déclarée au taux de la facture, dans le Factur-X comme sur le PDF. | Le Factur-X et le PDF déclarent le **taux effectif** de chaque groupe de lignes. |
| F3 | **Élevé** | Une ligne à 0 % dans une facture à plusieurs taux produisait un Factur-X rejeté (catégorie « S » à taux nul, sans motif). | Le groupe à 0 % reçoit la catégorie et la mention que `lib/exoneration.ts` donne à une facture entière à 0 % (franchise, autoliquidation, export, ou « TVA non applicable » à préciser). Aucune qualification fiscale n'est inventée. Le PDF imprime la mention de la part exonérée. |
| F7 | Faible | Une trentaine de routes répondaient « erreur 500 » à un corps illisible. | Lecture du corps sans exception (`lib/corps-requete.ts`) : réponse 400. Titre de devis exigé avant la numérotation. Mise à jour de profil vide refusée. |
| F8 | Faible | « Succès » annoncé sans rien supprimer, ou 500 sur la ressource d'autrui. | Réponse 404 quand rien n'a été modifié ou supprimé (catalogue, modèles, équipe, devis). |
| F9 | – | `/api/demo/end` répond 200 sans session. | **Faux positif** : voulu, la fin de démo est idempotente (elle part aussi après la purge). |

Les tests portent désormais ces règles. Leurs listes d'écarts connus sont **vides** : tout échec est nouveau.

### Reste ouvert

- **Numérotation à la création.** Le numéro est attribué dès le brouillon, et supprimer un brouillon laisse donc un trou dans la séquence. La solution propre est de numéroter à l'émission. C'est un changement de fond (écran, avoirs, acomptes), à mener dans une session dédiée.
- **Audit de novembre**, non couverts par cette revue :
  - D4 : ordre des événements Stripe et double abonnement ;
  - D5 : IA sans quota ni garde démo ;
  - D6 : bibliothèque OpenAI vulnérable (v4 → v7).

### Ce qui tient

- **Droits en base.** Les 342 vérifications de la matrice des droits passent. Aucun rôle ne lit ni n'écrit hors de son périmètre, sur aucune des 25 tables. Aucune fonction n'est appelable hors de son espace.
- **Routes.** Aucune route ne sert de donnée à un anonyme. Aucune ne laisse un étranger ou un comptable modifier les données d'un client : vérifié en relisant ces données après chaque attaque.

## 4. Carte de couverture de la nouvelle batterie

| Surface | Découverte automatique | Rôles | Opérations |
|---|---|---|---|
| Tables (25) | Schéma de la base | 5 | lire, créer, modifier, supprimer |
| Fonctions (10) | Schéma de la base | 5 | appel |
| Routes (89) | Arborescence `app/api` | anonyme, étranger, comptable, titulaire | toutes les méthodes exportées |
| Factur-X | Tirage aléatoire (graine fixe) | – | 11 règles EN 16931 × 4 000 factures |
| Montants enregistrés | Recherche des cas départageants | titulaire | facture et devis, création et modification |
| Listes de champs acceptés | 6 listes | – | confrontées au schéma |

**Non couvert à ce jour** (prochaines étapes de la méthode) :
- les routes à coût ou à effet externe (IA, Stripe, Super PDP), qui ne reçoivent que l'anonyme ;
- les routes à paramètre de requête autre que `id` ;
- la validation par le **validateur officiel** Factur-X : les règles sont réimplémentées ici, pas le Schematron complet ;
- les tests de mutation, qui mesurent si les tests attrapent des bugs introduits volontairement.

## 5. Mise en production du 01/12/2026

- **Code :** c70a9e9 sur main, `check:prod` vert.
- **Migration :** `20261201_factures_integrite_en_base` appliquée **après** le déploiement du code, car la création de facture passe désormais par le serveur.
- **Batterie en production :**
  - matrice base : 371/371 ;
  - montants et documents figés : 23/23 ;
  - matrice routes : 514/514, sans erreur 500 ni écart connu ;
  - suites existantes sans régression : promesses 22/22, devis 11/11, permissions 27/27, équipe 27/27, envois 20/20, rôles 50/50, catalogue 25/25.
- **Avoirs : 18/20.** Les 2 échecs viennent du compte de test de la Plateforme Agréée, « Non raccordé » : ce compte n'est plus raccordé au bac à sable. Ils ne viennent pas des correctifs, mais ce n'est pas vérifié plus avant.
- **Non rejoués** (limite de comptes de démonstration) : `test:crons` et `test:revue-2026-11`.
