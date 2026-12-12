# Centre de communication

Trois écrans d'administration pour parler aux utilisateurs :

| Écran | Adresse | Ce qu'il fait |
| --- | --- | --- |
| Annonce à un groupe | `/fr/admin/annonces` | Notification sur tous les téléphones abonnés, ou ceux d'un segment |
| Message à une personne | `/fr/admin/message` | Bandeau sur le site à sa prochaine visite, plus notification, email ou SMS ; relance automatique |
| Assistance | `/fr/admin/support` | Questions posées depuis la bulle du site, réponses de l'équipe |

Le schéma est dans `supabase/migrations/20261211100000_centre_communication.sql`,
les tests de base dans `supabase/tests/`, le parcours de bout en bout dans
`e2e/communication.spec.ts`.

## Mise en service

1. Appliquer la migration : `supabase db push`.
2. Générer une paire de clés VAPID, une fois pour toutes :
   `npx web-push generate-vapid-keys`.
3. Dans Vercel (Settings → Environment Variables), déclarer :
   - `NEXT_PUBLIC_VAPID_PUBLIC_KEY` — la clé publique ;
   - `VAPID_PRIVATE_KEY` — la clé privée ;
   - `VAPID_SUBJECT` — `mailto:contact@madamedacostaservices.com` ;
   - `CRON_SECRET` — `openssl rand -hex 32`. Vercel l'envoie de lui-même à
     la tâche planifiée de relance.
4. Redéployer : la clé publique est figée à la construction.

Sans les clés VAPID, tout fonctionne sauf la notification elle-même :
l'annonce est enregistrée (0 appareil joint), le message direct s'affiche en
bandeau et part par email.

## Segments

Les annonces visent « tout le monde », les candidats ou les employeurs. Les
deux segments partitionnent exactement « tout le monde » :

- **employeurs** : rôle `employer` ;
- **candidats** : tout le reste, y compris un compte Google qui n'a pas encore
  choisi son rôle (il voit l'espace candidat) ;
- **hors audience** : l'administration et les comptes supprimés.

## Relance automatique

Chaque matin (08:13 UTC, `vercel.json`), `/api/relances` écrit une fois, et une
seule, aux comptes inscrits depuis 24 heures à 7 jours et restés bloqués :

- rôle jamais choisi → lien vers `/fr/bienvenue` ;
- employeur sans aucune offre → `/fr/offres/creer` ;
- candidat non publié sans pièce d'identité → `/fr/profil`.

L'interrupteur de `/fr/admin/message` coupe la relance immédiatement.

## Application et notifications obligatoires sur téléphone

Tout compte connecté sur un téléphone (Android ou iPhone), ancien comme
nouveau, voit un écran qui recouvre le site tant que deux étapes ne sont pas
cochées (`src/components/shared/ApplicationObligatoire.tsx`) :

1. **Installer l'application sur l'écran d'accueil.** Android/Chrome : bouton
   « Installer l'application » quand Chrome le propose, sinon instructions par
   le menu ⋮. iPhone : instructions Partager › « Sur l'écran d'accueil ».
2. **Activer les notifications.**

Les cases se cochent seules, d'après ce que dit le téléphone ; il n'y a pas de
bouton « c'est fait ». Sur iPhone, Apple n'autorise les notifications que dans
l'application ouverte depuis son icône : l'étape 2 y reste verrouillée tant
qu'on est dans Safari, et l'application installée demande souvent de se
reconnecter (Safari et l'application ne partagent pas la session).

Restent libres : connexion, inscription, vérification du numéro, mot de passe,
conditions, confidentialité, mentions légales. Toujours possibles depuis
l'écran : se déconnecter, et demander de l'aide sur WhatsApp
(`NEXT_PUBLIC_WHATSAPP_NUMBER`).

Une étape que le téléphone ne peut pas faire (vieil iPhone sans
notifications, push non configuré) compte comme faite. Les ordinateurs ne
voient pas cet écran ; la carte « Notifications sur cet appareil » du tableau
de bord y propose les notifications sans les imposer.
