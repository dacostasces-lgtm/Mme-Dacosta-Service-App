-- Annonces : lien interne seulement, une annonce par minute, segments qui
-- partitionnent exactement l'ensemble des appareils, résultat jamais écrasé.
--
-- Chaque test construit son propre monde dans une transaction annulée à la
-- fin : il vide d'abord les tables qu'il compte. Sans cela, un abonnement
-- laissé par un autre fichier ou par la suite e2e fausserait les totaux.

BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;

SELECT plan(30);

DELETE FROM public.push_abonnements;
DELETE FROM public.annonces;
DELETE FROM public.rate_limits;

-- Un compte créé comme le fait Supabase : la ligne dans auth.users déclenche
-- handle_new_user, qui écrit le profil. Rien n'est écrit à la main dans
-- profiles, sauf ce que seule la clé de service peut poser (le rôle admin).
CREATE FUNCTION pg_temp.compte(p_email TEXT, p_meta JSONB) RETURNS UUID
LANGUAGE plpgsql AS $$
DECLARE v_id UUID := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
  VALUES (v_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          p_email, p_meta, NOW(), NOW());
  RETURN v_id;
END $$;

CREATE FUNCTION pg_temp.appareil(p_user UUID, p_nom TEXT) RETURNS VOID
LANGUAGE sql AS $$
  INSERT INTO public.push_abonnements (user_id, endpoint, p256dh, auth)
  VALUES (p_user, 'https://push.example.test/' || p_nom, 'cle', 'secret');
$$;

CREATE TEMP TABLE monde (nom TEXT PRIMARY KEY, user_id UUID);
GRANT SELECT ON monde TO authenticated;

INSERT INTO monde VALUES
  ('admin',      pg_temp.compte('admin@test.local',      '{"role":"candidate","full_name":"Admin"}')),
  ('candidat',   pg_temp.compte('candidat@test.local',   '{"role":"candidate","full_name":"Awa"}')),
  ('employeur',  pg_temp.compte('employeur@test.local',  '{"role":"employer","full_name":"Famille"}')),
  -- Arrivé par Google : aucun rôle transmis, onboarding_completed_at vide.
  ('google',     pg_temp.compte('google@test.local',     '{"name":"Sans Choix"}')),
  ('supprime',   pg_temp.compte('supprime@test.local',   '{"role":"employer","full_name":"Parti"}')),
  ('sansprofil', pg_temp.compte('sansprofil@test.local', '{"role":"employer","full_name":"Orphelin"}'));

UPDATE public.profiles SET role = 'admin'
 WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'admin');
UPDATE public.profiles SET deleted_at = NOW()
 WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'supprime');
DELETE FROM public.profiles
 WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'sansprofil');

-- Le monde est-il bien celui qu'on croit ? Un UPDATE qui ne touche aucune
-- ligne passerait inaperçu et ferait réussir la suite pour de mauvaises raisons.
SELECT is(
  (SELECT role::TEXT FROM public.profiles WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'admin')),
  'admin', 'le profil admin existe et porte le rôle admin');
SELECT is(
  (SELECT onboarding_completed_at IS NULL FROM public.profiles
    WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'google')),
  TRUE, 'le compte Google n''a pas choisi de rôle');
SELECT is(
  (SELECT COUNT(*)::INT FROM public.profiles WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'sansprofil')),
  0, 'le compte sans profil n''a bien aucun profil');

SELECT pg_temp.appareil((SELECT user_id FROM monde WHERE nom = 'admin'),      'admin');
SELECT pg_temp.appareil((SELECT user_id FROM monde WHERE nom = 'candidat'),   'candidat-1');
SELECT pg_temp.appareil((SELECT user_id FROM monde WHERE nom = 'candidat'),   'candidat-2');
SELECT pg_temp.appareil((SELECT user_id FROM monde WHERE nom = 'employeur'),  'employeur');
SELECT pg_temp.appareil((SELECT user_id FROM monde WHERE nom = 'google'),     'google');
SELECT pg_temp.appareil((SELECT user_id FROM monde WHERE nom = 'supprime'),   'supprime');
SELECT pg_temp.appareil((SELECT user_id FROM monde WHERE nom = 'sansprofil'), 'sansprofil');

-- ---------------------------------------------------------------------------
-- Partition des segments
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'admin'), 'role', 'authenticated')::TEXT, TRUE);

SELECT is((SELECT tous FROM public.annonce_audiences()), 5,
  'tout le monde : 7 appareils moins l''admin et le compte supprimé');
SELECT is((SELECT employeurs FROM public.annonce_audiences()), 1,
  'employeurs : le seul employeur actif');
SELECT is((SELECT candidats FROM public.annonce_audiences()), 4,
  'candidats : deux appareils du candidat, le compte Google, le compte sans profil');
SELECT is((SELECT candidats + employeurs FROM public.annonce_audiences()),
          (SELECT tous FROM public.annonce_audiences()),
  'la somme des segments vaut le total');

RESET ROLE;

-- Aucun appareil dans deux segments, aucun appareil de l'audience hors segment.
SELECT is(
  (SELECT COUNT(*)::INT FROM (SELECT id FROM public.push_audience GROUP BY id HAVING COUNT(*) > 1) d),
  0, 'aucun appareil compté deux fois');
SELECT is(
  (SELECT COUNT(*)::INT FROM public.push_audience WHERE segment IS NULL),
  0, 'aucun appareil sans segment');
SELECT bag_eq(
  $$ SELECT endpoint FROM public.push_audience WHERE segment = 'candidats' $$,
  $$ VALUES ('https://push.example.test/candidat-1'), ('https://push.example.test/candidat-2'),
            ('https://push.example.test/google'), ('https://push.example.test/sansprofil') $$,
  'le compte Google et le compte sans profil tombent chez les candidats');

-- ---------------------------------------------------------------------------
-- Lien : interne, ancré des deux côtés
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'admin'), 'role', 'authenticated')::TEXT, TRUE);

SELECT throws_ok($$ SELECT public.creer_annonce('tous', 'Titre', 'Message', '//ailleurs.example') $$,
  '23514', NULL, 'refuse //ailleurs.example');
SELECT throws_ok($$ SELECT public.creer_annonce('tous', 'Titre', 'Message', '/\ailleurs.example') $$,
  '23514', NULL, 'refuse /\ailleurs.example');
SELECT throws_ok($$ SELECT public.creer_annonce('tous', 'Titre', 'Message', 'https://ailleurs.example') $$,
  '23514', NULL, 'refuse une adresse complète');
SELECT throws_ok($$ SELECT public.creer_annonce('tous', 'Titre', 'Message', '/fr/offres https://x') $$,
  '23514', NULL, 'refuse un lien qui contient un espace');
SELECT throws_ok($$ SELECT public.creer_annonce('tous', repeat('a', 61), 'Message', '/') $$,
  '23514', NULL, 'refuse un titre de plus de 60 caractères');
SELECT throws_ok($$ SELECT public.creer_annonce('tous', 'Titre', repeat('a', 161), '/') $$,
  '23514', NULL, 'refuse un message de plus de 160 caractères');

-- Les refus ci-dessus n'ont pas consommé le jeton : la première annonce valide
-- part aussitôt.
SELECT lives_ok($$ SELECT public.creer_annonce('candidats', 'Titre', 'Message', '/fr/offres?x=1') $$,
  'accepte un chemin interne, même juste après des refus');
SELECT is((SELECT lien FROM public.annonces ORDER BY cree_le DESC LIMIT 1), '/fr/offres?x=1',
  'le lien est enregistré tel quel');
SELECT is((SELECT appareils_vises FROM public.annonces ORDER BY cree_le DESC LIMIT 1), 4,
  'les appareils visés sont ceux de la carte au moment de l''envoi');

-- ---------------------------------------------------------------------------
-- Limite de débit
-- ---------------------------------------------------------------------------

SELECT throws_ok($$ SELECT public.creer_annonce('tous', 'Encore', 'Doublon', '/') $$,
  'MD429', NULL, 'une seconde annonce dans la minute est refusée');
SELECT is((SELECT COUNT(*)::INT FROM public.annonces), 1,
  'la soumission refusée ne laisse aucune annonce dans l''historique');

-- Le jeton expiré, l'annonce suivante passe : la limite est une fenêtre, pas
-- un verrou. Lien vide → l'accueil.
RESET ROLE;
UPDATE public.rate_limits SET fenetre_fin = NOW() - INTERVAL '1 second' WHERE cle = 'annonce';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'admin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT lives_ok($$ SELECT public.creer_annonce('tous', 'Après', 'Une minute plus tard', '') $$,
  'une fois la minute passée, une nouvelle annonce part');
SELECT is((SELECT lien FROM public.annonces WHERE titre = 'Après'), '/',
  'sans lien, l''annonce mène à l''accueil');

RESET ROLE;

-- ---------------------------------------------------------------------------
-- Envoi : destinataires et résultat
-- ---------------------------------------------------------------------------

SELECT is(
  (SELECT COUNT(*)::INT FROM public.destinataires_annonce((SELECT id FROM public.annonces WHERE titre = 'Après'))),
  5, 'l''envoi vise exactement les appareils comptés pour « tout le monde »');
SELECT is(
  (SELECT COUNT(*)::INT FROM public.destinataires_annonce((SELECT id FROM public.annonces WHERE titre = 'Titre'))),
  4, 'l''envoi vise exactement les appareils comptés pour les candidats');
-- Par pages : deux pages de 3 et 2 sans recouvrement.
SELECT is(
  (SELECT COUNT(DISTINCT id)::INT FROM (
     SELECT id FROM public.destinataires_annonce((SELECT id FROM public.annonces WHERE titre = 'Après'), NULL, 3)
     UNION ALL
     SELECT id FROM public.destinataires_annonce(
       (SELECT id FROM public.annonces WHERE titre = 'Après'),
       (SELECT id FROM public.destinataires_annonce((SELECT id FROM public.annonces WHERE titre = 'Après'), NULL, 3)
         ORDER BY id DESC LIMIT 1),
       3)
   ) pages),
  5, 'les pages couvrent tous les appareils une seule fois');

SELECT public.enregistrer_envoi_annonce((SELECT id FROM public.annonces WHERE titre = 'Après'), 4);
SELECT public.enregistrer_envoi_annonce((SELECT id FROM public.annonces WHERE titre = 'Après'), 0);
SELECT is((SELECT appareils_joints FROM public.annonces WHERE titre = 'Après'), 4,
  'un second enregistrement n''écrase pas le résultat du premier');

-- ---------------------------------------------------------------------------
-- Droits : seule l'administration crée et lit
-- ---------------------------------------------------------------------------

DELETE FROM public.rate_limits;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);

SELECT throws_ok($$ SELECT public.creer_annonce('tous', 'Pirate', 'Message', '/') $$,
  '42501', NULL, 'un candidat ne crée pas d''annonce');
SELECT throws_ok($$ SELECT * FROM public.annonce_audiences() $$,
  '42501', NULL, 'un candidat ne lit pas les audiences');
SELECT is_empty($$ SELECT * FROM public.annonces $$, 'un candidat ne lit pas l''historique');

SELECT * FROM finish();
ROLLBACK;
