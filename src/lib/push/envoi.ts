import "server-only";

import webpush from "web-push";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Notifications poussées (Web Push, protocole VAPID).
 *
 * Tout est au mieux : un envoi raté ne doit jamais faire échouer l'action qui
 * l'a demandé — l'annonce est enregistrée, le message direct s'affichera en
 * bandeau quoi qu'il arrive. Sans les clés VAPID, rien ne part et le compte
 * des appareils joints vaut zéro, ce que l'historique montre honnêtement.
 */

export type Appareil = { id: string; endpoint: string; p256dh: string; auth: string };
export type ContenuPush = { title: string; body: string; url: string };

/** Taille d'un lot vers le service de push. Assez pour aller vite, assez peu
 *  pour ne pas ouvrir des centaines de connexions d'un coup depuis une
 *  fonction serverless, ce que les services de push finissent par refuser. */
const LOT = 50;
/** Taille d'une page lue en base pour une annonce. */
const PAGE = 500;

let configure: boolean | null = null;

export function isPushConfigured() {
  if (configure !== null) return configure;
  const publique = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privee = process.env.VAPID_PRIVATE_KEY;
  configure = Boolean(publique && privee);
  if (configure) {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:contact@madamedacostaservices.com",
      publique!,
      privee!
    );
  }
  return configure;
}

/**
 * Pousse un contenu vers des appareils, par lots. Renvoie le nombre
 * d'appareils joints ; les abonnements révoqués sont oubliés en base, sans
 * quoi ils continueraient de gonfler le chiffre des audiences.
 */
export async function pousser(appareils: Appareil[], contenu: ContenuPush): Promise<number> {
  if (!appareils.length || !isPushConfigured()) return 0;

  const charge = JSON.stringify(contenu);
  const perimes: string[] = [];
  let joints = 0;

  for (let debut = 0; debut < appareils.length; debut += LOT) {
    const lot = appareils.slice(debut, debut + LOT);
    const resultats = await Promise.allSettled(
      lot.map((appareil) =>
        webpush.sendNotification(
          { endpoint: appareil.endpoint, keys: { p256dh: appareil.p256dh, auth: appareil.auth } },
          charge,
          // Une journée : une annonce de la veille a encore du sens le matin,
          // une de la semaine dernière ne fait que du bruit.
          { TTL: 86_400, timeout: 10_000 }
        )
      )
    );

    resultats.forEach((resultat, index) => {
      if (resultat.status === "fulfilled") {
        joints += 1;
        return;
      }
      const code = (resultat.reason as { statusCode?: number } | undefined)?.statusCode;
      if (code === 404 || code === 410) perimes.push(lot[index].id);
      else console.error("Notification non remise :", code ?? resultat.reason);
    });
  }

  if (perimes.length) {
    const admin = createAdminClient();
    await admin?.rpc("oublier_abonnements_push", { p_ids: perimes });
  }

  return joints;
}

/** Tous les appareils d'un compte : message direct, réponse de l'assistance. */
export async function pousserAuCompte(userId: string, contenu: ContenuPush): Promise<number> {
  try {
    const admin = createAdminClient();
    if (!admin || !isPushConfigured()) return 0;

    const { data } = await admin
      .from("push_abonnements")
      .select("id, endpoint, p256dh, auth")
      .eq("user_id", userId);

    return await pousser((data ?? []) as Appareil[], contenu);
  } catch (error) {
    console.error("Notification au compte non envoyée :", error);
    return 0;
  }
}

/**
 * L'envoi d'une annonce, lancé après la réponse HTTP (`after()`).
 *
 * Les destinataires sont lus page par page plutôt qu'en une fois : le nombre
 * d'abonnés ne fait que croître, et une seule requête finirait par charger en
 * mémoire toute la base d'un coup. Le résultat est enregistré même en cas
 * d'échec partiel, pour que l'historique ne reste pas indéfiniment « en cours ».
 */
export async function diffuserAnnonce(annonceId: string) {
  const admin = createAdminClient();
  if (!admin) return;

  let joints = 0;
  try {
    const { data: annonce } = await admin
      .from("annonces")
      .select("titre, message, lien")
      .eq("id", annonceId)
      .maybeSingle();
    if (!annonce) return;

    const contenu: ContenuPush = {
      title: annonce.titre as string,
      body: annonce.message as string,
      url: annonce.lien as string,
    };

    let apres: string | null = null;
    for (;;) {
      const { data, error } = await admin.rpc("destinataires_annonce", {
        p_annonce: annonceId,
        p_apres: apres,
        p_limite: PAGE,
      });
      if (error) throw error;

      const page = (data ?? []) as Appareil[];
      if (!page.length) break;

      joints += await pousser(page, contenu);
      apres = page[page.length - 1].id;
      if (page.length < PAGE) break;
    }
  } catch (error) {
    console.error("Annonce interrompue :", error);
  } finally {
    await admin.rpc("enregistrer_envoi_annonce", { p_annonce: annonceId, p_joints: joints });
  }
}
