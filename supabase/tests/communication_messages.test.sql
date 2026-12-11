-- Message à une personne, relance automatique, assistance — et, pour chaque
-- table, l'écriture directe refusée à tout le monde côté API, l'administration
-- comprise : tout passe par les fonctions.

BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;

SELECT plan(40);

-- Le monde de ce fichier, et rien d'autre.
DELETE FROM public.assistance_messages;
DELETE FROM public.assistance_fils;
DELETE FROM public.relances_envoyees;
DELETE FROM public.messages_directs;
DELETE FROM public.rate_limits;
UPDATE public.relances_reglage SET actif = TRUE;
-- Les comptes déjà présents ne doivent pas entrer dans la fenêtre de relance.
UPDATE public.profiles SET created_at = NOW() - INTERVAL '1 year';

CREATE FUNCTION pg_temp.compte(p_email TEXT, p_meta JSONB) RETURNS UUID
LANGUAGE plpgsql AS $$
DECLARE v_id UUID := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
  VALUES (v_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          p_email, p_meta, NOW(), NOW());
  RETURN v_id;
END $$;

CREATE FUNCTION pg_temp.profil(p_user UUID) RETURNS UUID
LANGUAGE sql AS $$ SELECT id FROM public.profiles WHERE user_id = p_user $$;

CREATE TEMP TABLE monde (nom TEXT PRIMARY KEY, user_id UUID);
GRANT SELECT ON monde TO authenticated;

INSERT INTO monde VALUES
  ('admin',       pg_temp.compte('admin2@test.local',      '{"role":"candidate","full_name":"Admin"}')),
  ('candidat',    pg_temp.compte('candidat2@test.local',   '{"role":"candidate","full_name":"Awa"}')),
  ('voisin',      pg_temp.compte('voisin@test.local',      '{"role":"candidate","full_name":"Voisin"}')),
  -- Relance : employeur inscrit il y a 2 jours, aucune offre.
  ('sans_offre',  pg_temp.compte('sansoffre@test.local',   '{"role":"employer","full_name":"Sans Offre"}')),
  -- Pas de relance : employeur qui a publié.
  ('avec_offre',  pg_temp.compte('avecoffre@test.local',   '{"role":"employer","full_name":"Avec Offre"}')),
  -- Relance « inscription » : arrivé par Google, jamais choisi.
  ('google',      pg_temp.compte('google2@test.local',     '{"name":"Sans Choix"}')),
  -- Pas de relance : inscrit il y a une heure seulement.
  ('trop_tot',    pg_temp.compte('tropTot@test.local',     '{"role":"employer","full_name":"Trop Tôt"}')),
  -- Relance « profil » : candidat sans pièce d'identité.
  ('sans_piece',  pg_temp.compte('sanspiece@test.local',   '{"role":"candidate","full_name":"Sans Pièce"}')),
  -- Pas de relance : candidat qui a tout déposé et attend la modération.
  ('en_attente',  pg_temp.compte('enattente@test.local',   '{"role":"candidate","full_name":"En Attente"}'));

UPDATE public.profiles SET role = 'admin' WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'admin');
UPDATE public.profiles SET created_at = NOW() - INTERVAL '2 days'
 WHERE user_id IN (SELECT user_id FROM monde WHERE nom IN ('sans_offre', 'avec_offre', 'google', 'sans_piece', 'en_attente'));
UPDATE public.profiles SET created_at = NOW() - INTERVAL '1 hour'
 WHERE user_id = (SELECT user_id FROM monde WHERE nom = 'trop_tot');
INSERT INTO public.jobs (employer_id, title, description)
VALUES (pg_temp.profil((SELECT user_id FROM monde WHERE nom = 'avec_offre')), 'Nounou', 'Garde d''enfants');
-- Le chemin doit être dans le dossier du titulaire (check_candidate_documents).
INSERT INTO public.candidate_documents (profile_id, identity_type, identity_front)
SELECT pg_temp.profil(user_id), 'cni', user_id || '/recto.jpg' FROM monde WHERE nom = 'en_attente'
ON CONFLICT (profile_id) DO UPDATE SET identity_front = EXCLUDED.identity_front;

SELECT is(
  (SELECT COUNT(*)::INT FROM public.profiles
    WHERE user_id IN (SELECT user_id FROM monde) AND created_at > NOW() - INTERVAL '3 days'),
  9, 'les neuf comptes de test ont bien leur profil, posé par le déclencheur');

-- ---------------------------------------------------------------------------
-- Écriture directe : refusée à tous, administration comprise
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'admin'), 'role', 'authenticated')::TEXT, TRUE);

SELECT throws_ok($$ INSERT INTO public.annonces (cible, titre, message, appareils_vises) VALUES ('tous', 'x', 'y', 0) $$,
  '42501', NULL, 'même un admin n''écrit pas directement une annonce');
SELECT throws_ok($$ INSERT INTO public.push_abonnements (user_id, endpoint, p256dh, auth)
                    VALUES (auth.uid(), 'https://push.example.test/direct', 'k', 'a') $$,
  '42501', NULL, 'pas d''abonnement écrit directement');
SELECT throws_ok($$ INSERT INTO public.messages_directs (profile_id, corps)
                    VALUES (public.current_profile_id(), 'x') $$,
  '42501', NULL, 'pas de message direct écrit directement');
SELECT throws_ok($$ UPDATE public.relances_reglage SET actif = FALSE $$,
  '42501', NULL, 'pas de réglage des relances écrit directement');
SELECT throws_ok($$ INSERT INTO public.assistance_fils (profile_id) VALUES (public.current_profile_id()) $$,
  '42501', NULL, 'pas de fil d''assistance écrit directement');
SELECT throws_ok($$ SELECT * FROM public.preparer_relances() $$,
  '42501', NULL, 'la préparation des relances est réservée au serveur');
SELECT throws_ok($$ SELECT public.enregistrer_envoi_annonce(gen_random_uuid(), 1) $$,
  '42501', NULL, 'le résultat d''un envoi n''est écrit que par le serveur');

RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok($$ SELECT * FROM public.mes_messages_directs() $$,
  '42501', NULL, 'un visiteur anonyme n''appelle aucune fonction du centre');
SELECT throws_ok($$ SELECT public.enregistrer_abonnement_push('https://push.example.test/anon', 'k', 'a') $$,
  '42501', NULL, 'un visiteur anonyme n''abonne pas d''appareil');
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Abonnement d'un appareil
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT lives_ok($$ SELECT public.enregistrer_abonnement_push('https://push.example.test/partage', 'k', 'a') $$,
  'un compte abonne son appareil');
SELECT throws_ok($$ SELECT public.enregistrer_abonnement_push('http://push.example.test/clair', 'k', 'a') $$,
  '23514', NULL, 'une adresse d''envoi non chiffrée est refusée');
SELECT is_empty($$ SELECT * FROM public.push_abonnements $$,
  'un candidat ne lit pas les abonnements, même le sien');

-- Le téléphone passe au voisin : l'appareil change de titulaire.
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'voisin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT public.enregistrer_abonnement_push('https://push.example.test/partage', 'k2', 'a2');
RESET ROLE;
SELECT is(
  (SELECT user_id FROM public.push_abonnements WHERE endpoint = 'https://push.example.test/partage'),
  (SELECT user_id FROM monde WHERE nom = 'voisin'),
  'un téléphone partagé n''a qu''un titulaire : le dernier connecté');

-- Le premier titulaire ne peut plus le désabonner.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT public.retirer_abonnement_push('https://push.example.test/partage');
RESET ROLE;
SELECT is((SELECT COUNT(*)::INT FROM public.push_abonnements WHERE endpoint = 'https://push.example.test/partage'),
  1, 'on ne désabonne pas l''appareil d''un autre');

-- ---------------------------------------------------------------------------
-- Message à une personne
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT throws_ok(
  format($$ SELECT public.envoyer_message_direct(%L, 'Bonjour', NULL) $$,
         pg_temp.profil((SELECT user_id FROM monde WHERE nom = 'voisin'))),
  '42501', NULL, 'un candidat n''écrit pas de message direct');

SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'admin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT lives_ok(
  format($$ SELECT public.envoyer_message_direct(%L, 'Votre dossier est complet.', '/fr/profil') $$,
         pg_temp.profil((SELECT user_id FROM monde WHERE nom = 'candidat'))),
  'l''administration écrit à une personne');
SELECT throws_ok(
  format($$ SELECT public.envoyer_message_direct(%L, 'Encore', NULL) $$,
         pg_temp.profil((SELECT user_id FROM monde WHERE nom = 'candidat'))),
  'MD429', NULL, 'pas deux messages d''affilée à la même personne');
SELECT throws_ok(
  format($$ SELECT public.envoyer_message_direct(%L, 'Voir', '//ailleurs.example') $$,
         pg_temp.profil((SELECT user_id FROM monde WHERE nom = 'voisin'))),
  '23514', NULL, 'un message direct ne mène pas hors du site');
SELECT throws_ok(
  format($$ SELECT public.envoyer_message_direct(%L, 'À soi-même', NULL) $$,
         pg_temp.profil((SELECT user_id FROM monde WHERE nom = 'admin'))),
  'P0002', NULL, 'on n''écrit pas à un compte d''administration');

-- La personne voit son bandeau ; le voisin, rien.
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'voisin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT is_empty($$ SELECT * FROM public.mes_messages_directs() $$, 'le voisin ne voit pas le message d''un autre');

SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT is((SELECT corps FROM public.mes_messages_directs()), 'Votre dossier est complet.',
  'la destinataire voit son message');
RESET ROLE;

-- Le voisin tente de refermer le message de la candidate par son identifiant.
CREATE TEMP TABLE message_candidat AS
  SELECT id FROM public.messages_directs
   WHERE profile_id = pg_temp.profil((SELECT user_id FROM monde WHERE nom = 'candidat'));
GRANT SELECT ON message_candidat TO authenticated;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'voisin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT public.fermer_message_direct((SELECT id FROM message_candidat));
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT isnt_empty($$ SELECT * FROM public.mes_messages_directs() $$,
  'un autre compte ne referme pas le bandeau à la place de sa destinataire');
SELECT public.fermer_message_direct((SELECT id FROM message_candidat));
SELECT is_empty($$ SELECT * FROM public.mes_messages_directs() $$,
  'refermé par sa destinataire, le bandeau ne revient plus');
RESET ROLE;

SELECT public.enregistrer_remise_message((SELECT id FROM message_candidat), 2, TRUE, NULL);
SELECT public.enregistrer_remise_message((SELECT id FROM message_candidat), 0, FALSE, TRUE);
SELECT is(
  (SELECT ROW(push_joints, email_envoye, sms_envoye)::TEXT FROM public.messages_directs WHERE id = (SELECT id FROM message_candidat)),
  '(2,t,t)', 'la remise complète ce qui manque sans écraser ce qui était posé');

-- ---------------------------------------------------------------------------
-- Relance automatique
-- ---------------------------------------------------------------------------

SELECT bag_eq(
  $$ SELECT p.user_id, c.motif FROM public.comptes_a_relancer c JOIN public.profiles p ON p.id = c.profile_id $$,
  $$ SELECT user_id, motif FROM (VALUES ('sans_offre', 'offre'), ('google', 'inscription'), ('sans_piece', 'profil')) v(nom, motif)
       JOIN monde USING (nom) $$,
  'à relancer : l''employeur sans offre, le compte Google, le candidat sans pièce — et eux seuls');

UPDATE public.relances_reglage SET actif = FALSE;
SELECT is_empty($$ SELECT * FROM public.preparer_relances() $$, 'interrupteur coupé : aucune relance');
UPDATE public.relances_reglage SET actif = TRUE;

SELECT is((SELECT COUNT(*)::INT FROM public.preparer_relances()), 3, 'trois relances préparées');
SELECT is_empty($$ SELECT * FROM public.preparer_relances() $$, 'un second passage ne relance personne');
SELECT is(
  (SELECT COUNT(*)::INT FROM public.messages_directs WHERE origine = 'relance'),
  3, 'chaque relance a son message, qui s''affichera en bandeau');
SELECT is(
  (SELECT COUNT(*)::INT FROM public.relances_envoyees WHERE message_id IS NULL),
  0, 'la trace de chaque relance pointe vers son message');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'admin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT lives_ok($$ SELECT public.regler_relances(FALSE) $$, 'l''administration coupe les relances');
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT throws_ok($$ SELECT public.regler_relances(TRUE) $$, '42501', NULL, 'un candidat ne les rallume pas');
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Assistance
-- ---------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT public.assistance_ecrire('Bonjour, je n''arrive pas à déposer ma pièce.');

SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'voisin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT is_empty($$ SELECT * FROM public.assistance_ma_conversation() $$,
  'une personne ne lit pas la conversation d''une autre');
SELECT throws_ok($$ SELECT public.assistance_admin_non_lus() $$, '42501', NULL,
  'la pastille de l''équipe est réservée à l''équipe');

SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'admin'), 'role', 'authenticated')::TEXT, TRUE);
SELECT is(public.assistance_admin_non_lus(), 1, 'l''équipe voit une question non lue');
SELECT is(
  public.assistance_repondre((SELECT id FROM public.assistance_fils), 'Envoyez-la en photo, nous la déposons pour vous.'),
  (SELECT user_id FROM monde WHERE nom = 'candidat'),
  'répondre renvoie le compte à notifier');
SELECT is(public.assistance_admin_non_lus(), 0, 'répondre vaut lecture');

SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT user_id FROM monde WHERE nom = 'candidat'), 'role', 'authenticated')::TEXT, TRUE);
SELECT is((SELECT non_lus FROM public.assistance_etat()), 1, 'la personne voit une réponse non lue');
SELECT public.assistance_marquer_lu();
SELECT is((SELECT non_lus FROM public.assistance_etat()), 0, 'une fois lue, la pastille s''éteint');

SELECT * FROM finish();
ROLLBACK;
