# extention-transparency-browser

Affiche l'image, le GIF ou la vidéo de ton choix, flouté, derrière les sites web dans Safari. Gratuit, sans compte développeur Apple et sans toucher à SIP.

![Exemple](apercu/exemple.png)

C'est un faux effet : le fond est dessiné dans la page, il ne montre pas ce qui est derrière Safari. Choisis un fond proche de celui de ton bureau pour donner l'illusion. La barre d'outils de Safari ne change pas.

## Installation (macOS 12 ou plus)

1. Installe [Userscripts](https://apps.apple.com/app/userscripts/id1463298887) (gratuit) et ouvre l'app une fois.
2. Dans Safari > Réglages > Extensions, coche **Userscripts** et autorise-la sur tous les sites web.
3. Clique sur l'icône Userscripts dans Safari, ouvre la page de l'extension, puis **+** > **New JS**.
4. Remplace le contenu par celui de [`safari-translucide.user.js`](safari-translucide.user.js) et enregistre avec Cmd + S.
5. Recharge un site, puis clique sur le bouton rond **◐** en bas à gauche pour choisir ton fond.

## Réglages

Va avec la souris en bas à gauche de la page : le bouton **◐** apparaît. Il reste visible tant qu'aucun fond n'est choisi.

- **Fond** : une image, un GIF ou une vidéo, enregistré pour tous les sites. Il reste sur ton Mac. Seules les 30 premières secondes d'une vidéo sont gardées.
- **Animer le fond** : à décocher pour garder une image fixe.
- **Opacité** : 0 % pour voir le plus possible le fond, 100 % pour une page normale.
- **Flou** : 0 % pour un fond net. Un fond animé reste toujours un peu doux, pour que les pages restent légères.
- **Activer sur ce site** : à décocher si un site s'affiche mal.

## Page d'accueil

La page de démarrage de Safari ne peut pas être modifiée. Pour avoir l'effet dans les nouveaux onglets, utilise [cette page d'accueil](https://yloan.github.io/extention-transparency-browser/) (branche `gh-pages`) : Safari > Settings > General, mets son adresse dans **Homepage**, puis choisis **Homepage** pour les nouvelles fenêtres et les nouveaux onglets.

## Limites

- Ne marche pas sur la page de démarrage de Safari, les PDF et les pages internes.
- Les images et les dégradés des sites restent opaques.
- Certains sites refusent les vidéos : choisis la tienne depuis la page d'accueil, elle servira ensuite partout.
