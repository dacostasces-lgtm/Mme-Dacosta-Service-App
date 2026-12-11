"use client";

import { useEffect, useState } from "react";
import NextLink from "next/link";
import { Megaphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSessionVivante } from "@/components/shared/useSessionVivante";

type MessageDirect = { id: string; corps: string; lien: string | null; cree_le: string };

/**
 * Les messages de l'équipe à la personne connectée, en bandeau en haut de
 * page, jusqu'à ce qu'elle les referme.
 *
 * C'est le seul canal qui ne dépend de rien : ni d'avoir autorisé les
 * notifications, ni d'une adresse email, ni de crédit SMS. Il est relu à
 * chaque navigation, pour qu'un message écrit pendant la visite apparaisse
 * dès la page suivante.
 *
 * Le lien est un chemin complet, locale comprise (/fr/profil) : un lien
 * `next/link` brut et non celui de next-intl, qui ajouterait la locale une
 * seconde fois.
 */
export function BandeauMessages() {
  const { supabase, userId, pathname } = useSessionVivante();
  // Rangés avec le compte qui les a lus : après une déconnexion ou un
  // changement de compte, ceux de la personne précédente ne s'affichent pas,
  // même un instant, le temps que la relecture revienne.
  const [lus, setLus] = useState<{ pour: string; liste: MessageDirect[] } | null>(null);
  const messages = userId && lus?.pour === userId ? lus.liste : [];

  useEffect(() => {
    if (!userId) return;
    let actif = true;
    supabase.rpc("mes_messages_directs").then(({ data, error }) => {
      if (actif && !error) setLus({ pour: userId, liste: (data ?? []) as MessageDirect[] });
    });
    return () => {
      actif = false;
    };
  }, [supabase, userId, pathname]);

  async function fermer(id: string) {
    // Retiré tout de suite : attendre la base pour faire disparaître un
    // bandeau qu'on vient de fermer donne l'impression d'un bouton cassé.
    setLus((courant) =>
      courant && { ...courant, liste: courant.liste.filter((message) => message.id !== id) }
    );
    await supabase.rpc("fermer_message_direct", { p_message: id });
  }

  if (!messages.length) return null;

  return (
    <section aria-label="Messages de l'équipe" className="px-4 sm:px-6 lg:px-8 pt-4 space-y-2">
      {messages.map((message) => (
        <div
          key={message.id}
          className="max-w-4xl mx-auto flex items-start gap-3 rounded-2xl border border-primary/30 bg-primary/5 px-4 py-3"
        >
          <Megaphone className="h-5 w-5 text-primary shrink-0 mt-0.5" />
          <div className="flex-1 text-sm">
            <p className="font-semibold text-primary">Message de l&apos;équipe</p>
            <p className="whitespace-pre-wrap break-words">{message.corps}</p>
            {message.lien && (
              <NextLink href={message.lien} className="mt-1 inline-block font-medium text-primary underline underline-offset-4">
                Voir
              </NextLink>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="rounded-full shrink-0"
            aria-label="Fermer ce message"
            onClick={() => fermer(message.id)}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      ))}
    </section>
  );
}
