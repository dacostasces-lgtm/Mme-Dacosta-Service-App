import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { pousserAuCompte } from "@/lib/push/envoi";
import { notifyTeamMessage } from "@/lib/email/send";
import { sendText } from "@/lib/otp/infobip";
import { consumeSmsBudget } from "@/lib/rate-limit-durable";
import { absoluteUrl, DEFAULT_LOCALE } from "@/lib/site";

/**
 * Remet un message direct par les canaux qu'on connaît de la personne.
 *
 * Le bandeau, lui, ne dépend de rien : le message est en base, il s'affichera
 * à la prochaine visite. Ce qui suit ne sert qu'à faire revenir la personne.
 *
 * Notification et email partent tous deux quand ils sont possibles — ils ne
 * coûtent rien. Le SMS, payé à l'unité et pris sur le même crédit que les
 * codes d'inscription, ne part qu'en dernier recours : quand ni l'un ni
 * l'autre n'a pu joindre la personne.
 */
export async function remettreMessageDirect(messageId: string) {
  const admin = createAdminClient();
  if (!admin) return;

  let push = 0;
  let email = false;
  let sms = false;

  try {
    const { data: message } = await admin
      .from("messages_directs")
      .select("corps, lien, profile_id, profil:profiles!messages_directs_profile_id_fkey(user_id, phone, deleted_at)")
      .eq("id", messageId)
      .maybeSingle();
    if (!message) return;

    const profil = message.profil as unknown as {
      user_id: string;
      phone: string | null;
      deleted_at: string | null;
    };
    if (profil.deleted_at) return;

    const lien = (message.lien as string | null) ?? `/${DEFAULT_LOCALE}`;
    const corps = message.corps as string;

    push = await pousserAuCompte(profil.user_id, {
      title: "Message de l'équipe",
      // Le texte d'une notification est tronqué par le téléphone bien avant
      // 160 caractères ; le message complet est dans le bandeau.
      body: corps.length > 160 ? `${corps.slice(0, 157)}…` : corps,
      url: lien,
    });

    email = await notifyTeamMessage({
      profileId: message.profile_id as string,
      body: corps,
      url: absoluteUrl(lien),
    });

    if (!push && !email && profil.phone) {
      const budget = await consumeSmsBudget();
      if (budget.ok) {
        // Un SMS ne porte pas de lien cliquable fiable sur tous les
        // téléphones : l'adresse complète, en clair, à la fin.
        sms = await sendText(
          profil.phone,
          `Madame Dacosta Services : ${corps.slice(0, 300)} ${absoluteUrl(lien)}`
        );
      }
    }
  } catch (error) {
    console.error("Message direct non remis :", error);
  } finally {
    await admin.rpc("enregistrer_remise_message", {
      p_message: messageId,
      p_push: push,
      p_email: email,
      p_sms: sms,
    });
  }
}
