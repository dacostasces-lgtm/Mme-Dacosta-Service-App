"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { estTelephone } from "@/lib/pwa/appareil";
import {
  activerNotifications,
  desactiverNotifications,
  lireEtatNotifications,
  type EtatNotifications,
} from "@/lib/push/client";

/**
 * « Recevoir les annonces sur cet ordinateur ».
 *
 * Sur téléphone, rien ici : l'écran d'installation obligatoire
 * (ApplicationObligatoire) s'en charge, et un bouton « Désactiver » à côté
 * d'une étape obligatoire ne ferait que la faire revenir. Sur ordinateur,
 * les notifications restent un choix.
 */
export function ActiverNotifications() {
  const [etat, setEtat] = useState<EtatNotifications | "inconnu">("inconnu");
  const [occupe, setOccupe] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (estTelephone()) return;
    lireEtatNotifications()
      .then(setEtat)
      .catch(() => setEtat("impossible"));
  }, []);

  async function activer() {
    setOccupe(true);
    setErreur(null);
    const resultat = await activerNotifications();
    setEtat(resultat.etat);
    setErreur(resultat.erreur ?? null);
    setOccupe(false);
  }

  async function desactiver() {
    setOccupe(true);
    try {
      await desactiverNotifications();
      setEtat("a-faire");
    } finally {
      setOccupe(false);
    }
  }

  if (etat === "inconnu" || etat === "impossible") return null;

  return (
    <div className="rounded-2xl border border-border bg-card p-5 mb-6 flex flex-wrap items-center gap-4">
      <Bell className="h-6 w-6 text-primary shrink-0" />
      <div className="flex-1 min-w-48 text-sm">
        <p className="font-semibold">Notifications sur cet appareil</p>
        <p className="text-muted-foreground">
          {etat === "actives" && "Activées : vous recevez les annonces et les réponses de l'équipe."}
          {etat === "a-faire" && "Recevez les annonces et les réponses de l'équipe, même site fermé."}
          {etat === "refusees" &&
            "Bloquées dans les réglages du navigateur. Autorisez-les pour ce site, puis revenez ici."}
        </p>
        {erreur && <p className="text-destructive mt-1">{erreur}</p>}
      </div>
      {etat === "a-faire" && (
        <Button onClick={activer} disabled={occupe} className="h-10 rounded-full px-4 gap-2">
          {occupe ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bell className="h-4 w-4" />}
          Activer
        </Button>
      )}
      {etat === "actives" && (
        <Button onClick={desactiver} disabled={occupe} variant="outline" className="h-10 rounded-full px-4 gap-2">
          {occupe ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellOff className="h-4 w-4" />}
          Désactiver
        </Button>
      )}
    </div>
  );
}
