-- Centre de communication de l'administration : annonces poussées sur les
-- téléphones, message à une personne (avec relance automatique) et assistance.
--
-- Règle commune à toutes les tables ci-dessous : RLS active, écriture retirée
-- à `anon` et `authenticated`, lecture réservée à l'administration. Tout ce
-- qu'un visiteur ou un admin écrit passe par une fonction SECURITY DEFINER au
-- search_path épinglé, qui vérifie elle-même qui appelle. Une politique
-- d'écriture oubliée ou mal écrite ne peut donc rien ouvrir : il n'y a pas de
-- droit d'écriture du tout à filtrer.

-- ===========================================================================
-- 0. Ce qui sert à plusieurs écrans
-- ===========================================================================

-- Le lien qu'une notification ouvre. Ancré des deux côtés : un motif qui
-- vérifierait seulement « commence par / » laisse passer `//ailleurs.example`
-- et `/\ailleurs.example`, que le navigateur lit comme une autre origine. Le
-- deuxième caractère ne peut donc être ni une barre ni une contre-barre, et
-- aucun espace n'est admis jusqu'au bout.
CREATE OR REPLACE FUNCTION public.lien_interne_valide(p_lien TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT p_lien ~ '^/([^/\\]\S*)?$';
$$;

-- Erreur levée par les fonctions réservées à l'administration. 42501, le code
-- d'un droit manquant, pour que PostgREST réponde 403 et non 400.
CREATE OR REPLACE FUNCTION public.exiger_admin()
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Réservé à l''administration.' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.exiger_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exiger_admin() TO authenticated, service_role;

-- ===========================================================================
-- 1. Appareils abonnés aux notifications
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.push_abonnements (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Rattaché au compte d'authentification et non au profil : un appareil
  -- s'abonne dès la connexion, avant même que le profil soit complet, et doit
  -- disparaître avec le compte.
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Unique : un navigateur n'a qu'une adresse d'envoi. Si un téléphone partagé
  -- change de compte, la ligne change de propriétaire au lieu d'être doublée,
  -- sans quoi l'ancien titulaire recevrait encore les messages du nouveau.
  endpoint   TEXT NOT NULL UNIQUE
             CHECK (endpoint ~ '^https://' AND char_length(endpoint) <= 1000),
  p256dh     TEXT NOT NULL CHECK (char_length(p256dh) BETWEEN 1 AND 200),
  auth       TEXT NOT NULL CHECK (char_length(auth) BETWEEN 1 AND 100),
  cree_le    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS push_abonnements_user_idx ON public.push_abonnements (user_id);

ALTER TABLE public.push_abonnements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_abonnements FROM anon, authenticated;
GRANT SELECT ON public.push_abonnements TO authenticated;

DROP POLICY IF EXISTS "Abonnements lisibles par l'administration." ON public.push_abonnements;
CREATE POLICY "Abonnements lisibles par l'administration."
  ON public.push_abonnements FOR SELECT
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.enregistrer_abonnement_push(
  p_endpoint TEXT,
  p_p256dh   TEXT,
  p_auth     TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Connexion requise.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.push_abonnements (user_id, endpoint, p256dh, auth)
  VALUES (auth.uid(), p_endpoint, p_p256dh, p_auth)
  ON CONFLICT (endpoint) DO UPDATE
    SET user_id    = EXCLUDED.user_id,
        p256dh     = EXCLUDED.p256dh,
        auth       = EXCLUDED.auth,
        modifie_le = NOW();
END;
$$;

-- On ne retire que son propre appareil : connaître l'adresse d'envoi d'un
-- autre ne doit pas suffire à le désabonner.
CREATE OR REPLACE FUNCTION public.retirer_abonnement_push(p_endpoint TEXT)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  DELETE FROM public.push_abonnements
   WHERE endpoint = p_endpoint AND user_id = auth.uid();
$$;

-- Le service de push répond 404 ou 410 pour un abonnement révoqué : le
-- garder ferait compter dans les audiences un appareil qui ne recevra jamais
-- rien, et le chiffre affiché sur les cartes mentirait.
CREATE OR REPLACE FUNCTION public.oublier_abonnements_push(p_ids UUID[])
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  DELETE FROM public.push_abonnements WHERE id = ANY (p_ids);
$$;

REVOKE ALL ON FUNCTION public.enregistrer_abonnement_push(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.retirer_abonnement_push(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.oublier_abonnements_push(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enregistrer_abonnement_push(TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.retirer_abonnement_push(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.oublier_abonnements_push(UUID[]) TO service_role;

-- ===========================================================================
-- 2. Segments
-- ===========================================================================

DO $$
BEGIN
  CREATE TYPE public.annonce_cible AS ENUM ('tous', 'candidats', 'employeurs');
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- Le segment de chaque appareil, calculé à un seul endroit. Les comptes
-- (audiences affichées) et l'envoi lisent tous deux cette vue : s'ils avaient
-- chacun leur règle, le chiffre de la carte et le nombre d'appareils
-- réellement visés finiraient par diverger.
--
-- Partition, décidée une fois pour toutes :
--   - administration et comptes supprimés : hors de toute audience. Une
--     annonce s'adresse aux utilisateurs ; un compte supprimé n'en est plus un.
--   - rôle `employer` : employeurs.
--   - tout le reste : candidats. Cela comprend le compte Google qui n'a pas
--     encore choisi son rôle (le déclencheur d'inscription lui a donné
--     `candidate` par défaut, c'est l'espace qu'il voit) et, par prudence, un
--     compte sans profil : le déclencheur en crée toujours un, mais si la
--     ligne manquait, ce compte doit tomber quelque part plutôt que nulle part.
-- `tous` est l'union des deux, rien de plus : la somme des segments vaut le
-- total par construction, et un test le vérifie.
CREATE OR REPLACE VIEW public.push_audience AS
SELECT a.id,
       a.user_id,
       a.endpoint,
       a.p256dh,
       a.auth,
       CASE WHEN p.role = 'employer' THEN 'employeurs'::public.annonce_cible
            ELSE 'candidats'::public.annonce_cible
       END AS segment
  FROM public.push_abonnements a
  LEFT JOIN public.profiles p ON p.user_id = a.user_id
 WHERE p.id IS NULL
    OR (p.role <> 'admin' AND p.deleted_at IS NULL);

-- La vue s'exécute avec les droits de son propriétaire : elle n'est lue que
-- depuis les fonctions ci-dessous, jamais par l'API.
REVOKE ALL ON public.push_audience FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.annonce_audiences()
RETURNS TABLE (tous INT, candidats INT, employeurs INT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.exiger_admin();

  RETURN QUERY
  SELECT COUNT(*)::INT,
         COUNT(*) FILTER (WHERE segment = 'candidats')::INT,
         COUNT(*) FILTER (WHERE segment = 'employeurs')::INT
    FROM public.push_audience;
END;
$$;

REVOKE ALL ON FUNCTION public.annonce_audiences() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.annonce_audiences() TO authenticated;

-- ===========================================================================
-- 3. Annonces
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.annonces (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cible            public.annonce_cible NOT NULL,
  titre            TEXT NOT NULL CHECK (char_length(btrim(titre)) BETWEEN 1 AND 60),
  message          TEXT NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 160),
  lien             TEXT NOT NULL DEFAULT '/' CHECK (public.lien_interne_valide(lien)),
  ecrite_par       UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  cree_le          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Figé à la création : ce que la carte affichait au moment d'appuyer.
  appareils_vises  INT NOT NULL CHECK (appareils_vises >= 0),
  -- Posés une seule fois, par l'envoi différé (enregistrer_envoi_annonce).
  appareils_joints INT CHECK (appareils_joints >= 0),
  envoyee_le       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS annonces_cree_le_idx ON public.annonces (cree_le DESC);

ALTER TABLE public.annonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annonces FROM anon, authenticated;
GRANT SELECT ON public.annonces TO authenticated;

DROP POLICY IF EXISTS "Annonces lisibles par l'administration." ON public.annonces;
CREATE POLICY "Annonces lisibles par l'administration."
  ON public.annonces FOR SELECT
  USING (public.is_admin());

-- Crée l'annonce et consomme le jeton d'envoi.
--
-- L'insertion passe avant le jeton : si les contraintes refusent le titre ou
-- le lien, l'exception annule toute la transaction, jeton compris, et l'admin
-- peut corriger et renvoyer sans attendre une minute pour rien. Si c'est le
-- jeton qui manque, l'exception annule l'insertion : une double soumission ne
-- laisse aucune annonce fantôme dans l'historique.
--
-- La limite est globale et non par admin : deux personnes de l'équipe qui
-- envoient la même annonce à quelques secondes d'écart, c'est le même doublon
-- sur le téléphone des destinataires.
CREATE OR REPLACE FUNCTION public.creer_annonce(
  p_cible   public.annonce_cible,
  p_titre   TEXT,
  p_message TEXT,
  p_lien    TEXT DEFAULT '/'
)
RETURNS public.annonces
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_annonce public.annonces;
  v_attente INT;
BEGIN
  PERFORM public.exiger_admin();

  INSERT INTO public.annonces (cible, titre, message, lien, ecrite_par, appareils_vises)
  VALUES (
    p_cible,
    btrim(p_titre),
    btrim(p_message),
    COALESCE(NULLIF(btrim(p_lien), ''), '/'),
    public.current_profile_id(),
    (SELECT COUNT(*) FROM public.push_audience
      WHERE p_cible = 'tous' OR segment = p_cible)
  )
  RETURNING * INTO v_annonce;

  v_attente := public.consume_rate_limit('annonce', 1, 60);
  IF v_attente > 0 THEN
    RAISE EXCEPTION 'Une annonce vient de partir. Réessayez dans % s.', v_attente
      USING ERRCODE = 'MD429';
  END IF;

  RETURN v_annonce;
END;
$$;

-- Les appareils d'une annonce, page par page. Pagination par clé (id > p_apres)
-- plutôt que par décalage : un abonnement oublié en cours d'envoi décalerait
-- les pages suivantes et ferait sauter des destinataires.
CREATE OR REPLACE FUNCTION public.destinataires_annonce(
  p_annonce UUID,
  p_apres   UUID DEFAULT NULL,
  p_limite  INT DEFAULT 500
)
RETURNS TABLE (id UUID, endpoint TEXT, p256dh TEXT, auth TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.id, d.endpoint, d.p256dh, d.auth
    FROM public.push_audience d
    JOIN public.annonces a ON a.id = p_annonce
   WHERE (a.cible = 'tous' OR d.segment = a.cible)
     AND (p_apres IS NULL OR d.id > p_apres)
   ORDER BY d.id
   LIMIT LEAST(GREATEST(p_limite, 1), 1000);
$$;

-- Le résultat de l'envoi, écrit une fois. COALESCE plutôt qu'une simple
-- affectation : si l'envoi différé était rejoué (nouvelle tentative de la
-- plateforme, double appel), il ne doit pas remplacer le chiffre du premier
-- passage par celui d'un second qui n'a joint personne.
CREATE OR REPLACE FUNCTION public.enregistrer_envoi_annonce(p_annonce UUID, p_joints INT)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.annonces
     SET appareils_joints = COALESCE(appareils_joints, p_joints),
         envoyee_le       = COALESCE(envoyee_le, NOW())
   WHERE id = p_annonce;
$$;

REVOKE ALL ON FUNCTION public.creer_annonce(public.annonce_cible, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.destinataires_annonce(UUID, UUID, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enregistrer_envoi_annonce(UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.creer_annonce(public.annonce_cible, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.destinataires_annonce(UUID, UUID, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.enregistrer_envoi_annonce(UUID, INT) TO service_role;

-- ===========================================================================
-- 4. Message à une personne
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.messages_directs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  corps        TEXT NOT NULL CHECK (char_length(btrim(corps)) BETWEEN 1 AND 500),
  lien         TEXT CHECK (lien IS NULL OR public.lien_interne_valide(lien)),
  -- `relance` : écrit par la relance automatique, sans auteur.
  origine      TEXT NOT NULL DEFAULT 'manuel' CHECK (origine IN ('manuel', 'relance')),
  ecrit_par    UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  cree_le      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Ce que la remise a obtenu, posé une fois (enregistrer_remise_message).
  push_joints  INT CHECK (push_joints >= 0),
  email_envoye BOOLEAN,
  sms_envoye   BOOLEAN,
  remis_le     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS messages_directs_profile_idx
  ON public.messages_directs (profile_id, cree_le DESC);

-- Les bandeaux refermés. Une table plutôt qu'une colonne : la personne écrit
-- ici (par fonction), l'administration écrit le message ; deux auteurs, deux
-- tables, et aucune fonction ne touche aux colonnes de l'autre.
CREATE TABLE IF NOT EXISTS public.messages_directs_fermes (
  message_id UUID PRIMARY KEY REFERENCES public.messages_directs(id) ON DELETE CASCADE,
  ferme_le   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.messages_directs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages_directs_fermes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messages_directs, public.messages_directs_fermes FROM anon, authenticated;
GRANT SELECT ON public.messages_directs, public.messages_directs_fermes TO authenticated;

DROP POLICY IF EXISTS "Messages directs lisibles par l'administration." ON public.messages_directs;
CREATE POLICY "Messages directs lisibles par l'administration."
  ON public.messages_directs FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS "Fermetures lisibles par l'administration." ON public.messages_directs_fermes;
CREATE POLICY "Fermetures lisibles par l'administration."
  ON public.messages_directs_fermes FOR SELECT
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.envoyer_message_direct(
  p_profil UUID,
  p_corps  TEXT,
  p_lien   TEXT DEFAULT NULL
)
RETURNS public.messages_directs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_message public.messages_directs;
  v_attente INT;
BEGIN
  PERFORM public.exiger_admin();

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_profil AND deleted_at IS NULL AND role <> 'admin'
  ) THEN
    RAISE EXCEPTION 'Destinataire introuvable.' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.messages_directs (profile_id, corps, lien, origine, ecrit_par)
  VALUES (p_profil, btrim(p_corps), NULLIF(btrim(p_lien), ''), 'manuel', public.current_profile_id())
  RETURNING * INTO v_message;

  -- Par destinataire : le même message envoyé deux fois à la même personne
  -- est le doublon à éviter ; écrire à dix personnes d'affilée ne l'est pas.
  v_attente := public.consume_rate_limit('message-direct:' || p_profil, 1, 30);
  IF v_attente > 0 THEN
    RAISE EXCEPTION 'Un message vient de partir vers cette personne. Réessayez dans % s.', v_attente
      USING ERRCODE = 'MD429';
  END IF;

  RETURN v_message;
END;
$$;

-- Les bandeaux à montrer à la personne connectée : les siens, pas encore
-- refermés, les plus récents d'abord.
CREATE OR REPLACE FUNCTION public.mes_messages_directs()
RETURNS TABLE (id UUID, corps TEXT, lien TEXT, cree_le TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.id, m.corps, m.lien, m.cree_le
    FROM public.messages_directs m
   WHERE m.profile_id = public.current_profile_id()
     AND NOT EXISTS (SELECT 1 FROM public.messages_directs_fermes f WHERE f.message_id = m.id)
   ORDER BY m.cree_le DESC
   LIMIT 3;
$$;

-- Refermer n'agit que sur ses propres messages : l'identifiant d'un message
-- adressé à quelqu'un d'autre ne fait rien, sans dire s'il existe.
CREATE OR REPLACE FUNCTION public.fermer_message_direct(p_message UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.messages_directs_fermes (message_id)
  SELECT id FROM public.messages_directs
   WHERE id = p_message AND profile_id = public.current_profile_id()
  ON CONFLICT (message_id) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION public.enregistrer_remise_message(
  p_message UUID,
  p_push    INT,
  p_email   BOOLEAN,
  p_sms     BOOLEAN
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.messages_directs
     SET push_joints  = COALESCE(push_joints, p_push),
         email_envoye = COALESCE(email_envoye, p_email),
         sms_envoye   = COALESCE(sms_envoye, p_sms),
         remis_le     = COALESCE(remis_le, NOW())
   WHERE id = p_message;
$$;

REVOKE ALL ON FUNCTION public.envoyer_message_direct(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mes_messages_directs() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fermer_message_direct(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.enregistrer_remise_message(UUID, INT, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.envoyer_message_direct(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mes_messages_directs() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fermer_message_direct(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.enregistrer_remise_message(UUID, INT, BOOLEAN, BOOLEAN) TO service_role;

-- ===========================================================================
-- 5. Relance automatique
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.relances_reglage (
  -- Une seule ligne, garantie par la clé : un réglage, pas un historique.
  id          BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  actif       BOOLEAN NOT NULL DEFAULT TRUE,
  modifie_le  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  modifie_par UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.relances_reglage (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

-- Une ligne par personne relancée, jamais deux : la clé primaire sur le profil
-- est ce qui garantit qu'on n'écrit pas deux fois à la même personne, même si
-- deux exécutions de la tâche se chevauchent.
CREATE TABLE IF NOT EXISTS public.relances_envoyees (
  profile_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  motif      TEXT NOT NULL CHECK (motif IN ('inscription', 'offre', 'profil')),
  message_id UUID REFERENCES public.messages_directs(id) ON DELETE SET NULL,
  envoyee_le TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.relances_reglage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.relances_envoyees ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.relances_reglage, public.relances_envoyees FROM anon, authenticated;
GRANT SELECT ON public.relances_reglage, public.relances_envoyees TO authenticated;

DROP POLICY IF EXISTS "Réglage des relances lisible par l'administration." ON public.relances_reglage;
CREATE POLICY "Réglage des relances lisible par l'administration."
  ON public.relances_reglage FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS "Relances lisibles par l'administration." ON public.relances_envoyees;
CREATE POLICY "Relances lisibles par l'administration."
  ON public.relances_envoyees FOR SELECT
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.regler_relances(p_actif BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.exiger_admin();
  UPDATE public.relances_reglage
     SET actif = p_actif, modifie_le = NOW(), modifie_par = public.current_profile_id()
   WHERE id;
END;
$$;

-- Qui est resté bloqué, et pourquoi. Un compte n'a qu'un motif, le premier
-- obstacle rencontré dans l'ordre du parcours : relancer quelqu'un sur son
-- offre alors qu'il n'a pas encore choisi son rôle ne l'aiderait pas.
--
--   inscription — rôle jamais choisi (compte Google arrêté à /bienvenue) ;
--   offre       — employeur sans aucune offre : l'équivalent exact de
--                 « inscrit mais n'a rien publié » ;
--   profil      — candidat non publié, sans pièce d'identité déposée. Un
--                 candidat qui a tout déposé et attend la modération n'est
--                 pas relancé : c'est à l'équipe d'agir, pas à lui.
--
-- Fenêtre de 24 h à 7 jours après l'inscription. La borne basse laisse le
-- temps de finir seul ; la borne haute évite qu'au premier déploiement tous
-- les comptes anciens reçoivent d'un coup un message sur une inscription
-- qu'ils ont abandonnée il y a des mois.
CREATE OR REPLACE VIEW public.comptes_a_relancer AS
SELECT p.id AS profile_id,
       CASE
         WHEN p.onboarding_completed_at IS NULL THEN 'inscription'
         WHEN p.role = 'employer' THEN 'offre'
         ELSE 'profil'
       END AS motif
  FROM public.profiles p
 WHERE p.deleted_at IS NULL
   AND p.role <> 'admin'
   AND p.created_at <= NOW() - INTERVAL '24 hours'
   AND p.created_at >  NOW() - INTERVAL '7 days'
   AND NOT EXISTS (SELECT 1 FROM public.profile_rejections r WHERE r.profile_id = p.id)
   AND NOT EXISTS (SELECT 1 FROM public.relances_envoyees e WHERE e.profile_id = p.id)
   AND (
     p.onboarding_completed_at IS NULL
     OR (p.role = 'employer'
         AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.employer_id = p.id))
     OR (p.role = 'candidate'
         AND NOT p.is_validated
         AND NOT EXISTS (
           SELECT 1 FROM public.candidate_documents d
            WHERE d.profile_id = p.id AND d.identity_front IS NOT NULL
         ))
   );

REVOKE ALL ON public.comptes_a_relancer FROM PUBLIC, anon, authenticated;

-- Réserve les relances à envoyer et écrit leurs messages, d'un seul tenant.
--
-- La ligne de relances_envoyees est posée AVANT tout envoi, et c'est elle qui
-- décide : ON CONFLICT DO NOTHING ne rend que les comptes que cet appel a
-- réservés. Si l'envoi échoue ensuite, la personne n'est pas relancée — on
-- préfère manquer une relance qu'en envoyer deux.
CREATE OR REPLACE FUNCTION public.preparer_relances(p_limite INT DEFAULT 100)
RETURNS TABLE (message_id UUID, profile_id UUID, motif TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ligne   RECORD;
  v_message UUID;
BEGIN
  IF NOT (SELECT actif FROM public.relances_reglage WHERE id) THEN
    RETURN;
  END IF;

  FOR v_ligne IN
    WITH reservees AS (
      INSERT INTO public.relances_envoyees (profile_id, motif)
      SELECT c.profile_id, c.motif
        FROM public.comptes_a_relancer c
       LIMIT LEAST(GREATEST(p_limite, 1), 500)
      ON CONFLICT DO NOTHING
      RETURNING relances_envoyees.profile_id, relances_envoyees.motif
    )
    SELECT * FROM reservees
  LOOP
    INSERT INTO public.messages_directs (profile_id, corps, lien, origine)
    VALUES (
      v_ligne.profile_id,
      CASE v_ligne.motif
        WHEN 'inscription' THEN
          'Votre inscription n''est pas terminée : dites-nous si vous cherchez un emploi ou si vous recrutez, cela prend une minute.'
        WHEN 'offre' THEN
          'Votre compte employeur est prêt, mais aucune offre n''est encore publiée. Décrivez le poste : les candidats du quartier pourront postuler.'
        ELSE
          'Votre profil n''est pas encore visible des familles : il manque votre pièce d''identité. Déposez-la pour que l''équipe puisse le publier.'
      END,
      CASE v_ligne.motif
        WHEN 'inscription' THEN '/fr/bienvenue'
        WHEN 'offre' THEN '/fr/offres/creer'
        ELSE '/fr/profil'
      END,
      'relance'
    )
    RETURNING id INTO v_message;

    UPDATE public.relances_envoyees e SET message_id = v_message
     WHERE e.profile_id = v_ligne.profile_id;

    message_id := v_message;
    profile_id := v_ligne.profile_id;
    motif := v_ligne.motif;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.regler_relances(BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.preparer_relances(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.regler_relances(BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.preparer_relances(INT) TO service_role;

-- ===========================================================================
-- 6. Assistance
-- ===========================================================================

-- Un fil par personne : l'assistance n'est pas une messagerie à plusieurs
-- conversations, c'est « écrire à l'équipe ». Un fil clos se rouvre au
-- message suivant.
CREATE TABLE IF NOT EXISTS public.assistance_fils (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id        UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  statut            TEXT NOT NULL DEFAULT 'ouvert' CHECK (statut IN ('ouvert', 'clos')),
  cree_le           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dernier_message_le TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.assistance_messages (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fil_id               UUID NOT NULL REFERENCES public.assistance_fils(id) ON DELETE CASCADE,
  de_l_administration  BOOLEAN NOT NULL,
  auteur_id            UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  corps                TEXT NOT NULL CHECK (char_length(btrim(corps)) BETWEEN 1 AND 2000),
  cree_le              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Lu par l'autre côté : la personne pour une réponse, l'équipe pour une
  -- question. Sert aux deux pastilles.
  lu_le                TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS assistance_fils_dernier_idx
  ON public.assistance_fils (dernier_message_le DESC);
CREATE INDEX IF NOT EXISTS assistance_messages_fil_idx
  ON public.assistance_messages (fil_id, cree_le);
CREATE INDEX IF NOT EXISTS assistance_messages_non_lus_idx
  ON public.assistance_messages (fil_id) WHERE lu_le IS NULL;

ALTER TABLE public.assistance_fils ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistance_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.assistance_fils, public.assistance_messages FROM anon, authenticated;
GRANT SELECT ON public.assistance_fils, public.assistance_messages TO authenticated;

DROP POLICY IF EXISTS "Fils d'assistance lisibles par l'administration." ON public.assistance_fils;
CREATE POLICY "Fils d'assistance lisibles par l'administration."
  ON public.assistance_fils FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS "Messages d'assistance lisibles par l'administration." ON public.assistance_messages;
CREATE POLICY "Messages d'assistance lisibles par l'administration."
  ON public.assistance_messages FOR SELECT
  USING (public.is_admin());

-- Ce que la bulle a besoin de savoir en un aller-retour : faut-il s'afficher
-- (pas pour l'administration, qui répond depuis /admin/support), et combien de
-- réponses attendent.
CREATE OR REPLACE FUNCTION public.assistance_etat()
RETURNS TABLE (est_admin BOOLEAN, non_lus INT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_admin(),
         (SELECT COUNT(*)::INT
            FROM public.assistance_messages m
            JOIN public.assistance_fils f ON f.id = m.fil_id
           WHERE f.profile_id = public.current_profile_id()
             AND m.de_l_administration
             AND m.lu_le IS NULL);
$$;

CREATE OR REPLACE FUNCTION public.assistance_ma_conversation()
RETURNS TABLE (id UUID, de_l_administration BOOLEAN, corps TEXT, cree_le TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM (
    SELECT m.id, m.de_l_administration, m.corps, m.cree_le
      FROM public.assistance_messages m
      JOIN public.assistance_fils f ON f.id = m.fil_id
     WHERE f.profile_id = public.current_profile_id()
     ORDER BY m.cree_le DESC
     LIMIT 100
  ) derniers
  ORDER BY cree_le;
$$;

CREATE OR REPLACE FUNCTION public.assistance_ecrire(p_corps TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_profil  UUID := public.current_profile_id();
  v_fil     UUID;
  v_message UUID;
  v_attente INT;
BEGIN
  IF v_profil IS NULL THEN
    RAISE EXCEPTION 'Connexion requise.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.assistance_fils (profile_id)
  VALUES (v_profil)
  ON CONFLICT (profile_id) DO UPDATE
    SET statut = 'ouvert', dernier_message_le = NOW()
  RETURNING id INTO v_fil;

  INSERT INTO public.assistance_messages (fil_id, de_l_administration, auteur_id, corps)
  VALUES (v_fil, FALSE, v_profil, btrim(p_corps))
  RETURNING id INTO v_message;

  -- Assez large pour une conversation vive, assez étroit pour qu'un script ne
  -- remplisse pas la file d'attente de l'équipe.
  v_attente := public.consume_rate_limit('assistance:' || v_profil, 8, 60);
  IF v_attente > 0 THEN
    RAISE EXCEPTION 'Trop de messages d''affilée. Réessayez dans % s.', v_attente
      USING ERRCODE = 'MD429';
  END IF;

  RETURN v_message;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistance_marquer_lu()
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.assistance_messages m
     SET lu_le = NOW()
    FROM public.assistance_fils f
   WHERE f.id = m.fil_id
     AND f.profile_id = public.current_profile_id()
     AND m.de_l_administration
     AND m.lu_le IS NULL;
$$;

-- Répondre vaut lecture : l'équipe ne répond pas sans avoir lu, et la pastille
-- ne doit pas continuer d'annoncer une question à laquelle on vient de
-- répondre. Renvoie le compte de la personne, pour la notification.
CREATE OR REPLACE FUNCTION public.assistance_repondre(p_fil UUID, p_corps TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user UUID;
BEGIN
  PERFORM public.exiger_admin();

  UPDATE public.assistance_fils f
     SET dernier_message_le = NOW()
   WHERE f.id = p_fil
  RETURNING (SELECT p.user_id FROM public.profiles p WHERE p.id = f.profile_id) INTO v_user;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation introuvable.' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.assistance_messages (fil_id, de_l_administration, auteur_id, corps)
  VALUES (p_fil, TRUE, public.current_profile_id(), btrim(p_corps));

  UPDATE public.assistance_messages
     SET lu_le = NOW()
   WHERE fil_id = p_fil AND NOT de_l_administration AND lu_le IS NULL;

  RETURN v_user;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistance_changer_statut(p_fil UUID, p_statut TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.exiger_admin();
  UPDATE public.assistance_fils SET statut = p_statut WHERE id = p_fil;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistance_admin_marquer_lu(p_fil UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.exiger_admin();
  UPDATE public.assistance_messages
     SET lu_le = NOW()
   WHERE fil_id = p_fil AND NOT de_l_administration AND lu_le IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistance_admin_non_lus()
RETURNS INT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.exiger_admin();
  RETURN (
    SELECT COUNT(*)::INT FROM public.assistance_messages
     WHERE NOT de_l_administration AND lu_le IS NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.assistance_etat() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistance_ma_conversation() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistance_ecrire(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistance_marquer_lu() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistance_repondre(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistance_changer_statut(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistance_admin_marquer_lu(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistance_admin_non_lus() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assistance_etat() TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistance_ma_conversation() TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistance_ecrire(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistance_marquer_lu() TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistance_repondre(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistance_changer_statut(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistance_admin_marquer_lu(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistance_admin_non_lus() TO authenticated;
