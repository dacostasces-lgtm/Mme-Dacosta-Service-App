"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { Loader2, Lock, LockOpen, Send } from "lucide-react";
import { useRouter } from "@/i18n/routing";
import { Button } from "@/components/ui/button";
import {
  changerStatutAssistance,
  marquerFilLu,
  repondreAssistance,
  type EtatAction,
} from "@/lib/communication/actions";

/**
 * Champ de réponse et statut d'une conversation. Ouvrir la conversation la
 * marque lue : c'est ce qui éteint la pastille de la barre du haut.
 */
export function ReponseAssistance({
  fil,
  statut,
  nonLus,
}: {
  fil: string;
  statut: "ouvert" | "clos";
  nonLus: number;
}) {
  const router = useRouter();
  const [corps, setCorps] = useState("");
  const [bascule, demarrer] = useTransition();
  const [etat, action, enCours] = useActionState<EtatAction, FormData>(
    async (precedent, formData) => {
      const resultat = await repondreAssistance(precedent, formData);
      if (resultat.ok) {
        setCorps("");
        router.refresh();
      }
      return resultat;
    },
    {}
  );

  useEffect(() => {
    if (nonLus > 0) marquerFilLu(fil).then(() => router.refresh());
  }, [fil, nonLus, router]);

  return (
    <div className="space-y-3">
      <form action={action} className="space-y-2">
        <input type="hidden" name="fil" value={fil} />
        <label htmlFor="assistance-reponse" className="sr-only">
          Votre réponse
        </label>
        <textarea
          id="assistance-reponse"
          name="corps"
          value={corps}
          onChange={(event) => setCorps(event.target.value)}
          maxLength={2000}
          rows={3}
          placeholder="Votre réponse"
          className="w-full rounded-xl border border-input bg-transparent px-3 py-2 text-base md:text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={enCours || !corps.trim()} className="h-10 rounded-full px-4 gap-2">
            {enCours ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Répondre
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={bascule}
            className="h-10 rounded-full px-4 gap-2"
            onClick={() =>
              demarrer(async () => {
                await changerStatutAssistance(fil, statut === "ouvert" ? "clos" : "ouvert");
                router.refresh();
              })
            }
          >
            {statut === "ouvert" ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}
            {statut === "ouvert" ? "Clore" : "Rouvrir"}
          </Button>
        </div>
        {etat.error && <p role="alert" className="text-sm text-destructive">{etat.error}</p>}
      </form>
    </div>
  );
}
