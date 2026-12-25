# MEME SNIPER

Scanner et bot sniper de memecoins Solana, en trois versions :

- **App PC Windows** (`desktop/`) : la web app dans sa propre fenêtre, avec un affichage grand écran. Le bot garde son rythme même fenêtre réduite.
- **Web app pour iPhone** (`web/`) : s'installe depuis Safari sur l'écran d'accueil, sans Mac ni App Store. Elle est publiée automatiquement sur GitHub Pages.
- **App iOS native** (`MemeSniper/`) : SwiftUI, elle doit être compilée avec Xcode.

## App PC (Windows)

**Installer :** téléchargez [`MemeSniper-Setup.exe`](https://github.com/n2k754/MemeSniper/releases/latest/download/MemeSniper-Setup.exe) et ouvrez-le. `MemeSniper-Portable.exe` se lance sans installation. L'app n'est pas signée : Windows affiche « Windows a protégé votre ordinateur », cliquez sur **Informations complémentaires → Exécuter quand même**.

Les données du PC et de l'iPhone sont séparées : réglages, historique et wallet ne se synchronisent pas.

**Développement :** `cd web && npm ci && npm run build`, puis `cd ../desktop && npm ci && npm start`. L'installeur est fabriqué sur Windows par `.github/workflows/desktop.yml`.

## Tableau de bord

L'accueil est un cockpit autour d'une sculpture de particules :

- **Formes :** tore, envol, vague, strates, essaim, galaxie, sphère, hélice, et « Marché », qui dessine la vraie courbe du token en cours.
- **Style :** 6 palettes ou 3 couleurs au choix, ronds, pixels, anneaux ou éclats, nombre, taille, vitesse, agitation, lueur.
- **Souris ou doigt :** tourner, attraper, repousser, attirer, tourbillon, déplacer. La molette ou deux doigts zooment.
- **Résultats :** chaque vente s'affiche en grand, les pertes en rouge. Les chiffres viennent du registre des trades, et le mode PAPER est toujours indiqué.

L'ancien tableau de bord reste disponible dans **Personnaliser → Ancien tableau de bord**.

## Stratégie du bot

- **Vente rapide :** le bot vend tout dès que le bénéfice **net** (frais et slippage déduits) atteint 4 %. Stop loss à 12 %, durée max de 15 min. En réel, la vente ne part que si la quote Jupiter est vraiment bénéficiaire.
- **Gems :** au moment de vendre, un token dont le score atteint 75/100 est gardé (2 au maximum). La mise est récupérée à ×2, puis un stop suiveur de 35 % protège le reste jusqu'à l'objectif ×100. Le score mesure l'activité du moment, il ne prédit rien.
- **Positions manuelles :** elles gardent le take profit et le stop loss classiques.

Tout se règle dans l'onglet SNIPER.

## Détection et sécurité (web app et PC)

Le bot n'achète que si un token passe trois barrières : les filtres de la stratégie, le score de risque, le score d'opportunité.

- **Détection :** lancements lus sur la blockchain par WebSocket (Pump.fun et PumpSwap, RPC privé nécessaire), nouveaux tokens Jupiter toutes les 12 s. Un pool qui vient d'ouvrir est suivi directement par ses échanges, sans attendre que DexScreener le connaisse. Après une coupure, les lancements manqués sont relus. Chaque token vu est gardé avec sa source, son score et la raison de son rejet (600 au maximum).
- **Risque de rug pull, de 0 à 100 :** mint et freeze authority, règles cachées du token, liquidité verrouillée, gros porteurs, développeur, wallets liés, ventes impossibles, retraits de liquidité. Un signe critique rejette toujours le token. Une vérification manquante augmente le score. Un score bas veut dire « peu de signes détectés », jamais « sûr ».
- **Surveillance des positions :** liquidité retirée, développeur qui vend, vente géante, pression vendeuse, volume effondré. Le bot sort alors tout de suite.
- **Prix confirmé :** les sites de marché ont plusieurs secondes de retard. Aucun achat et aucune prise de bénéfice ne se fait sans un prix lu dans le pool ou un devis Jupiter pour le montant exact.
- **Limites obligatoires :** 10 premiers porteurs, plus gros porteur, part du développeur, nombre de tokens déjà créés. Une valeur inconnue ne passe pas.
- **Pause des achats :** marché qui s'effondre, prix figés, 4 pertes de suite, RPC muet, 3 ordres réels échoués. Les ventes continuent.
- **Sorties :** deux paliers de take profit, take profit final, stop loss, stop suiveur, durée max, sortie d'urgence.
- **Ordres réels :** revérification du token sur la blockchain, test de revente, simulation de la transaction, puis envoi. Un ordre est enregistré avant l'envoi et n'est compté qu'une fois confirmé par la blockchain, même si l'app a été fermée entre-temps. Tant qu'il n'y a pas de réponse, rien d'autre ne part sur ce token.
- **Arrêt d'urgence :** bloque tout achat, vend tout si vous le demandez, et reste actif après un redémarrage.

### Moteur d'analyse

- **File de priorité :** chaque token détecté y entre une seule fois. Les plus prometteurs passent d'abord, les plus anciens finissent toujours par passer. Si la file est pleine, les autres attendent à côté et reviennent.
- **Analyses en parallèle :** 12 à la fois par défaut. Un token lent ou en erreur n'en bloque aucun autre, et une panne est réessayée.
- **Positions :** chacune est vérifiée à chaque échange de son pool, indépendamment des autres. En réel, les ventes partent côte à côte et les achats un par un.
- **Réglages :** SNIPER → Moteur d'analyse (analyses en parallèle, taille de la file, délai, essais, requêtes RPC par seconde, ordres en parallèle).
- **Panneau Performance :** en bas du tableau de bord. Un tiret veut dire « pas encore mesuré ».

Mesuré sur un Solana de test qui reproduit les temps de réponse et les limites des vrais services (`web/bench`), version 1.4 puis 1.5 :

| Mesure | 1.4 | 1.5 |
|---|---|---|
| 12 lancements simultanés, analyses terminées | 9 sur 12 en 50 s | 12 sur 12 en 0,33 s |
| 20 positions qui s'effondrent, vendues (simulation) | 0,93 s | 0,06 s |
| 4 ordres réels de vente simultanés, dernier confirmé | 15,4 s | 4,9 s |

Au-delà d'une quinzaine de lancements par minute, c'est la limite de RugCheck qui décide du rythme si le rapport est obligatoire.

### Services utilisés

| Service | Clé | Rôle |
|---|---|---|
| DexScreener | non | prix, volumes, liquidité |
| Jupiter (`lite-api.jup.ag`) | non, facultative | nouveaux tokens, porteurs, swaps |
| RugCheck | non | rapport de sécurité complet (environ 14 par minute) |
| RPC Solana privé | **oui**, gratuite chez Helius | trading réel et détection en direct |

Le RPC public de Solana refuse les requêtes venant d'une app : sans RPC privé, le trading réel ne fonctionne pas. Collez l'adresse dans **SETTINGS → Connexion Solana**, puis touchez **Tester**. Elle reste sur l'appareil et n'apparaît ni dans le journal ni dans l'export.

## Web app (iPhone, sans Mac)

**Installer :** ouvrez l'adresse GitHub Pages du dépôt dans **Safari**, touchez **Partager → Sur l'écran d'accueil**. L'app s'ouvre ensuite en plein écran depuis son icône.

Fonctionnalités : 5 onglets (HOME, SCANNER, SNIPER, POSITIONS, SETTINGS), marché simulé ou données live DexScreener, paper trading complet, bot sniper configurable, et trading réel optionnel via Jupiter.

**Trading réel dans la web app :**
- **Import :** clé base58, `id.json` ou phrase de 12/24 mots (chemin Phantom `m/44'/501'/n'/0'`).
- **Stockage :** la clé est chiffrée sur l'appareil (PBKDF2-SHA256 600 000 tours, puis AES-256-GCM) avec un mot de passe choisi par l'utilisateur. Elle n'est jamais envoyée à un serveur.
- **Déverrouillage :** le mot de passe déverrouille le wallet pour une durée limitée (30 min par défaut).
- **Garde-fous :** les mêmes que l'app iOS. Plafond par trade et plafond journalier, réserve de frais, impact prix maximal, tokens simulés refusés. L'app vérifie aussi que c'est bien votre wallet qui paie la transaction, puis enregistre le trade à partir des soldes mesurés. Le bot n'agit en réel qu'avec une autorisation séparée.
- **Limites par rapport à l'app native :** pas de Face ID ni de Keychain, la sécurité repose sur le mot de passe. Sur iPhone, le bot ne tourne que lorsque l'app est ouverte à l'écran : l'app garde l'écran allumé pendant ce temps, et signale au retour toute pause du bot.

**Développement :**

```bash
cd web
npm install
npm run dev        # serveur local
npm test           # 201 tests (comptabilité, stratégie, risque, détection, charge, pannes, ordres réels, mode simulation, crypto)
npx vitest run --config bench/vitest.config.ts --root . bench/launches   # mesures (aussi : exits, tick, real)
npm run build      # build de production dans web/dist
node e2e/smoke.cjs http://localhost:4173/ screenshots   # parcours complet sur iPhone émulé (après `npx vite preview`)
node e2e/cockpit.cjs http://localhost:4173/ screenshots # tableau de bord à particules, PC et iPhone
node e2e/iphone.cjs http://localhost:4173/ screenshots  # 3 tailles d'iPhone, zoom à deux doigts, écran maintenu allumé
node e2e/live.cjs  http://localhost:4173/ screenshots   # trading réel, sortie et arrêt d'urgence contre Jupiter/RPC simulés
```

---

## App iOS native (Xcode)


Application iOS native (SwiftUI, SwiftData, Swift Charts, async/await) de sniping de memecoins Solana.

- **Mode Paper (par défaut)** : simulateur de trading complet avec solde virtuel, frais, slippage, PNL réalisé et latent, historique, réinitialisation.
- **Mode Live (désactivé par défaut)** : import d'un wallet Solana et exécution d'ordres **avec de l'argent réel** via Jupiter, protégés par Face ID et des plafonds de dépense.

> ⚠️ Le mode Live signe et envoie de vraies transactions sur le mainnet Solana. Les memecoins sont extrêmement risqués (rug pulls, liquidité nulle, honeypots). N'utilisez qu'un wallet dédié contenant un montant que vous acceptez de perdre en totalité. Ce logiciel est fourni sans garantie.

## Ouvrir et compiler

Prérequis : un Mac avec **Xcode 16 ou plus récent**, iOS 17+ (iPhone uniquement).

```bash
open MemeSniper.xcodeproj        # schéma « MemeSniper », puis ⌘R sur un simulateur iPhone
```

Le projet Xcode est généré par `scripts/generate_xcodeproj.py` (Python 3, aucune dépendance). Après avoir ajouté ou supprimé des fichiers Swift :

```bash
python3 scripts/generate_xcodeproj.py
```

Alternative : `xcodegen generate` avec le `project.yml` fourni.

Pour un appareil réel, choisissez votre équipe dans *Signing & Capabilities* (bundle ID : `com.memesniper.app`, à modifier si besoin).

## Tests

- **Dans Xcode** : ⌘U lance `MemeSniperTests` (y compris les tests SwiftData de `PersistenceControllerTests`).
- **En ligne de commande (macOS ou Linux)** : le cœur indépendant de l'UI est aussi un package SwiftPM.

```bash
swift test          # 85 tests : moteur paper, stratégie, métriques, simulateur, DexScreener, crypto wallet, Jupiter/RPC, garde-fous live
```

Les tests crypto utilisent les vecteurs officiels : BIP-39 (TREZOR), SLIP-0010 Ed25519 (vecteur 1), RFC 8032, et le hash SHA-256 de la wordlist BIP-39 anglaise.

## Architecture

```
MemeSniper/
├── App/            MemeSniperApp, AppState (boucle d'1 s, cycle du bot, actions manuelles)
├── Models/         Token, Trade, Position, Portfolio, TradingStrategy, RiskAssessment, AppSettings
├── Services/       PaperTradingEngine, PositionLedger, StrategyEngine, MarketSimulator,
│                   DexScreenerClient, MarketDataService, PortfolioService, SniperBotService,
│                   WalletService, LiveTradingService, NotificationService, SettingsStore
├── Wallet/         Base58, SolanaKeypair, Mnemonic (BIP-39 + SLIP-0010), SolanaTransaction,
│                   SolanaRPCClient, JupiterClient, LiveTradeGuard, KeychainStore
├── Persistence/    PersistenceController (SwiftData : comptes, positions, trades, par mode)
├── Components/     Thème, cartes, graphiques, barre de navigation, contrôles
├── Utilities/      Formatage des nombres, haptique
└── Views/          Dashboard, Scanner, TokenDetail, Sniper, Positions, Settings, Wallet
```

- `StrategyEngine.evaluate(...)` est une fonction pure : elle reçoit les tokens et le registre de positions et renvoie des actions `enter` / `exit`. Le même moteur pilote le mode Paper et le mode Live.
- `PaperTradingEngine` et `PositionLedger` font la comptabilité : achat au prix × (1 + slippage), vente au prix × (1 − slippage), frais fixes en SOL, coût de revient libéré au prorata de la quantité vendue.

### Sources de données

| Source | Contenu | Étiquette dans l'app |
|---|---|---|
| Simulateur (défaut) | Tokens inventés, prix générés par un modèle à régimes (pump, dump, rug pull) | `SIMULATED` |
| DexScreener | Vraies paires Solana (API publique, rafraîchie toutes les 10 s) | `LIVE · DEXSCREENER` |

Les données simulées ne sont jamais présentées comme réelles. Les adresses simulées commencent par `SIM`. Le caractère `I` n'existe pas en base58, donc ces adresses ne peuvent jamais être envoyées à un vrai swap.

## Mode Live : fonctionnement et garde-fous

1. **Import** (onglet SETTINGS → Wallet) : clé privée base58, tableau JSON (format `id.json` de Solana CLI) ou phrase mnémonique de 12 ou 24 mots (chemin `m/44'/501'/n'/0'`, même chemin que Phantom). L'adresse est affichée pour vérification avant l'enregistrement.
2. **Stockage** : la clé est stockée uniquement dans le Keychain (`WhenUnlockedThisDeviceOnly` + `userPresence`). Elle n'est pas synchronisée sur iCloud, ne sort jamais de l'appareil et sa lecture exige Face ID ou le code.
3. **Activation** : le mode Live reste désactivé tant que l'avertissement de risque n'a pas été accepté et que l'interrupteur n'a pas été activé. Les données de marché doivent provenir de DexScreener.
4. **Chaque ordre manuel** affiche une feuille de confirmation avec la quote Jupiter (montant estimé, impact prix, slippage), puis demande Face ID avant de signer.
5. **Bot en Live** : désactivé par défaut (`allowBotLiveTrading`). Une fois autorisé, le démarrage du bot ouvre une session de signature limitée (30 min par défaut) après Face ID. La session est verrouillée dès que l'app passe en arrière-plan. Le bot exécute au plus une action par cycle, avec 5 s minimum entre deux actions.
6. **Vérifications avant chaque signature** (`LiveTradeGuard`) :
   - un plafond par trade (0,1 SOL par défaut) et un plafond journalier (0,5 SOL par défaut) ;
   - une réserve de 0,01 SOL conservée pour les frais ;
   - un impact prix maximal de 5 % et un slippage de 300 bps ;
   - les tokens simulés sont refusés et les adresses de mint invalides sont rejetées ;
   - si la quote a plus de 20 s, elle est redemandée.
7. **Transaction** : la transaction non signée renvoyée par Jupiter est décodée et l'app vérifie que le payeur des frais est bien votre wallet avant de signer. Elle est envoyée via votre RPC (configurable), puis l'app attend la confirmation. Le trade est enregistré à partir des **variations de solde mesurées**, et non de la quote.
8. Le registre Live est séparé du registre Paper. La réinitialisation Paper ne touche jamais au Live.

### Limites connues

- Le RPC public `api.mainnet-beta.solana.com` est fortement limité en débit. Utilisez un RPC privé (Helius, Triton, QuickNode…) dans les réglages.
- Il n'y a pas de protection MEV (Jito) ni de frais de priorité dynamiques au-delà du plafond `maxPriorityFeeLamports`.
- Les tokens Token-2022 avec frais de transfert ou hooks peuvent produire des montants reçus différents de la quote. Le registre utilise les montants réellement mesurés.
- **App Store** : Apple encadre strictement les apps qui manipulent des cryptomonnaies (règle 3.1.5) et le trading à effet de levier ou non régulé. Une distribution publique nécessiterait probablement une entité légale et une revue juridique. En usage personnel (TestFlight ou build Xcode), cette contrainte ne s'applique pas.
