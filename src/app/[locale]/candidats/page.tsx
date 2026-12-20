import { SearchX } from "lucide-react";
import { SearchFilters } from "@/components/features/search/SearchFilters";
import { ProfileCard } from "@/components/features/search/ProfileCard";
import { PageHeader } from "@/components/shared/PageHeader";
import { availabilityLabel } from "@/lib/candidates/availability";
import { formatHours, formatWorkDays, isWorkDay, sortWorkDays } from "@/lib/jobs/schedule";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { isMetier, metierSearchTerm } from "@/lib/jobs/metiers";
import banniere from "@/assets/images/banniere-candidats.webp";

type Candidate = {
  id: string;
  full_name: string;
  avatar_url: string | null;
  is_premium: boolean;
  neighborhood: string | null;
  city: string | null;
  job_title: string | null;
  availability: string | null;
  distance_km: number | null;
  rating: number | string | null;
  work_days: string[] | null;
  start_time: string | null;
  end_time: string | null;
  live_in: boolean | null;
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Shown instead of a 500 when a deploy is missing its Supabase credentials. */
const MISCONFIGURED =
  "Service temporairement indisponible : la connexion à la base de données n'est pas configurée sur ce déploiement.";

function toNumber(value: string | undefined) {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export default async function CandidatesPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    metier?: string;
    rayon?: string;
    dispo?: string;
    lat?: string;
    lng?: string;
    jours?: string | string[];
    debut?: string;
    fin?: string;
    loge?: string;
  }>;
}) {
  const params = await searchParams;
  // Tapés à la main autant que soumis : ce qui ne se lit pas est ignoré.
  const jours = sortWorkDays(([] as string[]).concat(params.jours ?? []).filter(isWorkDay));
  const debut = params.debut && TIME.test(params.debut) ? params.debut : "";
  const fin = params.fin && TIME.test(params.fin) ? params.fin : "";
  const loge = params.loge === "oui";
  const metier = isMetier(params.metier) ? params.metier : "";
  const metierTerm = metier ? metierSearchTerm(metier) : "";
  const q = params.q?.trim() ?? "";

  // Only validated profiles come back: search_candidates runs as SECURITY
  // INVOKER, so the RLS policy on `profiles` filters the rows, not this page.
  const { data, error } = isSupabaseConfigured()
    ? await (
        await createClient()
      ).rpc("search_candidates", {
        origin_lat: toNumber(params.lat) ?? null,
        origin_lng: toNumber(params.lng) ?? null,
        max_km: toNumber(params.rayon) ?? null,
        // Un seul texte cherché côté base : le métier quand rien n'est tapé,
        // sinon la saisie, et le métier filtré ensuite sur l'intitulé.
        search: q || metierTerm || null,
        availability_filter: params.dispo ?? null,
        days_filter: jours.length ? jours : null,
        start_filter: debut || null,
        end_filter: fin || null,
        live_in_filter: loge || null,
      })
    : { data: null, error: { message: MISCONFIGURED } };

  const candidates = ((data ?? []) as Candidate[]).filter(
    (candidate) =>
      !q ||
      !metierTerm ||
      (candidate.job_title ?? "").toLocaleLowerCase("fr").includes(metierTerm.toLocaleLowerCase("fr"))
  );

  return (
    <>
      <PageHeader
        eyebrow="Recherche"
        title="Trouvez la personne qu'il vous faut."
        description="Chaque profil affiché a passé la vérification de dossier. Filtrez par métier, disponibilité et distance depuis chez vous."
        image={banniere}
      />

      <div className="bg-surface bg-grain py-10 sm:py-14 flex-1">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col md:flex-row gap-8">
          <aside className="w-full md:w-1/3 lg:w-1/4 md:sticky md:top-24 md:self-start">
            <SearchFilters
              values={{
                q: params.q ?? "",
                metier,
                rayon: params.rayon ?? "",
                dispo: params.dispo ?? "",
                lat: params.lat,
                lng: params.lng,
                jours,
                debut,
                fin,
                loge,
              }}
            />
          </aside>

          <main className="w-full md:w-2/3 lg:w-3/4">
            <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-xl font-bold">
                {candidates.length} candidat{candidates.length > 1 ? "s" : ""} disponible
                {candidates.length > 1 ? "s" : ""}
              </h2>
              <p className="text-sm text-muted-foreground">
                Profils premium en premier, puis les plus proches.
              </p>
            </div>

            {error && (
              <p className="text-sm text-destructive bg-destructive/10 rounded-lg p-3 mb-6">
                Erreur de chargement : {error.message}
              </p>
            )}

            {!error && candidates.length === 0 ? (
              <div className="bg-card border border-border rounded-3xl p-12 text-center shadow-soft">
                <span className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-accent text-primary">
                  <SearchX className="h-6 w-6" />
                </span>
                <p className="font-bold text-lg mb-1">Aucun candidat ne correspond.</p>
                <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                  Élargissez le rayon ou effacez les filtres. Les nouveaux profils apparaissent
                  ici une fois leur dossier vérifié.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                {candidates.map((candidate) => (
                  <ProfileCard
                    key={candidate.id}
                    id={candidate.id}
                    name={candidate.full_name}
                    jobTitle={candidate.job_title ?? "Profil en cours de complétion"}
                    neighborhood={
                      [candidate.neighborhood, candidate.city].filter(Boolean).join(", ") ||
                      "Localisation non précisée"
                    }
                    distance={candidate.distance_km ?? undefined}
                    rating={Number(candidate.rating ?? 0)}
                    isPremium={candidate.is_premium}
                    availability={
                      availabilityLabel(candidate.availability)
                    }
                    schedule={[
                      formatWorkDays(candidate.work_days),
                      formatHours(candidate.start_time, candidate.end_time),
                      candidate.live_in ? "Dort sur place" : null,
                    ].filter((item): item is string => Boolean(item))}
                    avatarUrl={candidate.avatar_url ?? undefined}
                  />
                ))}
              </div>
            )}
          </main>
        </div>
        </div>
      </div>
    </>
  );
}
