# extention-transparency-browser

Affiche ton fond d'écran flouté derrière les sites web dans Safari. Gratuit, sans compte développeur Apple et sans toucher à SIP.

![Exemple](apercu/exemple.png)

C'est un faux effet : on voit la partie du fond d'écran cachée par la fenêtre, comme si Safari était transparent, pas les fenêtres qui sont derrière Safari. La barre d'outils de Safari ne change pas.

## Installation (macOS 12 ou plus)

1. Installe [Userscripts](https://apps.apple.com/app/userscripts/id1463298887) (gratuit) et ouvre l'app une fois.
2. Dans Safari > Réglages > Extensions, coche **Userscripts** et autorise-la sur tous les sites web.
3. Clique sur l'icône Userscripts dans Safari, ouvre la page de l'extension, puis **+** > **New JS**.
4. Remplace le contenu par celui de [`safari-translucide.user.js`](safari-translucide.user.js) et enregistre avec Cmd + S.
5. Recharge un site, puis clique sur le bouton rond **◐** en bas à gauche pour choisir ton fond d'écran.

## Réglages

Va avec la souris en bas à gauche de la page : le bouton **◐** apparaît. Il reste visible tant qu'aucun fond n'est choisi.

- **Fond d'écran** : une image, enregistrée pour tous les sites. Elle reste sur ton Mac.
- **Opacité** : 0 % pour voir le plus possible le fond, 100 % pour une page normale.
- **Flou** : 0 % pour un fond net.
- **Activer sur ce site** : à décocher si un site s'affiche mal.

## Synchroniser avec AnimatedBG

[AnimatedBG](https://github.com/Yloan/AnimatedBG-macOS) enregistre son fond actuel dans `~/Documents/backgrounds`. Pour que Safari le suive :

1. Ouvre l'app **Userscripts** et change son dossier pour `Documents/backgrounds`.
2. Mets aussi `safari-translucide.user.js` dans ce dossier.
3. Clique une fois sur l'icône Userscripts dans Safari, pour qu'elle trouve les deux scripts.

Ensuite, chaque page chargée prend le fond du moment et l'anime. La case **Animer le fond** du panneau permet de garder une image fixe.

## Page d'accueil

La page de démarrage de Safari ne peut pas être modifiée. Pour avoir l'effet dans les nouveaux onglets, utilise [cette page d'accueil](https://yloan.github.io/extention-transparency-browser/) (branche `gh-pages`) : Safari > Settings > General, mets son adresse dans **Homepage**, puis choisis **Homepage** pour les nouvelles fenêtres et les nouveaux onglets.

## Limites

- Ne marche pas sur la page de démarrage de Safari, les PDF et les pages internes.
- Les images et les dégradés des sites restent opaques.
- Pendant que tu déplaces la fenêtre, macOS ne donne sa position à la page qu'environ 10 fois par seconde. Le script devine le mouvement entre deux positions : le fond glisse, mais peut flotter un peu avant de se recaler.
- Si tu changes le fond d'écran du Mac, il faut le choisir à nouveau dans le panneau (sauf avec AnimatedBG).
