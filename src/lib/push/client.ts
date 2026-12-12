"use client";

import { createClient } from "@/lib/supabase/client";

/**
 * L'abonnement aux notifications côté navigateur, partagé par l'écran
 * d'installation obligatoire (téléphone) et la carte du tableau de bord
 * (ordinateur).
 */

const CLE_PUBLIQUE = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

export type EtatNotifications =
  | "impossible" // navigateur sans push, ou serveur sans clé : rien à demander
  | "refusees" // bloquées dans les réglages : seule la personne peut les rouvrir
  | "a-faire"
  | "actives";

/** La clé VAPID arrive en base64 « URL » ; le navigateur la veut en octets. */
function octets(base64: string) {
  const complete = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Uint8Array.from(atob(complete), (c) => c.charCodeAt(0));
}

export function pushPossible() {
  return Boolean(
    CLE_PUBLIQUE && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  );
}

/**
 * Le worker n'est enregistré qu'en production, et seulement après le
 * chargement de la page (ServiceWorker.tsx). `ready` ne se résout jamais sans
 * lui : passé le délai, on considère que le push n'est pas disponible ici
 * plutôt que de bloquer quelqu'un sur une étape infaisable.
 */
async function worker(delaiMs = 8000) {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), delaiMs)),
  ]);
}

async function enregistrer(abonnement: PushSubscription) {
  const json = abonnement.toJSON();
  const { error } = await createClient().rpc("enregistrer_abonnement_push", {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
  });
  return !error;
}

/**
 * Où en est cet appareil.
 *
 * Un appareil déjà abonné est réenregistré au nom du compte connecté : un
 * téléphone partagé passe ainsi au dernier qui s'y connecte, au lieu de
 * recevoir les messages personnels d'un autre.
 */
export async function lireEtatNotifications(): Promise<EtatNotifications> {
  if (!pushPossible()) return "impossible";
  if (Notification.permission === "denied") return "refusees";
  if (Notification.permission !== "granted") return "a-faire";
  const registration = await worker();
  if (!registration) return "impossible";
  const existant = await registration.pushManager.getSubscription();
  if (!existant) return "a-faire";
  await enregistrer(existant);
  return "actives";
}

/** À appeler depuis un clic : iPhone refuse la demande sans geste. */
export async function activerNotifications(): Promise<{ etat: EtatNotifications; erreur?: string }> {
  try {
    const permission = await Notification.requestPermission();
    if (permission === "denied") return { etat: "refusees" };
    if (permission !== "granted") return { etat: "a-faire" };
    const registration = await worker();
    if (!registration) return { etat: "impossible" };
    const abonnement =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: octets(CLE_PUBLIQUE!),
      }));
    if (await enregistrer(abonnement)) return { etat: "actives" };
    return { etat: "a-faire", erreur: "Activation impossible pour le moment. Réessayez plus tard." };
  } catch {
    return { etat: "a-faire", erreur: "Activation impossible sur ce navigateur. Réessayez." };
  }
}

export async function desactiverNotifications() {
  const registration = await worker();
  const abonnement = await registration?.pushManager.getSubscription();
  if (abonnement) {
    await createClient().rpc("retirer_abonnement_push", { p_endpoint: abonnement.endpoint });
    await abonnement.unsubscribe();
  }
}
