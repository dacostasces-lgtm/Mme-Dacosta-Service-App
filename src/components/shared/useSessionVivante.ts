"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

/**
 * Le compte connecté, tenu à jour pour les composants montés dans la mise en
 * page — bulle d'assistance, bandeau des messages.
 *
 * La mise en page ne se remonte jamais d'une page à l'autre : une session lue
 * une seule fois au montage resterait celle de l'arrivée sur le site, et la
 * bulle n'apparaîtrait jamais pour quelqu'un qui se connecte pendant sa visite.
 * D'où deux sources : l'abonnement aux changements d'authentification, et une
 * relecture à chaque navigation — la connexion passe par une action serveur
 * qui pose les cookies sans que le client Supabase du navigateur en soit
 * toujours prévenu.
 *
 * Renvoie aussi le chemin courant, pour que l'appelant relise ses propres
 * données au même rythme.
 */
export function useSessionVivante() {
  const pathname = usePathname();
  const [supabase] = useState(createClient);
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setUserId(session?.user.id ?? null);
    });
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  useEffect(() => {
    let actif = true;
    // getSession relit le stockage (les cookies) : suffisant pour savoir s'il
    // faut afficher quelque chose. L'autorisation, elle, se fait en base, où
    // chaque fonction vérifie le jeton.
    supabase.auth.getSession().then(({ data }) => {
      if (actif) setUserId(data.session?.user.id ?? null);
    });
    return () => {
      actif = false;
    };
  }, [supabase, pathname]);

  return { supabase, userId, pathname };
}
