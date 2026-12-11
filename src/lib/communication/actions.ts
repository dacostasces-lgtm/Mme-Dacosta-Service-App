"use server";

import { after } from "next/server";
import * as z from "zod";
import { requireUser } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { diffuserAnnonce, pousserAuCompte } from "@/lib/push/envoi";
import { remettreMessageDirect } from "@/lib/communication/remise";
import { DEFAULT_LOCALE } from "@/lib/site";

/**
 * Actions du centre de communication.
 *
 * Chacune revérifie le rôle — une action serveur est un point d'entrée public,
 * qu'un bouton absent n'empêche pas d'appeler — puis délègue l'écriture à une
 * fonction SQL, qui vérifie une seconde fois. Les envois partent dans
 * `after()` : l'écran rend la main dès l'enregistrement, sans attendre que des
 * centaines de téléphones aient répondu.
 *
 * Pas de `revalidatePath`, pour la raison donnée dans src/lib/admin/actions.ts :
 * il retient la réponse. Les formulaires rafraîchissent la page eux-mêmes.
 */

export type EtatAction = { ok?: boolean; error?: string };

/** Traduit les refus de la base en phrases. Le détail technique reste dans les
 *  journaux : il n'aide pas la personne devant l'écran. */
function messageErreur(error: { code?: string; message: string }) {
  if (error.code === "MD429") return error.message;
  if (error.code === "23514") {
    return "Le lien doit être une page de ce site, par exemple /fr/offres.";
  }
  if (error.code === "42501") return "Réservé à l'administration.";
  if (error.code === "P0002") return error.message;
  console.error("Centre de communication :", error);
  return "Enregistrement impossible pour le moment.";
}

const lienSchema = z
  .string()
  .trim()
  .max(300)
  // Même règle que la contrainte en base, pour un message clair avant l'aller-
  // retour ; la base reste juge.
  .refine((lien) => lien === "" || /^\/([^/\\]\S*)?$/.test(lien), {
    message: "Le lien doit être une page de ce site, par exemple /fr/offres.",
  });

// ---------------------------------------------------------------------------
// Annonces
// ---------------------------------------------------------------------------

const annonceSchema = z.object({
  cible: z.enum(["tous", "candidats", "employeurs"]),
  titre: z.string().trim().min(1, "Écrivez un titre.").max(60, "60 caractères au plus."),
  message: z.string().trim().min(1, "Écrivez un message.").max(160, "160 caractères au plus."),
  lien: lienSchema,
});

export async function creerAnnonce(_precedent: EtatAction, formData: FormData): Promise<EtatAction> {
  await requireUser({ role: "admin" });

  const saisie = annonceSchema.safeParse({
    cible: formData.get("cible"),
    titre: formData.get("titre"),
    message: formData.get("message"),
    lien: formData.get("lien") ?? "",
  });
  if (!saisie.success) return { error: saisie.error.issues[0]?.message ?? "Saisie invalide." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("creer_annonce", {
    p_cible: saisie.data.cible,
    p_titre: saisie.data.titre,
    p_message: saisie.data.message,
    p_lien: saisie.data.lien || `/${DEFAULT_LOCALE}`,
  });
  if (error) return { error: messageErreur(error) };

  const id = (data as { id: string }).id;
  after(() => diffuserAnnonce(id));
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Message à une personne
// ---------------------------------------------------------------------------

const messageSchema = z.object({
  profil: z.string().uuid("Choisissez une personne."),
  corps: z.string().trim().min(1, "Écrivez un message.").max(500, "500 caractères au plus."),
  lien: lienSchema,
});

export async function envoyerMessageDirect(
  _precedent: EtatAction,
  formData: FormData
): Promise<EtatAction> {
  await requireUser({ role: "admin" });

  const saisie = messageSchema.safeParse({
    profil: formData.get("profil"),
    corps: formData.get("corps"),
    lien: formData.get("lien") ?? "",
  });
  if (!saisie.success) return { error: saisie.error.issues[0]?.message ?? "Saisie invalide." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("envoyer_message_direct", {
    p_profil: saisie.data.profil,
    p_corps: saisie.data.corps,
    p_lien: saisie.data.lien || null,
  });
  if (error) return { error: messageErreur(error) };

  const id = (data as { id: string }).id;
  after(() => remettreMessageDirect(id));
  return { ok: true };
}

export async function reglerRelances(actif: boolean): Promise<EtatAction> {
  await requireUser({ role: "admin" });

  const supabase = await createClient();
  const { error } = await supabase.rpc("regler_relances", { p_actif: actif });
  return error ? { error: messageErreur(error) } : { ok: true };
}

// ---------------------------------------------------------------------------
// Assistance
// ---------------------------------------------------------------------------

const reponseSchema = z.object({
  fil: z.string().uuid(),
  corps: z.string().trim().min(1, "Écrivez une réponse.").max(2000, "2000 caractères au plus."),
});

export async function repondreAssistance(
  _precedent: EtatAction,
  formData: FormData
): Promise<EtatAction> {
  await requireUser({ role: "admin" });

  const saisie = reponseSchema.safeParse({ fil: formData.get("fil"), corps: formData.get("corps") });
  if (!saisie.success) return { error: saisie.error.issues[0]?.message ?? "Saisie invalide." };

  const supabase = await createClient();
  const { data: userId, error } = await supabase.rpc("assistance_repondre", {
    p_fil: saisie.data.fil,
    p_corps: saisie.data.corps,
  });
  if (error) return { error: messageErreur(error) };

  // Le lien ouvre la bulle d'emblée : la notification n'a de sens que si elle
  // mène à la réponse, pas à la page d'accueil où il faudrait la chercher.
  if (typeof userId === "string") {
    after(() =>
      pousserAuCompte(userId, {
        title: "Vous avez une réponse",
        body: "L'équipe Madame Dacosta a répondu à votre message.",
        url: `/${DEFAULT_LOCALE}?assistance=1`,
      })
    );
  }
  return { ok: true };
}

export async function changerStatutAssistance(
  fil: string,
  statut: "ouvert" | "clos"
): Promise<EtatAction> {
  await requireUser({ role: "admin" });
  if (!z.string().uuid().safeParse(fil).success) return { error: "Conversation introuvable." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("assistance_changer_statut", { p_fil: fil, p_statut: statut });
  return error ? { error: messageErreur(error) } : { ok: true };
}

export async function marquerFilLu(fil: string): Promise<EtatAction> {
  await requireUser({ role: "admin" });
  if (!z.string().uuid().safeParse(fil).success) return { error: "Conversation introuvable." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("assistance_admin_marquer_lu", { p_fil: fil });
  return error ? { error: messageErreur(error) } : { ok: true };
}
