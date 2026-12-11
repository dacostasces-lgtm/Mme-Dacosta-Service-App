import { requireUser } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import {
  FormulaireMessageDirect,
  type Personne,
} from "@/components/features/communication/FormulaireMessageDirect";
import { InterrupteurRelances } from "@/components/features/communication/InterrupteurRelances";
import {
  EnTeteAdmin,
  formatMoment,
  MigrationManquante,
} from "@/components/features/communication/EnTeteAdmin";

type MessageEnvoye = {
  id: string;
  corps: string;
  origine: "manuel" | "relance";
  cree_le: string;
  push_joints: number | null;
  email_envoye: boolean | null;
  sms_envoye: boolean | null;
  remis_le: string | null;
  profil: { full_name: string } | null;
  ferme: { ferme_le: string } | null;
};

type Relance = {
  profile_id: string;
  motif: "inscription" | "offre" | "profil";
  envoyee_le: string;
  profil: { full_name: string } | null;
};

const MOTIF = {
  inscription: "rôle jamais choisi",
  offre: "employeur sans offre",
  profil: "candidat sans pièce",
} as const;

/** « notification (2) · email » : ce que la remise a réellement obtenu. */
function canaux(message: MessageEnvoye) {
  if (!message.remis_le) return "remise en cours";
  const liste = [
    message.push_joints ? `notification (${message.push_joints})` : null,
    message.email_envoye ? "email" : null,
    message.sms_envoye ? "SMS" : null,
  ].filter(Boolean);
  return liste.length ? liste.join(" · ") : "bandeau seulement";
}

export default async function MessageDirectPage() {
  await requireUser({ role: "admin" });
  const supabase = await createClient();

  const [personnes, envoyes, reglage, relances] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, role")
      .neq("role", "admin")
      .is("deleted_at", null)
      .order("full_name")
      .limit(2000),
    supabase
      .from("messages_directs")
      .select(
        "id, corps, origine, cree_le, push_joints, email_envoye, sms_envoye, remis_le, profil:profiles!messages_directs_profile_id_fkey(full_name), ferme:messages_directs_fermes(ferme_le)"
      )
      .order("cree_le", { ascending: false })
      .limit(30),
    supabase.from("relances_reglage").select("actif").maybeSingle(),
    supabase
      .from("relances_envoyees")
      .select("profile_id, motif, envoyee_le, profil:profiles(full_name)")
      .order("envoyee_le", { ascending: false })
      .limit(20),
  ]);

  const erreur = envoyes.error ?? reglage.error ?? relances.error;
  const liste: Personne[] = (personnes.data ?? []).map((p) => ({
    id: p.id as string,
    nom: p.full_name as string,
    role: p.role as Personne["role"],
  }));
  const messages = (envoyes.data ?? []) as unknown as MessageEnvoye[];
  const traces = (relances.data ?? []) as unknown as Relance[];

  return (
    <div className="flex-1 bg-surface bg-grain">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <EnTeteAdmin titre="Message à une personne">
          Le message s&apos;affiche sur le site à sa prochaine visite, en bandeau qu&apos;elle peut
          refermer — même si elle n&apos;a jamais autorisé les notifications. Il part en plus par
          notification et par email quand c&apos;est possible, et par SMS en dernier recours.
        </EnTeteAdmin>

        {erreur ? (
          <MigrationManquante message={erreur.message} />
        ) : (
          <>
            <div className="bg-card border border-border rounded-3xl p-6 shadow-soft mb-10">
              <FormulaireMessageDirect personnes={liste} />
            </div>

            <section aria-label="Relance automatique" className="bg-card border border-border rounded-3xl p-6 shadow-soft mb-10">
              <div className="flex flex-wrap items-start justify-between gap-4 mb-3">
                <div className="max-w-xl">
                  <h2 className="text-xl font-semibold mb-1">Relance automatique</h2>
                  <p className="text-sm text-muted-foreground">
                    Chaque matin, un message aux comptes restés bloqués 24 heures après leur
                    inscription : rôle jamais choisi, employeur sans offre, candidat sans pièce
                    d&apos;identité. Une seule fois par personne, jamais deux.
                  </p>
                </div>
                <InterrupteurRelances actif={reglage.data?.actif ?? true} />
              </div>
              {traces.length === 0 ? (
                <p className="text-sm text-muted-foreground">Aucune relance envoyée pour l&apos;instant.</p>
              ) : (
                <ul className="divide-y divide-border text-sm">
                  {traces.map((trace) => (
                    <li key={trace.profile_id} className="py-2 flex flex-wrap justify-between gap-2">
                      <span>{trace.profil?.full_name ?? "Compte supprimé"}</span>
                      <span className="text-muted-foreground">
                        {MOTIF[trace.motif]} · {formatMoment(trace.envoyee_le)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <h2 className="text-xl font-semibold mb-4">Derniers messages</h2>
            {messages.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucun message pour l&apos;instant.</p>
            ) : (
              <ul aria-label="Derniers messages" className="space-y-3">
                {messages.map((message) => (
                  <li key={message.id} className="bg-card border border-border rounded-2xl p-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground mb-1">
                      <span className="font-medium text-foreground">
                        {message.profil?.full_name ?? "Compte supprimé"}
                      </span>
                      <span>{formatMoment(message.cree_le)}</span>
                      {message.origine === "relance" && (
                        <span className="rounded-full bg-muted px-2 py-0.5">relance</span>
                      )}
                      <span>{canaux(message)}</span>
                      <span>
                        {message.ferme ? `refermé le ${formatMoment(message.ferme.ferme_le)}` : "pas encore refermé"}
                      </span>
                    </div>
                    <p className="text-sm whitespace-pre-wrap">{message.corps}</p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
