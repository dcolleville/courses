# Listes partagées

Application web installable (PWA) de listes de courses ou de cadeaux, partagées en temps réel entre plusieurs téléphones (Android et iPhone).

- Plusieurs listes, chacune partagée avec des personnes différentes
- Ajouter, modifier (toucher le texte), supprimer et cocher des articles
- Un article coché est barré et descend en bas de la liste
- Partage par code à 8 caractères, lien ou QR code (sans compte)
- Connexion Google facultative, et invitation par adresse e-mail
- Fonctionne hors ligne : les modifications sont envoyées au retour du réseau

Les données sont stockées dans Firebase (Firestore) et le site est publié sur GitHub Pages.

## Mise en place (une seule fois)

### 1. Créer le projet Firebase

1. Va sur https://console.firebase.google.com et clique sur **Créer un projet** (Google Analytics n'est pas nécessaire)
2. Dans **Créer > Authentication > Commencer**, active deux fournisseurs :
   - **Anonyme**
   - **Google** (choisis une adresse e-mail d'assistance)
3. Dans **Authentication > Paramètres > Domaines autorisés**, ajoute `TON-PSEUDO.github.io`
4. Dans **Créer > Firestore Database > Créer une base de données** :
   - emplacement : `eur3 (europe-west)` ou `europe-west9 (Paris)`
   - démarre en **mode production**
5. Dans **Firestore Database > Règles**, remplace tout par le contenu du fichier `firestore.rules`, puis **Publier**
6. Dans **Paramètres du projet (roue dentée) > Général > Vos applications**, clique sur l'icône **Web `</>`**, donne un nom, ne coche pas Hosting, puis copie l'objet `firebaseConfig` affiché
7. Colle ces valeurs dans `js/firebase-config.js` à la place des `A_REMPLACER`

Ces valeurs ne sont pas secrètes : elles identifient le projet. Ce sont les règles Firestore qui protègent les données.

### 2. Publier sur GitHub Pages

Dans le dépôt GitHub : **Settings > Pages > Build and deployment** :
- Source : **Deploy from a branch**
- Branch : **main**, dossier **/ (root)**

L'appli est en ligne au bout d'une minute à l'adresse `https://TON-PSEUDO.github.io/NOM-DU-DEPOT/`.

## Installer l'appli sur un téléphone

- **Android (Chrome)** : ouvrir l'adresse, puis toucher **Installer** dans le bandeau (ou menu ⋮ > Ajouter à l'écran d'accueil)
- **iPhone (Safari obligatoirement)** : ouvrir l'adresse, bouton **Partager** > **Sur l'écran d'accueil**

Sur iPhone, l'appli installée ne partage pas ses données avec Safari : il faut saisir son prénom et rejoindre les listes depuis l'appli installée.

## Bon à savoir

- Sans connexion Google, le compte est lié au téléphone : effacer les données du navigateur ou changer de téléphone fait perdre l'accès aux listes (il suffit alors de les rejoindre à nouveau avec leur code)
- Toute personne qui a le code d'une liste peut la rejoindre. **Nouveau code** invalide l'ancien, mais les membres actuels gardent leur accès
- Seul le créateur peut supprimer une liste ; les autres membres peuvent la quitter
- L'offre gratuite de Firebase (plan Spark) couvre très largement un usage familial

## Mise à jour de l'appli

Après une modification, incrémenter `VERSION` dans `sw.js` pour que les téléphones récupèrent la nouvelle version.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Structure des écrans |
| `css/style.css` | Apparence (thème clair et sombre automatiques) |
| `js/app.js` | Logique de l'appli et synchronisation Firebase |
| `js/firebase-config.js` | Identifiants du projet Firebase |
| `js/vendor/qrcode.mjs` | Génération de QR code (Kazuhiko Arase, licence MIT) |
| `firestore.rules` | Règles de sécurité à copier dans la console Firebase |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil et fonctionnement hors ligne |
