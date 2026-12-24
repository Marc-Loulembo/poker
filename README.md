# Poker de famille — Texas Hold’em

Application web multijoueur pour des parties privées à jetons fictifs. Le serveur valide les actions, distribue le paquet et calcule les pots ; les cartes privées sont envoyées uniquement au joueur concerné.

L’hôte peut ajouter ou retirer des bots dans la salle d’attente. Une seule personne suffit pour lancer une partie contre un bot. Les bots estiment leur équité par simulation et tiennent compte du prix du pot pour choisir entre passer, suivre, miser ou se coucher.

## Installation et lancement

Prérequis : Node.js 20.12 ou plus récent.

```powershell
npm.cmd install
Copy-Item .env.example .env
npm.cmd run dev
```

Ouvrez ensuite `http://localhost:3000`. Pour jouer sur un réseau local, ouvrez cette adresse depuis les autres appareils en remplaçant `localhost` par l’adresse IP locale de l’ordinateur qui exécute le serveur. Le pare-feu doit autoriser le port choisi.

Le fichier `.env` accepte `HOST` et `PORT`. `npm start` lance le serveur sans rechargement automatique.

## Tests

```powershell
npm.cmd test
npm.cmd run test:coverage
```

Les tests couvrent les combinaisons et les kickers, les blinds et tours, les tapis, les relances incomplètes, les pots secondaires, les jetons impairs, l’accès aux salons, la confidentialité des cartes et la reconnexion d’un joueur.

## Organisation

- `server.js` : serveur HTTP Express et événements Socket.IO.
- `src/rooms.js` : salons, sessions, permissions, délais d’action et états publics par joueur.
- `src/engine.js` : distribution, tours de mise, tapis, relances et règlement des pots.
- `shared/evaluate.js` : évaluation des meilleures mains de cinq cartes parmi sept.
- `public/` : interface responsive et assistant privé exécuté dans le navigateur.
- `tests/` : tests unitaires du moteur et test Socket.IO de plusieurs clients.

Les cartes sont mélangées avec le générateur cryptographique de Node.js. Le serveur ne transmet jamais les cartes privées d’un autre joueur. Les conseils de l’assistant et les simulations d’équité sont calculés dans le navigateur du joueur, sans envoyer ces cartes à un autre client.

## Limites de cette version

Les salons, sessions et historiques sont conservés en mémoire par un seul processus. Ils disparaissent quand le serveur redémarre ; cette version ne dispose ni de comptes, ni de base PostgreSQL, ni de reprise après redémarrage. Elle est utilisable pour le développement et les parties hébergées pendant que le serveur reste actif, mais elle n’est pas prête pour une exploitation de production durable ou plusieurs instances.

Pour une mise en ligne durable, il reste à ajouter un stockage PostgreSQL des salons, sièges, mains et actions, puis un adaptateur Socket.IO partagé entre instances. Déployez le serveur derrière HTTPS sur un hébergeur Node.js qui autorise WebSocket, configurez le port fourni par l’hébergeur et vérifiez les limites de connexion et de débit dans cet environnement.

L’estimation de l’assistant est une simulation indicative, pas une garantie de résultat. Aucun argent réel n’est utilisé.
