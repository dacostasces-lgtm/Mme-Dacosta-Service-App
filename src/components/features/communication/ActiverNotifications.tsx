"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";

type Etat = "inconnu" | "indisponible" | "iphone" | "refuse" | "inactif" | "actif";

const CLE_PUBLIQUE = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

/** La clé VAPID arrive en base64 « URL » ; le navigateur la veut en octets. */
function octets(base64: string) {
  const complete = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Uint8Array.from(atob(complete), (c) => c.charCodeAt(0));
}

/** Sur iPhone, le push n'existe que pour un site ajouté à l'écran d'accueil. */
function iphoneNonInstalle() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const installe =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios && !installe;
}

async function enregistrer(abonnement: PushSubscription) {
  const json = abonnement.toJSON();
  const supabase = createClient();
  const { error } = await supabase.rpc("enregistrer_abonnement_push", {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
  });
  return !error;
}

/**
 * « Recevoir les annonces sur ce téléphone ».
 *
 * À chaque affichage, un appareil déjà abonné est réenregistré au nom du
 * compte connecté : un téléphone partagé passe ainsi au dernier qui s'y
 * connecte, au lieu de recevoir les messages personnels d'un autre.
 */
export function ActiverNotifications() {
  const [etat, setEtat] = useState<Etat>("inconnu");
  const [occupe, setOccupe] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      if (iphoneNonInstalle()) return setEtat("iphone");
      if (!CLE_PUBLIQUE || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        return setEtat("indisponible");
      }
      // Le worker n'est enregistré qu'en production (ServiceWorker.tsx) :
      // sans lui, pas d'abonnement possible, et le bouton n'a rien à offrir.
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) return setEtat("indisponible");
      if (Notification.permission === "denied") return setEtat("refuse");

      const existant = await registration.pushManager.getSubscription();
      if (existant && Notification.permission === "granted") {
        await enregistrer(existant);
        return setEtat("actif");
      }
      setEtat("inactif");
    })().catch(() => setEtat("indisponible"));
  }, []);

  async function activer() {
    setOccupe(true);
    setErreur(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setEtat(permission === "denied" ? "refuse" : "inactif");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const abonnement = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: octets(CLE_PUBLIQUE!),
      });
      if (await enregistrer(abonnement)) setEtat("actif");
      else setErreur("Activation impossible pour le moment. Réessayez plus tard.");
    } catch {
      setErreur("Activation impossible sur ce navigateur.");
    } finally {
      setOccupe(false);
    }
  }

  async function desactiver() {
    setOccupe(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const abonnement = await registration.pushManager.getSubscription();
      if (abonnement) {
        await createClient().rpc("retirer_abonnement_push", { p_endpoint: abonnement.endpoint });
        await abonnement.unsubscribe();
      }
      setEtat("inactif");
    } finally {
      setOccupe(false);
    }
  }

  if (etat === "inconnu" || etat === "indisponible") return null;

  return (
    <div className="rounded-2xl border border-border bg-card p-5 mb-6 flex flex-wrap items-center gap-4">
      <Bell className="h-6 w-6 text-primary shrink-0" />
      <div className="flex-1 min-w-48 text-sm">
        <p className="font-semibold">Notifications sur ce téléphone</p>
        <p className="text-muted-foreground">
          {etat === "actif" && "Activées : vous recevez les annonces et les réponses de l'équipe."}
          {etat === "inactif" && "Recevez les annonces et les réponses de l'équipe, même site fermé."}
          {etat === "refuse" &&
            "Bloquées dans les réglages du navigateur. Autorisez-les pour ce site, puis revenez ici."}
          {etat === "iphone" &&
            "Sur iPhone, ajoutez d'abord le site à l'écran d'accueil (bouton Partager), puis ouvrez-le depuis l'icône."}
        </p>
        {erreur && <p className="text-destructive mt-1">{erreur}</p>}
      </div>
      {etat === "inactif" && (
        <Button onClick={activer} disabled={occupe} className="h-10 rounded-full px-4 gap-2">
          {occupe ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bell className="h-4 w-4" />}
          Activer
        </Button>
      )}
      {etat === "actif" && (
        <Button onClick={desactiver} disabled={occupe} variant="outline" className="h-10 rounded-full px-4 gap-2">
          {occupe ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellOff className="h-4 w-4" />}
          Désactiver
        </Button>
      )}
    </div>
  );
}
