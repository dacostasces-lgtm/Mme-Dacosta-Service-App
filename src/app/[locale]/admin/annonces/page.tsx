import { requireUser } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { isPushConfigured } from "@/lib/push/envoi";
import { FormulaireAnnonce, type Audiences } from "@/components/features/communication/FormulaireAnnonce";
import {
  EnTeteAdmin,
  formatMoment,
  MigrationManquante,
} from "@/components/features/communication/EnTeteAdmin";

type Annonce = {
  id: string;
  cible: "tous" | "candidats" | "employeurs";
  titre: string;
  message: string;
  lien: string;
  cree_le: string;
  appareils_vises: number;
  appareils_joints: number | null;
  envoyee_le: string | null;
};

const NOM_CIBLE = { tous: "Tout le monde", candidats: "Candidats", employeurs: "Employeurs" } as const;

export default async function AnnoncesPage() {
  await requireUser({ role: "admin" });
  const supabase = await createClient();

  const [audiences, historique] = await Promise.all([
    supabase.rpc("annonce_audiences"),
    supabase
      .from("annonces")
      .select("id, cible, titre, message, lien, cree_le, appareils_vises, appareils_joints, envoyee_le")
      .order("cree_le", { ascending: false })
      .limit(30),
  ]);

  const erreur = audiences.error ?? historique.error;
  const compte = ((audiences.data as Audiences[] | null)?.[0] ?? {
    tous: 0,
    candidats: 0,
    employeurs: 0,
  }) as Audiences;
  const annonces = (historique.data ?? []) as Annonce[];

  return (
    <div className="flex-1 bg-surface bg-grain">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <EnTeteAdmin titre="Annonce à un groupe">
          Une notification sur le téléphone de tous ceux qui ont activé les notifications. Le
          chiffre de chaque carte est le nombre d&apos;appareils joignables à cet instant.
        </EnTeteAdmin>

        {!isPushConfigured() && (
          <p className="mb-6 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
            Les clés VAPID ne sont pas configurées sur ce déploiement : les annonces sont
            enregistrées, mais aucune notification ne part.
          </p>
        )}

        {erreur ? (
          <MigrationManquante message={erreur.message} />
        ) : (
          <>
            <div className="bg-card border border-border rounded-3xl p-6 shadow-soft mb-10">
              <FormulaireAnnonce audiences={compte} />
            </div>

            <h2 className="text-xl font-semibold mb-4">Déjà envoyées</h2>
            {annonces.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucune annonce pour l&apos;instant.</p>
            ) : (
              <ul aria-label="Historique des annonces" className="space-y-3">
                {annonces.map((annonce) => (
                  <li key={annonce.id} className="bg-card border border-border rounded-2xl p-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground mb-1">
                      <span>{formatMoment(annonce.cree_le)}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5">{NOM_CIBLE[annonce.cible]}</span>
                      <span>
                        {annonce.appareils_vises} visé{annonce.appareils_vises > 1 ? "s" : ""} ·{" "}
                        {annonce.envoyee_le === null
                          ? "envoi en cours"
                          : `${annonce.appareils_joints ?? 0} joint${(annonce.appareils_joints ?? 0) > 1 ? "s" : ""}`}
                      </span>
                    </div>
                    <p className="font-semibold">{annonce.titre}</p>
                    <p className="text-sm text-muted-foreground">{annonce.message}</p>
                    <p className="text-xs text-muted-foreground/70 font-mono mt-1">{annonce.lien}</p>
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
