"use client";

import { useState, useTransition } from "react";
import { useRouter } from "@/i18n/routing";
import { reglerRelances } from "@/lib/communication/actions";

/** Un interrupteur, et non une case : l'effet est immédiat, sans bouton
 *  « Enregistrer » à ne pas oublier. */
export function InterrupteurRelances({ actif }: { actif: boolean }) {
  const router = useRouter();
  const [valeur, setValeur] = useState(actif);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, demarrer] = useTransition();

  function basculer() {
    const suivant = !valeur;
    setValeur(suivant);
    setErreur(null);
    demarrer(async () => {
      const resultat = await reglerRelances(suivant);
      if (resultat.error) {
        setValeur(!suivant);
        setErreur(resultat.error);
      } else {
        router.refresh();
      }
    });
  }

  return (
    <div>
      <button
        type="button"
        role="switch"
        aria-checked={valeur}
        aria-label="Relance automatique"
        disabled={enCours}
        onClick={basculer}
        className="inline-flex items-center gap-3 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          className={`relative h-6 w-11 rounded-full transition-colors ${valeur ? "bg-primary" : "bg-muted-foreground/30"}`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${valeur ? "left-[1.375rem]" : "left-0.5"}`}
          />
        </span>
        <span className="text-sm font-medium">{valeur ? "Activée" : "Arrêtée"}</span>
      </button>
      {erreur && <p className="text-xs text-destructive mt-1">{erreur}</p>}
    </div>
  );
}
