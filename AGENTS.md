# AGENTS.md — Light After Effect

## Mission et périmètre

Light After Effect est un logiciel desktop d’animation 2D et de motion design, simple à utiliser, destiné aux illustrations techniques et aux animations de personnages. Kdenlive reste responsable du montage et de l’audio. Linux Mint est la cible prioritaire. L’application fonctionne localement, sans service distant obligatoire.

Stack de référence : Angular, TypeScript, PixiJS, Electron, Node.js, FFmpeg et JSON. Respecter les versions et conventions déjà présentes dans le dépôt. Toute modification structurante de cette stack doit être justifiée et validée par l’utilisateur.

## Règles impératives

- Une fonctionnalité qui fonctionne mais dont le code est mal organisé, fragile ou difficile à maintenir n’est pas terminée.
- Examiner le dépôt, ses conventions, son état Git et la documentation pertinente avant toute modification.
- Réaliser le périmètre demandé de bout en bout, sans demander de validation pour chaque décision technique mineure. Ne pas poursuivre au-delà de ce périmètre.
- Privilégier la simplicité, la lisibilité et la robustesse. Éviter les abstractions spéculatives, les refactorings hors sujet et les dépendances superflues.
- Ne pas sacrifier la qualité sous prétexte qu’il s’agit d’un prototype : ce code a vocation à évoluer vers le produit définitif.
- Ne jamais masquer un défaut, simuler une fonctionnalité manquante ou prétendre qu’un test a été réalisé lorsqu’il ne l’a pas été.

## Organisation physique du dépôt

Ne pas accumuler les fichiers à la racine. Elle doit contenir uniquement les points d’entrée et configurations requis par les outils, les métadonnées du dépôt, AGENTS.md, README.md et les répertoires principaux. Conserver les fichiers de configuration aux emplacements exigés par leurs outils.

Organisation cible indicative, à adapter à l’existant sans créer de dossiers vides :

```text
src/
  app/
    core/
      models/
      state/
      services/
    engine/
      animation/
      rendering/
    features/
      editor/
      scene/
      layers/
      inspector/
      timeline/
      export/
    shared/
  styles/
electron/
  main/
  preload/
  services/
public/
  assets/
docs/
  ARCHITECTURE.md
scripts/
tests/
examples/
```

- Organiser Angular principalement par fonctionnalité ; conserver ensemble les composants, services et tests spécifiques à une fonctionnalité.
- Placer les scripts utilitaires dans `scripts/`, les documents techniques dans `docs/`, les démonstrations dans `examples/` ou les ressources applicatives appropriées.
- Les tests unitaires peuvent être colocalisés avec le code ; les tests d’intégration et de bout en bout vont dans `tests/` ou le dossier conventionnel existant.
- Ne pas créer de fichiers fourre-tout (`utils`, `helpers`, `common`) sans responsabilité précise.
- Les fichiers temporaires, captures, journaux de diagnostic et exports de test ne doivent jamais encombrer le dépôt. Utiliser un dossier temporaire approprié et nettoyer les fichiers créés par la tâche.
- Maintenir un `.gitignore` adapté : dépendances, builds, caches, couverture, exports, fichiers temporaires et secrets. Conserver les lockfiles nécessaires à la reproductibilité.

## Architecture et qualité du code

- Séparer le modèle métier, l’état applicatif, le moteur d’animation, le rendu PixiJS, l’interface Angular, la persistance et les services Electron.
- Le modèle métier et le moteur d’évaluation ne doivent dépendre ni d’Angular, ni de PixiJS, ni d’Electron. PixiJS représente l’état calculé ; il n’est pas la source de vérité.
- Maintenir une source de vérité explicite pour les données du projet ; éviter les états dupliqués et les synchronisations implicites.
- Respecter la responsabilité unique. Ne pas concentrer la logique dans AppComponent, le processus Electron principal ou un service monolithique.
- Découper les fichiers et fonctions lorsque leurs responsabilités deviennent distinctes ; ne pas imposer de limite arbitraire de lignes ni multiplier les microfichiers sans bénéfice.
- TypeScript strict ; éviter `any`, les assertions non justifiées, les suppressions d’erreurs de typage et les désactivations globales de lint.
- Utiliser des noms explicites en anglais dans le code ; interface utilisateur en français, sauf décision contraire.
- Séparer TypeScript, HTML et SCSS des composants Angular. Respecter les conventions Angular existantes et nettoyer abonnements, listeners et ressources lors de la destruction.
- Éviter les duplications significatives, les dépendances circulaires, les valeurs magiques et les effets de bord cachés.
- Commenter les décisions non évidentes et les algorithmes complexes, pas les instructions triviales.
- Supprimer le code mort, les imports inutilisés et les traces de débogage ajoutées pendant la tâche.
- Respecter ESLint et Prettier lorsqu’ils sont configurés ; pour un nouveau projet, mettre en place une configuration simple et cohérente. Ne pas reformater massivement les fichiers sans rapport avec la tâche.
- Toute nouvelle fonctionnalité métier de LAE doit prendre en compte son exposition via MCP, ainsi que les tests et la documentation associés.

## Contraintes métier essentielles

- Priorité à l’ergonomie : manipulation directe, prévisualisation immédiate, actions compréhensibles, paramètres avancés non imposés.
- La timeline repose sur des blocs d’animation paramétrables plutôt que sur l’obligation de manipuler des keyframes.
- Le moteur d’animation doit être déterministe : calculer la scène à un instant donné sans dépendre des images précédentes ni du temps réel.
- Lecture, scrubbing et export utilisent le même moteur d’évaluation. La lecture ne modifie jamais les propriétés de base des objets.
- Définir et documenter des règles stables pour la succession et la combinaison des animations, notamment en cas de conflit sur une même propriété.
- Distinguer coordonnées de composition, transformations des objets et zoom/déplacement de la vue de travail.
- Préserver la transparence ; ne jamais exporter damier, poignées, cadres de sélection ou autres éléments d’édition.
- Exporter image par image aux instants exacts correspondant aux FPS choisis, sans enregistrer la prévisualisation à l’écran.
- Persistance JSON versionnée, ressources associées au projet et chemins relatifs lorsque possible. Valider les données chargées et signaler les ressources manquantes.
- Une manipulation continue doit constituer une seule opération d’annulation lorsque l’historique est concerné.
- Ne pas ajouter de montage vidéo, d’audio, de 3D, d’IA, de comptes utilisateurs ou de fonctionnalités avancées non demandées.

## Electron, fichiers et sécurité

- Conserver `contextIsolation` activé et `nodeIntegration` désactivé dans le renderer ; utiliser un preload et une API IPC minimale et typée. Ne pas exposer directement les API Node ou IPC génériques au renderer.
- Valider les données IPC et les chemins de fichiers dans le processus privilégié. Ne pas exécuter de commandes shell construites par concaténation de données utilisateur ; passer les arguments FFmpeg séparément.
- Vérifier les dépendances système et les encodeurs nécessaires ; signaler clairement les erreurs et limitations.
- Nettoyer les ressources PixiJS, processus enfants et fichiers temporaires ; gérer correctement l’annulation des exports.
- Ne pas utiliser sudo, modifier la configuration globale, installer des paquets système ou accéder à des services externes sans autorisation explicite. L’installation de dépendances locales nécessaires au projet est autorisée dans le cadre de la tâche.
- Ne jamais inscrire de secrets dans le code, les logs ou les fichiers versionnés.

## Méthode de travail et consommation de quota

- Lire uniquement les fichiers pertinents et réutiliser les informations déjà acquises. Éviter les explorations répétitives et les comptes rendus intermédiaires verbeux.
- Pour une tâche importante, établir un plan de travail court puis implémenter sans micro-validations inutiles.
- Choisir une solution raisonnable et poursuivre en cas de difficulté mineure ; demander une décision seulement en cas de blocage réel, de changement de périmètre, de décision structurante ou de risque significatif.
- Ne pas multiplier les tentatives identiques en cas d’échec : examiner la cause et adapter l’approche.
- Ne pas modifier des fichiers sans rapport avec la tâche. Préserver les modifications utilisateur et les travaux en cours.
- Ne pas effectuer de commit, push, reset destructif, nettoyage Git destructif ou changement de branche sans autorisation. Ne jamais écraser des modifications existantes pour simplifier le travail.

## Tests et définition de terminé

Effectuer les vérifications proportionnées à la tâche. Pour une livraison importante, vérifier au minimum :

- Compilation, typage strict et lint selon les commandes du projet.
- Tests ciblés sur les comportements modifiés et les régressions pertinentes.
- Pour le moteur : déterminisme, limites temporelles, interpolations, combinaison des animations et absence de mutation de l’état de base.
- Pour la persistance : sauvegarde, réouverture et conservation des ressources.
- Pour l’export : résolution, FPS, nombre d’images, transparence, erreurs et nettoyage, selon les formats concernés.
- Pour l’interface : tester les interactions concernées lorsque l’environnement le permet. Ne pas déclarer une validation graphique ou Kdenlive sans test réel.
- Relire le diff et l’arborescence : responsabilités distinctes, aucun fichier parasite, aucune modification hors périmètre, aucune régression évidente.

Ne pas créer une infrastructure de tests disproportionnée. Ne pas affaiblir un test ou une règle de qualité simplement pour obtenir un résultat vert. Si une vérification ne peut pas être exécutée, expliquer pourquoi.

La commande `npm run test:regression` exécute les tests du moteur puis les scénarios fonctionnels de navigateur. Pour toute modification de la timeline, des animations, de la sélection, de la persistance ou du rendu animé, exécuter cette suite avant de considérer l’incrément terminé. Si Chromium n’est pas disponible, exécuter les tests unitaires et signaler explicitement le blocage de la partie navigateur.

Mettre à jour README.md si les commandes d’installation, de démarrage ou les prérequis changent. Mettre à jour `docs/ARCHITECTURE.md` si une décision architecturale significative change. Éviter la documentation redondante.

## Compte rendu de fin de tâche

Fournir en français un compte rendu concis :

- Fonctionnalités effectivement réalisées et principaux fichiers concernés.
- Décisions techniques importantes prises sans validation explicite.
- Commandes utiles pour lancer ou vérifier le résultat, si nécessaire.
- Tests réellement exécutés et résultats.
- Limitations, défauts connus, blocages et validations manuelles restantes.

Ne pas poursuivre automatiquement sur une autre fonctionnalité après la livraison.

## Internationalisation (i18n)

- Light After Effect supports French, English, and Spanish. English is the reference language and the global fallback.
- Translate every new user-facing string in Angular, Electron, dialogs, tooltips, and accessibility text. Do not hard-code new user-facing text in components, services, or templates.
- Keep the same stable, explicit technical keys in `src/assets/i18n/en.json`, `fr.json`, and `es.json`. Use English as the reference and run `npm run test:translations` after changing any locale file.
- Use interpolation parameters for dynamic messages; provide grammatically correct singular and plural variants.
- Never use translated labels as functional identifiers. Never automatically translate user-entered content, existing names, filenames, font names, project JSON keys, enum values, or technical identifiers.
- Translation resources must be local and work offline. Keep the automatic system-language preference distinct from the resolved display language.
- Check new and changed UI in all three languages. Longer French and Spanish labels must not introduce clipping, overlap, inaccessible controls, or unnecessary horizontal scrolling.
- A language change must not mutate project data or reset editing, playback, navigation, or history state.

## Showcase and tutorial maintenance

- When changing an editor feature, check whether a tutorial chapter, demonstration target, or guided action uses it.
- Evaluate important new features for inclusion in the tutorial without expanding chapters for minor implementation details.
- Keep tutorial copy in all three locale files and preserve stable tutorial step IDs and `data-tutorial-target` identifiers.
- Do not change the localized showcase geometry or animation data without checking all language variants and rendering representative times.
- Guided steps must validate the completed editor operation, not merely a click. Tutorial overlays must remain UI-only and never enter project exports.
