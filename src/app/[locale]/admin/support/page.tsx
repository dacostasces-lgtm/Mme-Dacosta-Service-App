import { requireUser } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { Link } from "@/i18n/routing";
import { ReponseAssistance } from "@/components/features/communication/ReponseAssistance";
import {
  EnTeteAdmin,
  formatMoment,
  MigrationManquante,
} from "@/components/features/communication/EnTeteAdmin";

type Fil = {
  id: string;
  statut: "ouvert" | "clos";
  dernier_message_le: string;
  profil: { full_name: string; role: string } | null;
};

type Message = {
  id: string;
  de_l_administration: boolean;
  corps: string;
  cree_le: string;
  lu_le: string | null;
};

export default async function SupportPage({
  searchParams,
}: {
  searchParams: Promise<{ fil?: string }>;
}) {
  await requireUser({ role: "admin" });
  const { fil: filDemande } = await searchParams;
  const supabase = await createClient();

  const [fils, nonLus] = await Promise.all([
    supabase
      .from("assistance_fils")
      .select("id, statut, dernier_message_le, profil:profiles(full_name, role)")
      // Les conversations ouvertes d'abord : ce sont celles qui attendent.
      .order("statut", { ascending: false })
      .order("dernier_message_le", { ascending: false })
      .limit(100),
    supabase
      .from("assistance_messages")
      .select("fil_id")
      .eq("de_l_administration", false)
      .is("lu_le", null),
  ]);

  const erreur = fils.error ?? nonLus.error;
  const liste = (fils.data ?? []) as unknown as Fil[];
  const parFil = new Map<string, number>();
  for (const ligne of nonLus.data ?? []) {
    parFil.set(ligne.fil_id as string, (parFil.get(ligne.fil_id as string) ?? 0) + 1);
  }

  const courant = liste.find((f) => f.id === filDemande) ?? liste[0] ?? null;
  const messages = courant
    ? (((
        await supabase
          .from("assistance_messages")
          .select("id, de_l_administration, corps, cree_le, lu_le")
          .eq("fil_id", courant.id)
          .order("cree_le", { ascending: true })
          .limit(300)
      ).data ?? []) as Message[])
    : [];

  return (
    <div className="flex-1 bg-surface bg-grain">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <EnTeteAdmin titre="Assistance">
          Les questions posées depuis la bulle du site. La personne écrit, l&apos;équipe répond ;
          votre réponse lui est notifiée et s&apos;ouvre dans sa bulle.
        </EnTeteAdmin>

        {erreur ? (
          <MigrationManquante message={erreur.message} />
        ) : liste.length === 0 ? (
          <div className="bg-card border border-border rounded-3xl p-10 text-center shadow-soft">
            <p className="font-medium">Aucune question pour l&apos;instant.</p>
          </div>
        ) : (
          <div className="grid gap-6 md:grid-cols-[18rem_1fr]">
            <nav aria-label="File d'attente" className="bg-card border border-border rounded-3xl p-2 h-fit">
              <ul className="space-y-1">
                {liste.map((fil) => {
                  const nonLu = parFil.get(fil.id) ?? 0;
                  return (
                    <li key={fil.id}>
                      <Link
                        href={`/admin/support?fil=${fil.id}`}
                        aria-current={fil.id === courant?.id ? "page" : undefined}
                        className="flex items-center gap-3 rounded-2xl px-3 py-2.5 hover:bg-muted aria-[current=page]:bg-primary/10"
                      >
                        <span className="flex-1 min-w-0">
                          <span className="block truncate font-medium">
                            {fil.profil?.full_name ?? "Compte supprimé"}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {fil.statut === "clos" ? "Clos · " : ""}
                            {formatMoment(fil.dernier_message_le)}
                          </span>
                        </span>
                        {nonLu > 0 && (
                          <span
                            aria-label={`${nonLu} non lu${nonLu > 1 ? "s" : ""}`}
                            className="min-w-5 h-5 px-1 rounded-full bg-destructive text-white text-xs font-semibold flex items-center justify-center"
                          >
                            {nonLu}
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>

            {courant && (
              <section aria-label="Conversation" className="bg-card border border-border rounded-3xl p-5 shadow-soft">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
                  <h2 className="text-lg font-semibold">{courant.profil?.full_name ?? "Compte supprimé"}</h2>
                  <span className="text-xs text-muted-foreground">
                    {courant.profil?.role === "employer" ? "Employeur" : "Candidat"} ·{" "}
                    {courant.statut === "ouvert" ? "ouvert" : "clos"}
                  </span>
                </div>
                <div className="space-y-2 mb-5 max-h-[28rem] overflow-y-auto text-sm">
                  {messages.map((message) => (
                    <div
                      key={message.id}
                      className={`max-w-[80%] rounded-2xl px-3 py-2 ${
                        message.de_l_administration
                          ? "ml-auto bg-primary text-primary-foreground"
                          : "bg-muted"
                      }`}
                    >
                      <p className="whitespace-pre-wrap break-words">{message.corps}</p>
                      <p className="mt-1 text-[11px] opacity-70">
                        {message.de_l_administration ? "Équipe · " : ""}
                        {formatMoment(message.cree_le)}
                      </p>
                    </div>
                  ))}
                </div>
                <ReponseAssistance
                  key={courant.id}
                  fil={courant.id}
                  statut={courant.statut}
                  nonLus={parFil.get(courant.id) ?? 0}
                />
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
