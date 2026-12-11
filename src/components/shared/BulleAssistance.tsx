"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, MessageCircleQuestion, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSessionVivante } from "@/components/shared/useSessionVivante";

type Message = { id: string; de_l_administration: boolean; corps: string; cree_le: string };

/** Le temps réel est coupé sur la pile locale comme sur bien des réseaux
 *  mobiles : une relecture régulière, discrète, vaut mieux qu'une connexion
 *  permanente qui tombe. Plus serrée quand la conversation est ouverte. */
const RELECTURE_FERMEE_MS = 60_000;
const RELECTURE_OUVERTE_MS = 10_000;

/** `?assistance=1` lu dans l'adresse sans `useSearchParams`. Les navigations
 *  internes ne déclenchent pas `popstate`, mais elles changent le chemin, donc
 *  rendent le composant à nouveau, et React relit alors la valeur. */
function abonnementHistorique(rappel: () => void) {
  window.addEventListener("popstate", rappel);
  return () => window.removeEventListener("popstate", rappel);
}

function lireRecherche() {
  return window.location.search;
}

function heure(iso: string) {
  return new Date(iso).toLocaleString("fr-FR", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * La bulle d'assistance, sur tout le site.
 *
 * La personne écrit, seule l'équipe répond : ce n'est pas une messagerie entre
 * utilisateurs. Absente pour un visiteur non connecté (une réponse doit
 * pouvoir le retrouver) et pour l'administration, qui répond depuis
 * /admin/support.
 *
 * `?assistance=1` l'ouvre d'emblée : c'est la cible de la notification
 * « vous avez une réponse ». Le paramètre est lu dans `window.location` et
 * non par `useSearchParams`, qui ferait basculer en rendu dynamique toutes
 * les pages statiques du site, puisque la bulle est dans la mise en page.
 */
export function BulleAssistance() {
  const { supabase, userId, pathname } = useSessionVivante();
  // L'état et la conversation sont rangés avec le compte qui les a lus : après
  // un changement de compte, rien de la personne précédente ne s'affiche.
  const [etat, setEtat] = useState<{ pour: string; estAdmin: boolean; nonLus: number } | null>(null);
  const [conversation, setConversation] = useState<{ pour: string; messages: Message[] } | null>(null);
  // Ouverte ou fermée à la main, retenu avec l'adresse où ce choix a été fait :
  // une nouvelle arrivée par `?assistance=1` rouvre la bulle même si on
  // l'avait refermée plus tôt, et la refermer sur cette adresse reste possible.
  const [choix, setChoix] = useState<{ pour: string; ouverte: boolean } | null>(null);
  const [envois, setEnvois] = useState(0);
  const [saisie, setSaisie] = useState("");
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const fin = useRef<HTMLDivElement>(null);

  const recherche = useSyncExternalStore(abonnementHistorique, lireRecherche, () => "");
  const demandeeParLien = new URLSearchParams(recherche).get("assistance") === "1";

  const visible = Boolean(userId && etat?.pour === userId && !etat.estAdmin);
  const ouverte =
    visible &&
    (choix?.pour === recherche ? choix.ouverte : demandeeParLien || (choix?.ouverte ?? false));
  const nonLus = visible ? etat!.nonLus : 0;
  const messages = userId && conversation?.pour === userId ? conversation.messages : null;

  // Relu à chaque navigation et à chaque changement de compte, puis à
  // intervalle régulier tant que l'onglet est visible.
  useEffect(() => {
    if (!userId) return;
    let actif = true;
    const lire = () =>
      supabase.rpc("assistance_etat").then(({ data, error }) => {
        const ligne = (data as { est_admin: boolean; non_lus: number }[] | null)?.[0];
        if (actif && !error && ligne) {
          setEtat({ pour: userId, estAdmin: ligne.est_admin, nonLus: ligne.non_lus });
        }
      });
    lire();
    const minuteur = window.setInterval(() => {
      if (document.visibilityState === "visible") lire();
    }, RELECTURE_FERMEE_MS);
    return () => {
      actif = false;
      window.clearInterval(minuteur);
    };
  }, [supabase, userId, pathname]);

  // Conversation ouverte : lue, marquée lue, puis relue de près.
  useEffect(() => {
    if (!userId || !ouverte) return;
    let actif = true;
    const lire = () =>
      supabase
        .rpc("assistance_ma_conversation")
        .then(async ({ data }) => {
          await supabase.rpc("assistance_marquer_lu");
          return (data ?? []) as Message[];
        })
        .then((liste) => {
          if (!actif) return;
          setConversation({ pour: userId, messages: liste });
          setEtat((courant) => courant && { ...courant, nonLus: 0 });
        });
    lire();
    const minuteur = window.setInterval(() => {
      if (document.visibilityState === "visible") lire();
    }, RELECTURE_OUVERTE_MS);
    return () => {
      actif = false;
      window.clearInterval(minuteur);
    };
  }, [supabase, userId, ouverte, envois]);

  useEffect(() => {
    fin.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  async function envoyer(event: React.FormEvent) {
    event.preventDefault();
    const corps = saisie.trim();
    if (!corps || envoi) return;
    setEnvoi(true);
    setErreur(null);
    const { error } = await supabase.rpc("assistance_ecrire", { p_corps: corps });
    setEnvoi(false);
    if (error) {
      setErreur(error.code === "MD429" ? error.message : "Message non envoyé. Réessayez.");
      return;
    }
    setSaisie("");
    setEnvois((n) => n + 1);
  }

  if (!visible) return null;

  return (
    <div className="fixed right-4 z-40 bottom-[calc(5rem+env(safe-area-inset-bottom))] md:bottom-6 flex flex-col items-end gap-3">
      {ouverte && (
        <section
          role="dialog"
          aria-label="Assistance"
          className="w-[min(22rem,calc(100vw-2rem))] max-h-[min(32rem,70vh)] flex flex-col rounded-3xl border border-border bg-card shadow-xl overflow-hidden"
        >
          <header className="flex items-start justify-between gap-2 px-4 py-3 border-b border-border">
            <div>
              <p className="font-semibold">Écrire à l&apos;équipe</p>
              <p className="text-xs text-muted-foreground">
                Nous répondons ici, en général dans la journée.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="rounded-full"
              aria-label="Fermer l'assistance"
              onClick={() => setChoix({ pour: recherche, ouverte: false })}
            >
              <X className="h-4 w-4" />
            </Button>
          </header>

          <div
            role="log"
            aria-label="Conversation avec l'équipe"
            className="flex-1 overflow-y-auto px-4 py-3 space-y-2 text-sm"
          >
            {messages === null ? (
              <Loader2 className="h-4 w-4 animate-spin mx-auto my-6 text-muted-foreground" />
            ) : messages.length === 0 ? (
              <p className="text-muted-foreground text-center py-6">
                Une question sur votre compte, une offre, un paiement ? Écrivez-nous.
              </p>
            ) : (
              messages.map((message) => (
                <div
                  key={message.id}
                  className={`max-w-[85%] rounded-2xl px-3 py-2 ${
                    message.de_l_administration
                      ? "bg-muted text-foreground"
                      : "ml-auto bg-primary text-primary-foreground"
                  }`}
                >
                  <p className="whitespace-pre-wrap break-words">{message.corps}</p>
                  <p className="mt-1 text-[11px] opacity-70">
                    {message.de_l_administration ? "Équipe · " : ""}
                    {heure(message.cree_le)}
                  </p>
                </div>
              ))
            )}
            <div ref={fin} />
          </div>

          <form onSubmit={envoyer} className="border-t border-border p-3 flex items-end gap-2">
            <label htmlFor="assistance-saisie" className="sr-only">
              Votre message
            </label>
            <textarea
              id="assistance-saisie"
              value={saisie}
              onChange={(event) => setSaisie(event.target.value)}
              maxLength={2000}
              rows={2}
              placeholder="Votre message"
              className="flex-1 resize-none rounded-xl border border-input bg-transparent px-3 py-2 text-base md:text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            <Button
              type="submit"
              className="h-10 rounded-full px-3"
              disabled={envoi || !saisie.trim()}
              aria-label="Envoyer"
            >
              {envoi ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </form>
          {erreur && <p className="px-4 pb-3 text-xs text-destructive">{erreur}</p>}
        </section>
      )}

      <Button
        type="button"
        onClick={() => setChoix({ pour: recherche, ouverte: !ouverte })}
        aria-expanded={ouverte}
        aria-label={nonLus > 0 ? `Assistance — ${nonLus} réponse${nonLus > 1 ? "s" : ""} non lue${nonLus > 1 ? "s" : ""}` : "Assistance"}
        className="relative h-14 w-14 rounded-full shadow-lg"
      >
        <MessageCircleQuestion className="size-6" />
        {nonLus > 0 && (
          <span
            aria-hidden
            className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-destructive text-white text-xs font-semibold flex items-center justify-center"
          >
            {nonLus}
          </span>
        )}
      </Button>
    </div>
  );
}
