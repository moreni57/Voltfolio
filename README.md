# ⚡ Voltfolio

Application web **100 % hors ligne** pour suivre les sessions de recharge de votre
voiture électrique. Serveur Python local + base **SQLite** : aucune donnée ne quitte
votre ordinateur, aucune connexion Internet requise.

## ✨ Fonctionnalités

- 🔐 **Comptes multiples** : chaque utilisateur a son compte (nom + mot de passe,
  hashés PBKDF2-SHA256) et ses données cloisonnées.
- 📊 **Tableau de bord** : statistiques globales, graphiques mensuels,
  historique des sessions.
- 💶 **Comparatif avec une voiture thermique** : prix des carburants **en temps réel**
  (API officielle `data.economie.gouv.fr`, moyenne nationale + **choix de votre
  département**), mis en cache 6 h — le tout fonctionne même hors connexion
  (derniers prix en cache réutilisés).
- 🧭 **Kilométrage réel au compteur** : saisissez le kilométrage affiché à chaque
  recharge ; l'application calcule la distance **réellement parcourue** entre deux
  recharges et utilise vos données réelles (et non une estimation) pour la dépense,
  le coût/km et le comparatif thermique.
- 💰 **Total des dépenses** : synthèse annuelle des dépenses avec graphiques
  (courbes mensuelles, dépense cumulée, répartition par type, top bornes)
  et filtres par **année** et par **mois**.
- ⬇ **Export CSV** de l'historique complet.

## 🆕 Nouveautés de la version 0.2

- **Compteur de kilométrage réel** : un champ « Kilométrage au compteur » est ajouté
  à chaque session de recharge (➕ nouvelle session / ✏️ modification). Dès qu'au
  moins deux recharges enregistrent un compteur, l'application calcule la distance
  réelle (dernier compteur − premier compteur) et l'utilise dans tous les calculs
  (dépense réelle, coût/km, comparatif thermique). La colonne « Compteur » apparaît
  dans l'historique et la valeur est incluse dans l'export CSV.
- **Comparatif essence/électrique automatique** : la page dédiée récupère toute
  seule les prix moyens nationaux SP95-E10, E10, SP98 et gazole ; vous pouvez
  choisir un autre département (liste complète) via un menu déroulant.
  Rafraîchissement automatique, aucune manipulation requise.

## 📸 Aperçu

> Les captures ci-dessous proviennent du **compte de démonstration `test`** avec des
> données **entièrement fictives** (bornes et villes d'exemple).

### 🔐 Écran de connexion

![Écran de connexion](docs/apercu/01-connexion.jpg)

### 📊 Tableau de bord

![Tableau de bord : statistiques, graphiques et historique](docs/apercu/02-tableau-de-bord.jpg)

### 💶 Comparatif des prix

![Comparatif des prix par borne et par ville](docs/apercu/03-comparatif.jpg)

### 💰 Total des dépenses

![Total des dépenses : synthèse annuelle et graphiques](docs/apercu/04-depenses.jpg)

## 🚀 Lancement (Windows — sans rien installer)

1. Téléchargez la **release** et décompressez-la dans un dossier
   **définitif** (ex. `Documents\Voltfolio`) avec *Extraire tout…*
2. Double-cliquez sur **`Voltfolio.exe`** ⚡
3. C'est tout ! Votre navigateur s'ouvre tout seul sur **http://localhost:8765**.

Deux zip sont publiés avec chaque version :

| Zip | Pour qui | Contenu |
|-----|----------|---------|
| `Voltfolio-v0.2-installation-vierge.zip` | **Première installation** | `Voltfolio.exe` + `recharge.db` vierge (compte de test uniquement) + README |
| `Voltfolio-v0.2-mise-a-jour.zip` | **Mise à jour** d'une installation existante | `Voltfolio.exe` + README **uniquement** — à extraire **par-dessus** votre dossier : votre `recharge.db` est conservée, vos données ne sont jamais touchées |

> ⚠️ **Mise à jour** : fermez d'abord le serveur (fenêtre noire), puis extrayez le
> zip de mise à jour dans le même dossier et remplacez les fichiers.
> Si un `recharge.db` s'y trouvait, il ne devrait pas l'écraser — c'est pour ça
> que le zip de mise à jour n'en contient pas.

> 💡 L'exe embarque Python : **aucune installation** n'est nécessaire.
> À la première fermeture, il vous suffit de **fermer la fenêtre noire** du serveur
> (ou d'appuyer sur `Ctrl+C` dedans).

> ⚠️ **À bien lire — évitez de « perdre » votre compte et vos données :**
> - **Ne lancez jamais l'exe depuis l'aperçu de l'archive** (en double-cliquant
>   dans le `.zip` sans le décompresser) : Windows l'exécute depuis un dossier
>   temporaire qui est **effacé à chaque fermeture** → vos sessions et votre
>   mot de passe seraient remis à zéro à chaque lancement.
> - **Décompressez le zip dans un dossier fixe**, puis lancez toujours
>   `Voltfolio.exe` depuis ce dossier. Au démarrage, la console affiche le chemin
>   exact de la base utilisée (`Base de donnees : …`) : elle doit se trouver à
>   côté de l'exe.
> - **Ne ré-décompressez pas le zip par-dessus un dossier existant** : le
>   `recharge.db` du zip écraserait votre base avec vos données réelles.

> ⚠️ **Avertissement SmartScreen** : Voltfolio n'est pas signé avec un certificat
> d'éditeur payant, donc Windows peut afficher *« Windows a protégé votre PC »* au
> premier lancement. Cliquez sur **« Informations complémentaires » → « Exécuter quand même »**.
> C'est un faux positif classique des exe créés avec PyInstaller : le code source est
> ici même, vérifiable ligne par ligne.

La base `recharge.db` est lue/créée automatiquement **à côté de l'exe** :
copiez-la avec vous pour conserver vos données, ou supprimez-la pour repartir de zéro.

### Lancement manuel (avec Python installé)

Si vous préférez le script (ou si vous êtes sur Linux/Mac) :

```bash
python serveur.py
```

Python 3 seul suffit : aucune dépendance externe, uniquement la bibliothèque standard.

## 🧪 Compte de démonstration

La base `recharge.db` fournie dans ce dépôt **ne contient aucune donnée personnelle** :
elle ne comprend qu'un unique compte de test, prêt à explorer toute l'application
(ajoutez vos propres sessions de recharge pour voir les graphiques se remplir).

| Champ            | Valeur               |
|------------------|----------------------|
| Utilisateur      | `test`               |
| Mot de passe     | `Test-2026-Borne42`  |

> ⚠️ Si vous souhaitez repartir d'une base totalement vide, supprimez simplement
> `recharge.db` puis relancez le serveur : elle sera recréée automatiquement.

## 🔑 Changer le nom d'utilisateur et le mot de passe

Le compte fourni (`test`) est fait pour être testé, puis remplacé par le vôtre :

1. Connectez-vous avec le compte `test` (identifiants ci-dessus).
2. Cliquez sur le **bouton de compte en haut à droite** (affiché `test ▾`).
3. Choisissez **« 👤 Mon profil »** dans le menu déroulant.
4. **Pour changer le nom d'utilisateur** : dans le bloc *« ✏️ Nom d'utilisateur »*,
   saisissez le nouveau nom, confirmez avec le mot de passe actuel du compte
   (`Test-2026-Borne42`), puis validez.
5. **Pour changer le mot de passe** : dans le bloc *« 🔐 Mot de passe »*, saisissez
   le mot de passe actuel, puis le nouveau (deux fois), et validez.
6. Déconnectez-vous puis reconnectez-vous avec vos nouveaux identifiants.

> 💡 Vos sessions de recharge restent rattachées à votre compte : changer le nom
> ou le mot de passe ne supprime aucune donnée.
>
> 🔄 Autre méthode : supprimer `recharge.db` et relancer `serveur.py` crée une base
> entièrement neuve, et le **tout premier compte créé devient votre compte**.

## 🛠 Reconstruire l'exe (facultatif)

```bash
pip install pyinstaller
pyinstaller --onefile --name Voltfolio --icon voltfolio.ico --add-data "public;public" serveur.py
```

L'exe se trouve alors dans `dist/Voltfolio.exe`.

## 🗂 Structure

```
├── serveur.py          # serveur HTTP + API (stdlib uniquement)
├── recharge.db         # base SQLite (compte de test uniquement)
├── docs/
│   └── apercu/         # captures d'écran (données fictives)
└── public/
    ├── index.html      # interface
    ├── app.js          # logique front
    └── style.css       # thème sombre
```

## 📄 Licence

Projet personnel — libre d'utilisation pour un usage privé.
