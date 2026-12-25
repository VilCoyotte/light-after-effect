# Cahier des charges — Éditeur d'animations 2D

**Version :** 0.1 — document de référence initial  
**Date :** 16 décembre 2026  
**Statut :** cadrage fonctionnel et technique, à consolider par les POC  
**Nom du logiciel :** à définir

---

## 0. Rôle et statut du document

Ce document constitue la référence du projet et a vocation à être placé à la racine du dépôt Git. Il s'adresse au porteur du projet et aux agents de développement (Codex notamment). Il ne constitue pas un ordre de développer l'intégralité du logiciel en une seule itération.

Les statuts suivants distinguent les décisions :

- **[ACQUIS]** : besoin exprimé par le porteur du projet ou orientation explicitement retenue dans les échanges.
- **[PROPOSÉ]** : spécification issue du cadrage, à valider par l'usage ou par décision du porteur. Elle ne doit pas être interprétée comme définitivement approuvée.
- **[OUVERT]** : décision non prise ou faisabilité à vérifier.
- **[EXCLU]** : hors périmètre initial.

Les deux usages prioritaires sont la réalisation d'illustrations techniques et pédagogiques et l'animation de personnages 2D, notamment Zip et Bonk. Les fonctions détaillées ci-dessous sont une cible progressive, pas le contenu obligatoire de la première version.

---

## 1. Vision et objectifs

### 1.1 Besoin [ACQUIS]

Créer un logiciel de création d'animations 2D, simple, rapide à prendre en main, adapté à la manière de travailler de son premier utilisateur.

Les outils existants de motion design sont jugés trop difficiles à apprendre pour produire de petites animations. Le projet ne cherche ni à reproduire After Effects, ni à devenir un logiciel de montage. Il vise à offrir une expérience originale centrée sur la production d'animations destinées notamment à Kdenlive.

### 1.2 Usages principaux [ACQUIS]

- Illustrer une explication technique, scientifique ou documentaire.
- Présenter et animer des textes, des titres, des chiffres et des légendes.
- Mettre en évidence une partie d'un schéma, par un zoom, un déplacement, un tracé ou une annotation.
- Animer les personnages et les décors de Zip et Bonk.
- Créer des éléments visuels autonomes pouvant être intégrés à une vidéo réalisée dans Kdenlive.

Applications envisagées : Le Haricot Spatial, L'Album de Jadis, Zip et Bonk ; éventuellement des contenus promotionnels pour d'autres projets.

### 1.3 Résultat attendu [ACQUIS]

L'utilisateur crée une animation dans l'application, l'exporte sous forme de vidéo ou d'images, puis effectue son montage, sa sonorisation et ses raccords avec les autres séquences dans Kdenlive.

L'application ne doit pas exiger d'apprendre le vocabulaire ni les méthodes de travail d'un logiciel professionnel de composition pour effectuer les opérations courantes.

### 1.4 Critère directeur d'ergonomie [PROPOSÉ]

Une animation élémentaire doit pouvoir être réalisée en quelques minutes, sans tutoriel préalable, sans rechercher une fonction enfouie dans des menus et sans manipuler manuellement des dizaines de valeurs.

L'objectif « deux minutes pour une animation simple » est une ambition à mesurer lors des essais utilisateur, non une promesse de performance validée.

---

## 2. Périmètre

| Domaine | Statut | Priorité |
|---|---|---|
| Application desktop, fonctionnement local et hors ligne | ACQUIS | Fondamental |
| Création et manipulation de scènes 2D | ACQUIS | Fondamental |
| Animations par actions simples, sans obligation de keyframes | ACQUIS (principe), PROPOSÉ (mécanisme) | Fondamental |
| Texte et effets textuels | ACQUIS | Très élevée |
| Zoom et déplacements dans une illustration | ACQUIS | Très élevée |
| Flèches, formes, courbes, annotations, graphiques | PROPOSÉ | Élevée |
| Export intégrable dans Kdenlive | ACQUIS | Fondamental |
| Export transparent | PROPOSÉ, à valider tôt | Très élevée |
| Groupes, parentage et pivots | PROPOSÉ | Élevée |
| Animation de personnages | ACQUIS (usage), OUVERT (technique) | Élevée |
| Bibliothèque personnelle d'animations et d'objets | PROPOSÉ | Élevée |
| Filtres, masques, particules | PROPOSÉ | Progressive |
| Import et animation de clips vidéo | OUVERT | Non prioritaire |
| 3D, tracking, compositing avancé | EXCLU initialement | — |
| Audio, montage multipiste vidéo, transitions de montage | EXCLU | — |

### 2.1 Environnement cible

- **[ACQUIS]** Linux, en priorité l'environnement Linux Mint de l'utilisateur ; aucun service distant nécessaire au fonctionnement normal.
- **[PROPOSÉ]** Windows en cible secondaire, sans introduire de complexité prématurée. macOS n'est pas une cible initiale.
- **[PROPOSÉ]** Application adaptée à un ordinateur de bureau ou portable, souris et clavier ; pas d'interface mobile dans la V1.
- **[PROPOSÉ]** Le code pourra être développé et testé sur le matériel disponible, y compris le portable HP Omen équipé d'une GTX 1050 4 Go. Les limites matérielles réelles seront mesurées.

---

## 3. Principes ergonomiques

### UX-01 — Manipulation directe

Importer ou créer un objet, le sélectionner sur la scène, le déplacer à la souris, le redimensionner avec des poignées et le faire pivoter sans saisir obligatoirement de coordonnées numériques.

### UX-02 — Action exprimée selon l'intention

Présenter des actions telles que « Déplacer », « Faire apparaître », « Zoomer », « Faire rebondir », « Écrire lettre par lettre ». L'utilisateur ne doit pas devoir décomposer mentalement chaque action en propriétés techniques.

### UX-03 — Paramètres contextuels

Afficher uniquement les paramètres pertinents pour l'objet ou l'action sélectionnée ; prévoir un accès facultatif aux réglages avancés. Fournir des valeurs initiales raisonnables.

### UX-04 — Prévisualisation

Permettre de voir immédiatement les modifications sur la scène et de parcourir la durée de l'animation. Les effets devraient être illustrés par un aperçu compréhensible, idéalement animé, avant leur application.

### UX-05 — Non-destructivité

Une animation et ses paramètres restent modifiables. L'ajout d'un effet n'altère pas le fichier source. Le déplacement dans le temps ne modifie pas les données de base du projet.

### UX-06 — Cohérence

Une même interaction doit avoir le même comportement d'un type d'objet à l'autre lorsque cela a du sens. Éviter les modes cachés, les manipulations exigeant plusieurs étapes inutiles et les dialogues de confirmation pour des opérations facilement annulables.

### UX-07 — Simplicité sans impasse

Les réglages avancés, notamment les images clés et les interpolations personnalisées, restent une possibilité future. Ils ne doivent jamais être un préalable aux cas d'utilisation élémentaires.

### UX-08 — Interface originale et évolutive

Une organisation candidate comprend une bibliothèque de ressources et d'effets, une scène centrale, un panneau de propriétés et une timeline. Ni la disposition, ni les raccourcis, ni l'organisation exacte des menus ne sont figés avant un prototype manipulable.

**Critères d'acceptation :** le porteur du projet peut créer un objet, lui appliquer une animation, régler sa durée, la prévisualiser et l'exporter sans aide extérieure. Tester sur une situation réelle, pas uniquement sur des composants isolés.

---

## 4. Projets et ressources [PROPOSÉ]

### 4.1 Projet

Un projet représente une animation indépendante destinée à être exportée. Il contient au minimum :

- Un nom, une durée et des dimensions de sortie.
- Une cadence d'images (FPS) et un fond uni ou transparent.
- Les objets de la scène, leur ordre d'affichage, leur hiérarchie et leurs propriétés.
- Les actions, paramètres d'animation et réglages de caméra.
- Les références aux ressources graphiques, polices et autres dépendances nécessaires.

Valeurs initiales candidates : 1920 × 1080, 25 FPS, 10 secondes. Ces valeurs doivent être configurables et seront affinées en fonction des projets Kdenlive réels ; elles ne sont pas imposées.

### 4.2 Persistance

- Créer, ouvrir, enregistrer, enregistrer sous et fermer un projet.
- Stocker un format JSON versionné avec des identifiants stables pour les entités.
- Gérer les chemins de ressources de manière portable (dossier projet et chemins relatifs, de préférence).
- Signaler clairement une ressource absente et permettre sa relocalisation.
- Prévoir une sauvegarde atomique et une récupération en cas d'interruption ; la sauvegarde automatique est à intégrer dès que nécessaire.
- Ne pas inclure les données de lecture transitoires, l'état GPU ou les références internes à PixiJS dans le format métier.
- Assurer la compatibilité des projets entre versions par des migrations explicites, lorsque le schéma évolue.

Le conditionnement final (dossier, archive ou autre format) est ouvert. Il ne faut pas bloquer le POC sur ce choix.

### 4.3 Ressources importées

- PNG, JPEG : prioritaires ; conserver la transparence des PNG.
- SVG : support à tester, particulièrement pour textes, dégradés, filtres et chemins complexes. Distinguer affichage d'un SVG importé et édition de ses composants.
- WebP et autres formats courants : candidats.
- Import par sélecteur de fichiers, puis glisser-déposer.
- Miniatures et possibilité de réutiliser une même ressource dans plusieurs instances.
- Vérification des dimensions, des formats et des erreurs de lecture sans arrêt brutal de l'application.

**Acceptation :** enregistrer un projet comportant plusieurs instances, le fermer, le rouvrir et retrouver une animation visuellement identique. Déplacer un projet portable et ne perdre aucune ressource embarquée. Une ressource manquante est signalée sans effacer l'objet.

---

## 5. Éditeur de scène et modèle d'objets [PROPOSÉ]

### 5.1 Types d'objets

| Type | Propriétés spécifiques candidates |
|---|---|
| Image | Référence, dimensions, recadrage |
| Texte | Contenu, police, taille, couleur, style, alignement, interligne, espacement |
| Rectangle | Largeur, hauteur, remplissage, contour, coins arrondis |
| Ellipse / cercle | Rayons, remplissage, contour, arc visible |
| Ligne et polyligne | Points, épaisseur, style, couleur |
| Courbe | Points et contrôles, tracé, épaisseur |
| Flèche | Points de départ et d'arrivée, tête, épaisseur, courbure |
| Groupe | Enfants, transformation commune |
| Caméra | Cadrage, centre, zoom, rotation ; objet logique non dessiné dans l'export |

Propriétés communes : identifiant, nom, visibilité, transformation, pivot, opacité, ordre d'affichage, verrouillage dans l'éditeur, intervalle de présence, actions et éventuel parent.

### 5.2 Opérations

- Sélection simple et multiple, déplacement, rotation, redimensionnement avec ou sans conservation des proportions.
- Duplication, renommage, suppression, réorganisation des calques.
- Affichage et verrouillage des objets.
- Alignement des objets, guides et magnétisme désactivable (progressif).
- Définition du pivot directement sur la scène.
- Groupement, dégroupement et parentage ; interdire les cycles de parentage.
- Zoom et panoramique de l'espace de travail indépendants de la caméra exportée.
- L'utilisateur doit pouvoir récupérer un objet sorti de la zone visible.

### 5.3 Transformations

Chaque objet dispose de coordonnées locales. Le parent transmet sa transformation à ses enfants. Le moteur compose les transformations jusqu'aux coordonnées de la scène.

La gestion des pivots, de la modification du parent et du redimensionnement non uniforme doit faire l'objet de tests. Lors d'un changement de parent, la conservation de la position visuelle à l'instant courant est un comportement proposé ; le traitement des animations existantes devra être défini avant implémentation.

### 5.4 Annuler / rétablir

Prévoir un historique de commandes ou de transactions métier. Un glisser-déposer, un redimensionnement ou un déplacement de bloc constitue une opération logique, plutôt qu'une multitude d'étapes par événement souris.

**Acceptation :** importer deux images, les superposer correctement, déplacer et faire pivoter chacune autour d'un pivot choisi, les grouper puis déplacer le groupe. Annuler et rétablir les modifications, sans changement involontaire des propriétés.

---

## 6. Moteur d'animation [PROPOSÉ]

### 6.1 Principe

Séparer l'état de référence d'un objet et son état évalué à un instant donné. Une action décrit une évolution temporelle ; elle ne doit pas accumuler ses modifications sur le rendu précédent.

Par exemple, une action de déplacement de X = 100 à X = 500, débutant à 0 s et durant 2 s, détermine directement X à n'importe quel instant en fonction de l'interpolation.

Le moteur doit pouvoir calculer une image indépendamment du chemin temporel emprunté pour y parvenir. Cette propriété est fondamentale pour le scrubbing, l'export et la reproductibilité.

### 6.2 Modèle d'action candidat

Une action contient notamment :

- Identifiant et type d'action enregistré.
- Identifiant de l'objet ou de la caméra ciblée.
- Instant de départ et durée.
- Paramètres métier (destination, angle, amplitude, fréquence, etc.).
- Interpolation, répétition et éventuel comportement de fin.
- Informations nécessaires à la résolution de conflits avec d'autres actions.

Le modèle ne contraint pas le moteur à stocker des keyframes générées : il peut calculer directement les actions paramétriques et réserver les keyframes aux besoins avancés.

### 6.3 Actions ponctuelles

- Déplacement d'un point à un autre.
- Rotation, changement d'échelle, zoom sur un objet.
- Apparition, disparition, modification d'opacité.
- Suivi d'une trajectoire droite ou courbe.
- Modification de couleur, épaisseur, rayon, longueur ou autre propriété graphique compatible.
- Révélation progressive d'une forme ou d'un tracé.

### 6.4 Actions continues ou répétitives

- Rotation en continu.
- Oscillation, balancement, flottement.
- Pulsation, rebond, tremblement, clignotement.
- Répétition selon un nombre de cycles ou une durée.
- Lecture aller-retour, lorsque le comportement le permet.

Les modalités de répétition et d'arrêt doivent produire un résultat prévisible, y compris lorsque la durée de la piste est raccourcie.

### 6.5 Interpolation

Prévoir initialement linéaire, accélération, décélération, accélération-décélération et valeur fixe par paliers. Proposer leurs usages en termes visuels plutôt que mathématiques.

Des courbes de Bézier personnalisables constituent une évolution optionnelle. Les angles doivent distinguer un changement vers un angle cible (trajet choisi) d'une rotation en nombre de tours.

### 6.6 Composition des actions et conflits

C'est l'un des enjeux majeurs du projet.

Un objet doit pouvoir se déplacer en même temps qu'il tourne et apparaît progressivement. Les actions agissant sur des propriétés indépendantes doivent donc se composer naturellement.

Pour deux actions concurrentes agissant sur une même propriété, éviter tout comportement implicite dépendant de l'ordre des événements UI. Le choix initial recommandé est :

- Distinguer les modifications absolues des effets relatifs/additifs.
- Détecter les chevauchements incompatibles entre actions absolues.
- Les signaler clairement et demander une résolution avant de considérer la combinaison comme valide.
- Définir explicitement l'ordre et les règles de composition des effets relatifs supportés.
- Ne proposer qu'un ensemble limité de compositions bien définies lors du premier incrément.

Pour une action ponctuelle, déterminer si elle conserve sa valeur finale ou revient à l'état antérieur. Pour un effet répétitif, définir la valeur avant et après l'intervalle. Ce comportement pourra être spécifique à l'action, mais doit être documenté et visible pour l'utilisateur.

Pour une action successive utilisant un départ automatique, calculer son départ à partir de l'état pertinent à cet instant, sans créer de dépendance circulaire. Tester les modifications de durée, de position et d'ordre.

### 6.7 Temps et déterminisme

Utiliser une représentation précise du temps (par exemple des ticks entiers ou des indices d'images aux cadences supportées). La représentation définitive est à valider au POC.

- Le temps d'édition ne dépend pas de la vitesse de rendu.
- La lecture interactive se synchronise sur une horloge monotone.
- L'export calcule des instants d'échantillonnage explicites.
- Une animation de durée D et de cadence entière F dont le produit est entier produit exactement D × F images, aux instants n/F pour n allant de 0 à D × F − 1. Pour les autres cas, définir la règle d'arrondi.
- Les effets aléatoires doivent utiliser une graine stable et être évaluables de manière reproductible. Éviter une dépendance à l'état de simulation précédent ; si une simulation l'impose, prévoir un mécanisme explicite de cache et de reconstruction.
- Les performances peuvent différer entre prévisualisation et export, mais le résultat graphique au même instant doit rester cohérent.

**Acceptation :** un objet se déplace, tourne et change d'opacité simultanément. Aller directement à 1,5 s ou y arriver en lisant depuis 0 s donne le même état. Revenir au début retrouve la configuration attendue. Modifier une action modifie les images suivantes sans dérive cumulative.

---

## 7. Timeline et lecture [PROPOSÉ]

### 7.1 Concept

La piste principale d'un objet permet de voir sa période de présence. Des sous-pistes présentent ses actions sous forme de blocs portant des noms compréhensibles.

Exemple : un texte de 0 à 8 s, action « Écriture » de 0 à 2 s, action « Pulsation » de 2 à 7 s, action « Disparition » de 7 à 8 s.

La présentation par blocs est une hypothèse ergonomique à valider avant de généraliser la timeline.

### 7.2 Fonctions

- Réglette temporelle, tête de lecture déplaçable.
- Lecture, pause, arrêt, retour au début, image précédente/suivante, boucle facultative.
- Zoom temporel, défilement horizontal et vertical synchronisé.
- Déplacement et redimensionnement des blocs à la souris.
- Double-clic ou sélection pour ouvrir leurs paramètres.
- Duplication, suppression et copier-coller des actions.
- Magnétisme aux images, tête de lecture et autres repères, avec désactivation.
- Indication claire des actions simultanées et des éventuels conflits.
- Sélection multiple, repliement des pistes et raccourcis utiles à intégrer progressivement.
- Édition numérique facultative de l'instant de début et de la durée pour les cas précis.

Les blocs ne doivent pas être limités arbitrairement à une seule action par objet. Une action doit cependant rester dans un intervalle valide ; la gestion des actions dépassant la durée du projet doit être explicite (proposition d'allongement ou signalement, pas de suppression silencieuse).

### 7.3 Keyframes

Leur édition graphique avancée n'est pas nécessaire au POC. Prévoir une architecture extensible permettant d'ajouter un mode de réglage direct de propriétés si l'usage le justifie. Ne pas imposer des keyframes à tous les comportements répétitifs ou procéduraux.

**Acceptation :** déplacer un bloc de 1 à 3 s, doubler sa durée, prévisualiser le résultat immédiatement, annuler l'opération et retrouver le résultat précédent.

---

## 8. Texte et motion design [ACQUIS pour le besoin, PROPOSÉ pour le détail]

### 8.1 Édition du texte

Le texte est un objet éditable, et non une image figée. L'utilisateur doit pouvoir modifier son contenu et sa mise en forme après l'ajout d'animations.

Fonctions candidates : choix des polices locales, taille, graisse, italique, couleur, contour, ombre, alignement, texte multiligne, espacement des lettres et des lignes.

### 8.2 Effets textuels

| Effet | Paramètres principaux |
|---|---|
| Machine à écrire | Durée ou vitesse, sens, présence et apparence du curseur |
| Apparition lettre par lettre | Délai, direction, durée individuelle, interpolation, déplacement |
| Apparition mot par mot | Délai, durée individuelle, interpolation |
| Apparition ligne par ligne | Ordre, délai, direction |
| Fondu | Opacité initiale/finale |
| Glissement | Direction, distance, interpolation |
| Zoom | Échelle initiale/finale, pivot |
| Rebond de caractères | Amplitude, décalage temporel, amortissement |
| Ondulation | Amplitude, fréquence, phase |
| Espacement progressif | Espacement initial/final |
| Flou vers net (et inverse) | Intensité, durée |
| Changement de couleur | Couleurs de départ et d'arrivée |
| Révélation par masque | Direction, forme, progressivité |
| Surlignage / soulignement tracé | Couleur, épaisseur, durée |
| Compteur numérique | Valeurs, décimales, unités, format, interpolation |

Les effets simples sur le texte entier sont prioritaires, puis la révélation caractère par caractère et les compteurs. Les effets de déformation plus avancés sont à examiner ultérieurement.

### 8.3 Contraintes typographiques

- Préserver les accents, apostrophes, espaces, retours à la ligne et caractères spéciaux.
- Segmenter les caractères visibles de manière appropriée (graphèmes plutôt que simples unités UTF-16), notamment pour les accents combinés.
- Préserver autant que possible la mise en page finale pendant les révélations progressives, sans déplacement indésirable des caractères déjà visibles.
- Tester crénage, ligatures, texte proportionnel et multiligne. Les transformations individuelles des glyphes ne doivent pas casser systématiquement la mise en forme.
- Établir au POC texte les limites de prise en charge des écritures complexes, polices de remplacement et emoji.
- Éviter que l'export et la prévisualisation utilisent des polices différentes. Signaler les polices manquantes.

**Acceptation :** créer « L’évolution de l’énergie », choisir « Machine à écrire », définir 2 s, modifier le texte et réexporter sans recréer l'action. Faire apparaître un nombre de 0 à 42 850 avec un suffixe « km » et un format cohérent. Contrôler que les accents et l'alignement sont corrects.

---

## 9. Illustrations techniques et scientifiques [PROPOSÉ]

### 9.1 Formes et annotations

Les formes sont manipulables et leurs propriétés sont animables. Les lignes et les flèches ne se limitent pas à des images importées.

- Flèches fixes ou animées, avec orientation et longueur ajustables.
- Tracé progressif de segments, polylignes et courbes.
- Cercles, contours, encadrés, surlignages et zones de mise en évidence.
- Légendes et traits de rappel ; possibilité de les attacher à un objet ou à un point de la scène.
- Fondu ou assombrissement d'autres éléments pour mettre en évidence une partie du schéma, via des outils non destructifs.

### 9.2 Représentation de mouvements et données

- Déplacement d'objets sur des trajectoires visibles ou invisibles.
- Représentation d'un flux (particules, petits marqueurs ou flèches répétées).
- Compteurs et valeurs changeantes.
- Graphiques simples (barres, courbes) à construire progressivement. Leur définition exacte et la saisie/import des données sont ouverts.
- Vue éclatée 2D par séparation animée de composants d'un mécanisme, sans moteur 3D nécessaire.
- Évolution possible : tracé d'un itinéraire sur une carte, symboles scientifiques réutilisables, annotations complexes.

### 9.3 Caméra virtuelle 2D

Distinguer clairement le zoom de l'espace de travail, la mise à l'échelle d'un objet et le zoom de la caméra exportée.

La caméra cadre la scène dans le rectangle de sortie. Proposer des actions telles que :

- Cadrer la scène complète.
- Zoomer sur une zone définie directement à la souris (rectangle ou point).
- Se déplacer horizontalement ou verticalement vers une zone.
- Dézoomer vers un cadrage antérieur.
- Pivoter ou trembler (secondaire).

Le rectangle de cadrage doit tenir compte du ratio de sortie, avec une règle claire de cadrage. Les transitions utilisent les mêmes principes temporels que le reste du moteur.

Les éléments suivent la caméra par défaut ; l'éventuel mode d'objets fixes à l'écran (titres, légendes) est proposé pour une étape ultérieure.

**Acceptation :** afficher un schéma comportant plusieurs pièces, zoomer pendant 2 s sur l'une d'elles, animer une flèche et une légende, puis revenir à la vue d'ensemble. Le mouvement de caméra doit être présent dans le fichier exporté, contrairement au zoom de l'espace de travail.

---

## 10. Animation de personnages — Zip et Bonk

### 10.1 Approche initiale [PROPOSÉ]

Partir de personnages composés d'images transparentes séparées (tête, tronc, bras, avant-bras, mains, jambes, etc.). Les parties du personnage sont des objets 2D disposés dans une hiérarchie, avec des pivots réglables aux articulations.

Faire tourner le bras entraîne naturellement l'avant-bras et la main ; déplacer le personnage entraîne l'ensemble de ses parties. Prévoir plusieurs dessins de visage ou de bouche que le personnage peut afficher successivement lorsque ce besoin est confirmé.

### 10.2 Fonctions progressives

- Construire et sauvegarder un personnage réutilisable.
- Définir sa hiérarchie, ses articulations et son ordre d'affichage.
- Créer une pose et l'animer vers une autre pose.
- Combiner déplacement du personnage et animation de ses membres.
- Enregistrer des gestes, démarches et cycles simples réutilisables.
- Réutiliser les éléments d'un personnage sans reconstruire son rig dans chaque projet.

### 10.3 Techniques avancées [OUVERT]

Cinématique inverse (déplacement de la main entraînant le coude et l'épaule), contraintes articulaires, os, déformation souple d'images par maillage, morphing de formes et synchronisation labiale ne sont pas des impératifs initiaux.

La synchronisation audio automatique ne fait pas partie du périmètre acquis. Une succession manuelle de poses de bouche reste envisageable sans introduire de piste audio.

**Acceptation initiale :** créer un personnage de plusieurs images, lui faire lever le bras puis déplacer l'ensemble sans décalage des articulations. Enregistrer et réutiliser ce personnage et un geste dans un nouveau projet.

---

## 11. Effets graphiques et bibliothèque [PROPOSÉ]

### 11.1 Effets

Prioriser opacité, couleur, flou, ombre portée, lueur et masques simples. Prévoir ensuite des effets de particules et de déformation selon les besoins.

Différencier :

- Un style permanent d'objet (par exemple une ombre).
- Une action temporelle (par exemple un flou qui diminue).
- Un effet procédural (par exemple des particules suivant une trajectoire).

Chaque effet doit déclarer ses paramètres, valeurs par défaut, types d'objets compatibles et éventuelles propriétés affectées. L'utilisateur peut modifier, activer, désactiver ou retirer l'effet. L'ordre des filtres, masques et compositions doit être défini et testable.

### 11.2 Bibliothèque personnelle

Quatre types de contenus réutilisables sont envisagés :

1. **Ressource** : image, illustration, symbole.
2. **Objet ou groupe** : ensemble de propriétés et ressources, personnage éventuellement articulé.
3. **Preset d'animation** : une ou plusieurs actions, leurs paramètres et leur placement temporel relatif.
4. **Scène** : ensemble de plusieurs objets et animations.

Exemple : un preset « Titre scientifique » combine révélation lettre par lettre, rebond, changement de couleur et soulignement progressif.

Lors de la réutilisation, les actions doivent cibler les nouveaux objets, générer les identifiants nécessaires et préserver la cohérence des références. Les presets doivent déclarer les types compatibles. Leur durée, les paramètres spécifiques au nouvel objet et les valeurs absolues/relatives doivent faire l'objet de conventions explicites.

Le partage de presets en ligne et un éventuel magasin d'effets ne sont pas prévus.

**Acceptation :** sauvegarder une combinaison d'effets textuels et la réappliquer à un autre texte, sans recopier manuellement chaque paramètre ni modifier l'animation originale.

---

## 12. Export et intégration à Kdenlive

### 12.1 Exigences

**[ACQUIS]** Produire un fichier exploitable dans Kdenlive, sans gestion ni piste audio dans notre logiciel.

**[PROPOSÉ]** Permettre l'export sur fond transparent pour superposer un élément animé à une séquence existante dans Kdenlive. Ce point doit être validé très tôt, car il conditionne le cœur de l'usage.

Formats candidats :

| Sortie | Usage | Validation |
|---|---|---|
| MP4 / H.264 | Vidéo classique, fond opaque | POC obligatoire |
| Séquence PNG RGBA | Images sans perte, transparence | POC alpha prioritaire |
| MOV / ProRes 4444 ou autre codec alpha compatible | Fichier vidéo transparent | Essai réel Kdenlive requis |
| WebM / VP9 avec alpha | Alternative transparente | Essai réel Kdenlive requis |

La présence d'un conteneur MOV ou WebM ne garantit pas la transparence : le codec, les formats de pixels et le décodage de Kdenlive doivent être validés. Ni le H.264 MP4 standard ni un damier dessiné dans la vidéo ne satisfont le besoin de transparence.

### 12.2 Pipeline

1. Déterminer les paramètres de sortie et vérifier les ressources.
2. Créer un instantané immuable du projet.
3. Évaluer la scène à chaque instant d'échantillonnage.
4. Rendre à la résolution d'export, indépendamment de la taille de l'éditeur.
5. Extraire les pixels ou les images en préservant l'alpha lorsqu'il est requis.
6. Fournir les images à FFmpeg ou les écrire en fichiers PNG numérotés.
7. Terminer l'encodage, signaler le succès ou les erreurs.

La méthode d'envoi des images à FFmpeg (fichiers intermédiaires ou flux) est à valider. Éviter d'accumuler toutes les images en RAM ; imposer une limitation de la file des images en attente. Gérer les erreurs d'écriture, de disque et d'encodage. Une annulation doit arrêter le processus et ne pas présenter un fichier partiel comme une sortie réussie.

### 12.3 Réglages et UX

Résolution, FPS, format, fond, destination, durée complète ; plage d'export, qualité et compression en options ultérieures. Éviter les paramètres de codec trop techniques dans l'interface simple. Afficher la progression, permettre l'annulation, et fournir un message exploitable en cas d'erreur.

Les repères, les poignées, le damier de transparence et les autres éléments de l'éditeur ne doivent jamais être inclus dans le rendu.

### 12.4 Compatibilité et fidélité

- Valider les fichiers dans l'installation Kdenlive utilisée par le porteur.
- Vérifier dimensions, FPS, nombre d'images et durée à l'aide d'outils d'inspection.
- Vérifier la transparence, y compris aux bords semi-transparents, sur deux fonds de couleur différente dans Kdenlive.
- Tester les écarts éventuels de couleurs, gamma et alpha prémultiplié/non prémultiplié. Définir les conventions de bout en bout.
- Contrôler que pause, vitesse de la machine ou taille de la fenêtre n'influencent pas le contenu exporté.
- Une sortie vidéo opaque avec compression avec perte ne peut pas être exigée bit à bit identique à la prévisualisation ; comparer à un rendu de référence avant compression et selon une tolérance documentée.

**Acceptation :** une animation de 3 s à 25 FPS comporte 75 images, s'importe dans Kdenlive et peut être superposée à une autre vidéo lorsqu'elle est exportée dans le format transparent validé.

---

## 13. Architecture technique candidate

### 13.1 Choix à valider par POC

| Brique | Proposition | Rôle |
|---|---|---|
| Angular | UI | Éditeur, bibliothèque, propriétés, timeline |
| TypeScript | Langage principal | Modèle, commandes, animation, UI |
| PixiJS | Rendu 2D accéléré | Scène, textures, formes, transformations, filtres |
| Electron | Conteneur desktop | Fenêtre, vie du processus, distribution |
| Node.js (processus principal) | Services locaux | Fichiers, lancement de FFmpeg, tâches système |
| FFmpeg / ffprobe | Outils média | Encodage et inspection de sortie |
| JSON versionné | Données | Projets, presets, références, migrations |

Cette pile est adaptée aux compétences Angular de l'utilisateur et à l'approche utilisée sur Chess Trainer. Elle n'est pas verrouillée avant le POC.

Alternatives graphiques telles que Konva, Fabric ou un autre moteur seulement si PixiJS se révèle insuffisant sur les critères testés. Ne pas utiliser plusieurs moteurs de rendu en parallèle sans raison validée. Tauri et Rust ne sont pas nécessaires a priori.

### 13.2 Découpage logique

- **domain** : projet, objets, ressources, caméra, actions, validation, identifiants.
- **animation** : évaluation temporelle, interpolations, registre de comportements, composition.
- **rendering** : adaptation de la scène évaluée vers le moteur graphique.
- **editor** : opérations de sélection, manipulation, hit-testing, guides et outils.
- **timeline** : représentation et édition du temps et des actions.
- **effects** : définitions d'effets et paramètres.
- **assets/presets** : import, références, réutilisation, catalogue.
- **persistence** : sauvegarde, chargement, intégrité, migrations.
- **export** : planification du rendu, transfert des images, progression, annulation.
- **desktop** : processus Electron, accès aux fichiers, FFmpeg et services IPC.
- **ui** : composants Angular et orchestration des écrans.

Ces noms indiquent des responsabilités, pas une arborescence de fichiers imposée, ni des microservices. Une architecture TypeScript modulaire au sein d'un seul dépôt est suffisante.

### 13.3 Flux et contrats

```text
UI / outils / timeline
        |
        v
Commandes et historique --> état métier du projet
                                  |
                                  | + instant demandé
                                  v
                         évaluateur d'animation
                                  |
                                  v
                            scène évaluée
                                  |
                                  v
                          adaptateur de rendu
                           /              \
                   prévisualisation      export
                                            |
                                    FFmpeg / PNG
```

- Le modèle métier est indépendant d'Angular, du DOM, de PixiJS et d'Electron autant que possible.
- Le moteur d'animation peut être testé sans fenêtre graphique.
- La scène évaluée ne doit pas devenir une seconde source de vérité modifiable.
- La timeline et la scène utilisent les mêmes commandes pour modifier le projet.
- Prévisualisation et export partagent les mêmes règles d'évaluation et de rendu.
- Les interactions d'édition, comme la sélection et les guides, restent distinctes du rendu final.
- Les définitions d'actions et d'effets utilisent un registre typé, plutôt qu'une multiplication de cas spéciaux dispersés.
- Les opérations coûteuses et asynchrones ne doivent pas muter le projet depuis un autre processus.

### 13.4 Sécurité, packaging et licences

- Exécuter les tâches système dans un contexte Electron privilégié avec une interface IPC minimale et validée ; isoler le renderer, ne pas exposer une API Node générique à l'UI.
- Lancer FFmpeg avec un exécutable identifié et des arguments séparés, sans construction de commandes shell avec les valeurs utilisateur.
- Considérer les fichiers importés comme des données non fiables ; contrôler les tailles et références, notamment pour SVG et projets.
- Empêcher la sortie accidentelle du répertoire lors de l'import d'archives éventuelles.
- Vérifier les licences des dépendances, filtres, polices, codecs et binaires FFmpeg avant distribution. Ne pas présumer que toutes les combinaisons de codecs ont les mêmes conditions de redistribution.
- Pas de télémétrie, de compte obligatoire, de connexion cloud ou d'IA intégrée requis pour utiliser le logiciel.

---

## 14. Difficultés et risques techniques

Échelle indicative : 1 = élémentaire, 5 = difficulté importante. Ces notes sont relatives à la pile proposée et ne sont pas des estimations validées.

| Domaine | Difficulté | Risque | Stratégie |
|---|---:|---|---|
| Rendu 2D de base | 2/5 | Comportement des textures et limites GPU | POC sur Linux |
| Sélection et manipulation | 3/5 | Coordonnées, pivots, zoom éditeur, groupes | Tests de coordonnées et interactions |
| Moteur temporel | 3/5 | Dérive, états différents selon l'ordre de lecture | Évaluation déterministe |
| Composition d'actions | 4/5 | Chevauchements ambigus | Canaux et règles explicites |
| Timeline | 4/5 | Ergonomie et changements d'échelle | Prototype réduit, validation utilisateur |
| Texte par caractères | 3–4/5 | Mesures, crénage, ligatures, accents | POC typographique ciblé |
| Caméra | 2–3/5 | Cadrage, coordonnées, export | Tests de cadrage |
| Courbes et tracés | 3/5 | Précision et vitesse le long du chemin | Paramétrage par distance si nécessaire |
| Parentage et articulations | 3/5 | Pivots, rotations, changements de parent | Hiérarchie testée isolément |
| Cinématique inverse / déformation | 4–5/5 | Complexité du rig et qualité visuelle | Reporter après besoin réel |
| Masques, filtres, particules | 3–4/5 | Composition, performance, déterminisme | Effets isolés et tests de rendu |
| Export opaque | 3/5 | Transfert GPU/CPU, encodage, durée | POC complet |
| Export transparent | 3–4/5 | Codec, alpha, compatibilité Kdenlive | Essais réels avant engagement sur un format |
| Sauvegarde et historique | 3/5 | Intégrité, undo des opérations complexes | Transactions, migrations, tests |
| Stabilisation et simplicité | 4/5 | Accumulation de petits problèmes UX | Exercices concrets et retours du porteur |

Le plus gros risque produit n'est pas nécessairement mathématique : il est de recréer les contraintes ergonomiques des logiciels que le projet cherche à remplacer.

---

## 15. Exigences non fonctionnelles [PROPOSÉ]

- Fluidité de la manipulation et de la lecture dans des scènes usuelles.
- Adaptation à des résolutions et cadences différentes ; ne pas rendre toute la scène à pleine résolution inutilement lors d'une simple édition.
- Mémoire maîtrisée : libérer textures et ressources lors de la fermeture des projets, limiter le cache d'export.
- Interface réactive pendant les encodages ; vérifier rapidement si un contexte graphique dédié est nécessaire.
- Éviter les reconstructions complètes de la scène sur chaque mouvement de souris et les mises à jour Angular inutiles à chaque image.
- Gestion claire des erreurs : ressource manquante, police indisponible, projet invalide, codec impossible, échec disque.
- Fenêtre redimensionnable, textes lisibles, accès aux fonctions sans dépendre uniquement des couleurs.
- Fonctionnement autonome après installation des dépendances locales.
- Séparation stricte entre données d'édition et sorties générées.

### Mesures à réaliser lors des POC

Tester au minimum une animation de 10 s en 1080p, à 25 puis 30 FPS, comprenant plusieurs images, un texte et des transformations. Relever FPS de prévisualisation, mémoire approximative, temps d'export et éventuels artefacts. Ajouter ensuite une scène plus exigeante avec effets.

Il ne faut pas promettre un débit ou un nombre maximal d'objets avant mesure sur le matériel cible. Le test doit fournir un point de départ pour les optimisations.

---

## 16. POC et critères de décision

### POC A — Faisabilité de la chaîne principale [prioritaire]

Périmètre strict :

- Une application minimale avec une scène.
- Importer un PNG transparent, le déplacer, le redimensionner et le faire pivoter.
- Définir un déplacement avec deux positions et une durée, et une interpolation simple.
- Lire, mettre en pause et parcourir l'animation avec une tête de lecture rudimentaire.
- Produire un MP4, puis une séquence PNG RGBA si le rendu le permet.
- Tester au moins un format vidéo alpha candidat dans Kdenlive, sans repousser le sujet après la V1.

Pas de système complet de projets, pas de bibliothèque, pas de gestion audio, pas de rig, pas de timeline avancée, pas de travail de finition graphique.

**Validation :** la pile fonctionne sous Linux sur le matériel cible ; une animation de 3 s à 25 FPS s'exporte avec les bonnes dimensions et 75 images ; le rendu à un instant est indépendant du parcours temporel ; au moins une méthode de sortie transparente est confirmée dans Kdenlive ou un blocage est précisément établi.

### POC B — Ergonomie par actions

- Deux objets et plusieurs blocs représentant une translation, une apparition et une rotation.
- Déplacer et étirer les blocs, régler les paramètres, rechercher un instant.
- Tester des actions simultanées et un conflit simple.
- Comparer avec une approche à points de départ/arrivée directement sur la scène si nécessaire.

**Validation :** l'utilisateur juge le flux de création intuitif sur ses propres cas. En cas d'échec, modifier le concept avant d'investir dans une timeline complète.

### POC C — Texte, formes et zoom

- Écriture lettre par lettre d'un texte français et d'un texte multiligne.
- Flèche ou tracé progressif.
- Caméra zoomant sur une zone puis revenant à la vue initiale.
- Export fidèle aux aperçus.

**Validation :** les limites typographiques et graphiques sont connues et acceptables. Le porteur peut reproduire une illustration réellement utile pour ses vidéos.

### POC D — Articulations

À déclencher lorsque le socle est suffisamment avancé ; importer un personnage segmenté, régler des pivots, animer un bras et déplacer l'ensemble.

**Validation :** aucune dérive des articulations ; les poses sont modifiables. Décider ensuite si la cinématique inverse apporte un bénéfice significatif.

Chaque POC se termine par un constat et une décision explicite : poursuivre, ajuster la solution technique ou revoir le périmètre. Aucun POC ne doit déclencher automatiquement le chantier suivant.

---

## 17. Roadmap indicative

| Version | Objectif et contenu | Sortie attendue |
|---|---|---|
| POC | POC A, premières vérifications alpha | Animation élémentaire effectivement exportée |
| V0.1 | Éditeur de scène, ressources PNG/JPEG, calques, transformations, sauvegarde minimale | Scènes indépendantes sauvegardables |
| V0.2 | POC B puis moteur d'actions, timeline, interpolations, historique | Animations simples et combinées exportables |
| V0.3 | POC C (partie texte), édition de texte, premiers effets et compteurs | Titres animés pour Kdenlive |
| V0.4 | Formes, flèches, tracés, annotations, caméra ; fin POC C | Illustrations techniques complètes |
| V0.5 | Masques et filtres prioritaires, presets, réutilisation de scènes | Bibliothèque personnelle |
| V0.6 | POC D, groupes et parentage si non finalisés, personnages, poses et gestes | Première séquence Zip et Bonk |
| V1.0 | Stabilisation, packaging Linux, performance, ergonomie et corrections | Outil utilisable régulièrement en production personnelle |

Le socle de l'export et des transformations doit être établi tôt, puis maintenu à chaque étape. Le parentage peut être anticipé architecturalement avant son interface complète. La roadmap pourra être réordonnée selon le premier usage réel souhaité.

Aucune estimation ferme de charge n'est fournie avant les POC. Le projet est plus limité qu'After Effects, mais le temps nécessaire à l'ergonomie, à la timeline et à la stabilisation demeure incertain.

---

## 18. Cas de recette fonctionnelle

| ID | Scénario | Conditions de succès |
|---|---|---|
| REC-01 | Importer et animer une planète | Position initiale/finale, durée et rotation configurables ; actions simultanées |
| REC-02 | Créer un titre | Texte éditable, effet machine à écrire, fermeture et réouverture sans perte |
| REC-03 | Ralentir un mouvement | Redimensionnement de bloc, aperçu immédiatement cohérent |
| REC-04 | Scrubbing non linéaire | Même scène évaluée à t, quel que soit l'ordre de navigation |
| REC-05 | Gérer une collision d'actions | Conflit clairement signalé ou règle déterministe explicite |
| REC-06 | Expliquer un mécanisme | Zoom ciblé, flèche animée, annotations puis retour à la vue globale |
| REC-07 | Présenter un nombre | Compteur interpolé avec unités et décimales correctes |
| REC-08 | Construire un personnage | Pivot et parentage corrects lors d'une animation du bras puis du corps |
| REC-09 | Réutiliser un preset | Nouveau texte animé sans modification de l'original |
| REC-10 | Reprendre un projet | État, ressources et paramètres restaurés |
| REC-11 | Annuler/rétablir | Retour à l'état exact des données après une manipulation |
| REC-12 | Exporter vers Kdenlive | Encodage opaque et format transparent validé, bonnes dimensions, FPS, durée |
| REC-13 | Annuler un export | Processus arrêté, aucune sortie partielle signalée comme réussite |
| REC-14 | Ressource indisponible | Erreur explicite et possibilité de remplacement |
| REC-15 | Utiliser l'application hors ligne | Création, modification, sauvegarde et export sans connexion |

### Stratégie de test

- **Unitaires** : calculs temporels, interpolations, composition, périodes, hiérarchie, validations, historique et migrations.
- **Intégration** : projet chargé → état évalué → rendu, sauvegarde et relecture, IPC et export.
- **Visuels** : images de référence à des instants connus, tolérance documentée lorsque les résultats GPU varient, bords semi-transparents, absence des éléments d'édition.
- **Ergonomiques** : cas réels effectués par le porteur sans instructions intermédiaires ; noter les étapes inutiles et les fonctions difficiles à trouver.
- **Compatibilité** : ouverture des exports dans Kdenlive sur Linux, test de superposition réelle.
- **Régression** : tout comportement corrigé et important reçoit un test ciblé lorsque techniquement possible.

---

## 19. Méthode de développement avec Codex

Le porteur du projet souhaite progresser par étapes courtes et vérifiables, en évitant les dépenses inutiles de tokens, les refactorings spéculatifs et les échanges redondants.

### 19.1 Règles proposées pour les agents

1. Recevoir une demande dont le périmètre, les résultats attendus et les critères de validation sont explicites.
2. Lire le présent document et les sections pertinentes du code ; ne pas analyser inutilement le dépôt entier à chaque tâche.
3. Respecter les décisions validées et les exclusions. Ne pas transformer une suggestion de ce document en fonctionnalité obligatoire sans demande.
4. Ne pas ajouter de nouvelles dépendances, fonctionnalités, réorganisations majeures ou changements de format non utiles à la tâche. Signaler un besoin de changement structurant avant de l'entreprendre.
5. Implémenter l'incrément demandé, avec des tests ciblés et les vérifications strictement nécessaires.
6. Ne pas corriger d'autres problèmes hors périmètre sans le signaler.
7. Produire un compte rendu concis : modifications, résultats des tests, décisions éventuelles, limites restantes.
8. S'arrêter après l'incrément ; ne pas enchaîner les versions de sa propre initiative.

### 19.2 Définition d'une tâche terminée

- Fonctionnalité demandée implémentée et utilisable.
- Critères de recette associés satisfaits ou écarts décrits honnêtement.
- Comportements existants concernés préservés.
- Tests ciblés exécutés et résultat indiqué ; ne pas prétendre avoir testé ce qui ne l'a pas été.
- Documentation des nouvelles conventions nécessaires.
- Aucune fonctionnalité hors périmètre ajoutée.

### 19.3 Exemple de premier ordre de travail

« Implémenter exclusivement le POC A défini au chapitre 16. Proposer une application minimale Angular/TypeScript/PixiJS/Electron, valider le rendu et le chemin d'export FFmpeg. Une image transparente, une animation de translation, une interpolation, une lecture et un export suffisent. Ne pas créer de système complet de projets, de timeline avancée ni de bibliothèque. Fournir les résultats reproductibles des essais, préciser les points restant à valider dans Kdenlive et STOP. »

Cet exemple sera précisé en fonction du dépôt et de l'environnement au moment du lancement.

---

## 20. Décisions restant ouvertes

| Question | Moment de décision |
|---|---|
| Nom du logiciel, identité visuelle | Non bloquant ; avant packaging public |
| Choix définitif de PixiJS et Electron | POC A |
| Format de projet portable et gestion des polices | V0.1 puis POC texte |
| Formats d'export alpha réellement compatibles | POC A, avec Kdenlive |
| Timeline par blocs, organisation des pistes, ergonomie des animations manuelles | POC B |
| Règles fines de départ/fin, composition et conflits entre actions | POC B, avant généralisation |
| Prise en charge détaillée des SVG importés | V0.1/V0.4 |
| Priorités exactes des effets textuels | V0.3, à partir de cas réels |
| Saisie des données pour graphiques animés | Lors du besoin |
| Import vidéo muet éventuel | À la demande, hors V1 initiale |
| Persistance et partage des presets | V0.5 |
| Degré de sophistication du rig Zip et Bonk | POC D |
| Besoins en fenêtres supplémentaires, raccourcis et accessibilité | Essais d'usage |
| Support Windows et distribution à des tiers | Après un socle Linux stable |
| Modèle de diffusion ou de commercialisation | Après validation de l'usage personnel |

---

## 21. Invariants du projet

Le présent cahier des charges évoluera avec les retours du porteur. Les orientations suivantes ne doivent pas être perdues au cours du développement :

- Ce logiciel complète Kdenlive, il ne le remplace pas.
- L'audio et le montage sont hors périmètre.
- Créer une petite animation doit être simple, sans connaissance préalable des keyframes.
- La prévisualisation et le résultat final doivent être cohérents.
- L'animation reste éditable et non destructive.
- Le logiciel reste utilisable localement et sans dépendance à un service distant.
- Les fonctionnalités sont ajoutées en réponse à un besoin réel, pas pour reproduire une liste de capacités d'un autre logiciel.

**Prochaine étape recommandée :** POC A, pour lever les risques de rendu et d'export, puis validation du flux de création par actions. Ne pas démarrer le développement complet sans retour sur ces expérimentations.
