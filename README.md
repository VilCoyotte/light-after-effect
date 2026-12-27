# Light After Effect

Prototype local d’animation 2D pour Linux. Le modèle métier est stocké en JSON versionné ; PixiJS affiche la scène et Electron fournit les dialogues de fichiers. Le cahier des charges original reste à la racine du projet.

## Prérequis

- Node.js 20.19+ et npm
- FFmpeg et FFprobe avec les encodeurs QTRLE et libx264 (`sudo apt install ffmpeg` sous Linux Mint)
- Environnement graphique compatible avec Electron

## Installation et démarrage

```bash
npm install
npm run electron
```

Pour le développement de l’interface : `npm start`, puis ouvrir l’adresse locale affichée. Les dialogues natifs et l’export de séquence sont disponibles en mode desktop.

## Vérification et qualité

```bash
npm test
npm run test:regression
npm run lint
npm run format:check
npm run build
```

Les tests du moteur sont compilés dans le répertoire temporaire du système puis exécutés avec `node --test`. `npm run test:regression` lance aussi les interactions de bout en bout dans Chromium ; définir `CHROMIUM_PATH` si le navigateur n’est pas installé à `/usr/bin/chromium`.

## Fonctions actuellement disponibles

- Composition configurable (dimensions, cadence, durée) et damier de transparence.
- Création de projets vierges et dessin par clics de rectangles, ellipses, triangles, lignes horizontales/verticales/libres et flèches ; remplissages et contours continus, en tirets ou pointillés. Textes et images PNG/JPEG/SVG ; images intégrées au JSON.
- Calques avec sélection synchronisée, visibilité, verrouillage, ordre, duplication, suppression et historique annuler/rétablir.
- Sélection directe sur la scène, déplacement, redimensionnement par poignées, rotation à la souris et conservation des proportions avec Maj.
- Modification des propriétés dans l’inspecteur, y compris contenu, police, couleur, position, dimensions, échelle, rotation et opacité.
- Point de pivot personnalisé en pourcentage, manipulable à la souris ou depuis l’inspecteur, avec compensation visuelle et historique annuler/rétablir.
- Actions déplacement, rotation, échelle, opacité, rebond, pulsation, tremblement et machine à écrire ; interpolations linéaire et easing.
- Blocs d’animation déplaçables et redimensionnables dans la timeline.
- Démonstration prête à lire, ouverture et enregistrement de projets JSON avec validation des données.
- Export de séquence PNG avec transparence à la résolution de composition en mode desktop.
- Export vidéo MOV/QTRLE avec canal alpha et MP4/H.264 sans audio, avec progression, annulation et contrôle FFprobe en mode desktop.
- Fond de composition transparent ou coloré, distinct du damier d’édition.

## Limites connues

- En mode navigateur, l’export ne télécharge que la première image de la séquence. L’export complet est disponible dans Electron.
- L’export vidéo est disponible en mode desktop; le mode navigateur ne peut pas lancer FFmpeg local.
- L’export n’a pas encore été vérifié manuellement dans Kdenlive 23.08.5 ni dans une session Electron Linux réelle.
- L’export produit une image finale partielle lorsque la durée n’est pas un multiple exact de l’intervalle d’image : le nombre d’images est `ceil(durée × FPS)` et les instants rendus restent strictement inférieurs à la durée.
