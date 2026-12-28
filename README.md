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

Pour lancer l’application Angular : `npm start`, puis ouvrir l’adresse locale affichée. Cette commande démarre l’interface Angular et le service FFmpeg local requis pour l’export vidéo. MOV conserve l’alpha de la composition ; MP4 applique le fond sélectionné.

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
- Création de projets vierges et dessin par clics de rectangles, ellipses, triangles, polylignes, lignes horizontales/verticales/libres et flèches ; remplissages et contours continus, en tirets ou pointillés. Les sommets de lignes, flèches et polylignes s’éditent et s’animent indépendamment. Textes et images PNG/JPEG/SVG ; images intégrées au JSON.
- Calques avec sélection synchronisée, visibilité, verrouillage, ordre, duplication, suppression et historique annuler/rétablir.
- Sélection directe sur la scène, déplacement, redimensionnement par poignées, rotation à la souris et conservation des proportions avec Maj.
- Modification des propriétés dans l’inspecteur, y compris contenu, police, couleur, position, dimensions, échelle, rotation et opacité.
- Point de pivot personnalisé en pourcentage, manipulable à la souris ou depuis l’inspecteur, avec compensation visuelle et historique annuler/rétablir.
- Actions déplacement, rotation, échelle, opacité, rebond, pulsation, tremblement et machine à écrire ; interpolations linéaire et easing.
- Blocs d’animation déplaçables et redimensionnables dans la timeline.
- Démonstration prête à lire, ouverture et enregistrement de projets JSON avec validation des données.
- Export de séquence PNG avec transparence à la résolution de composition en mode desktop.
- Export vidéo depuis Angular via FFmpeg local : MOV/QTRLE avec canal alpha et MP4/H.264, avec progression, annulation et téléchargement.
- Fond de composition transparent ou coloré, distinct du damier d’édition.

## Limites connues

- En mode navigateur, l’export de séquence PNG ne télécharge que la première image.
- L’export vidéo Angular nécessite FFmpeg avec les encodeurs QTRLE pour MOV et libx264 pour MP4.
- L’export n’a pas encore été vérifié manuellement dans Kdenlive 23.08.5 ni dans une session Electron Linux réelle.
- L’export produit une image finale partielle lorsque la durée n’est pas un multiple exact de l’intervalle d’image : le nombre d’images est `ceil(durée × FPS)` et les instants rendus restent strictement inférieurs à la durée.
