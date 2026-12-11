import { ActiverNotifications } from "@/components/features/communication/ActiverNotifications";
import { MessageSquare, Send, Star, ShieldCheck, Clock, Briefcase, UserPen, Ban } from "lucide-react";
import { MyApplications, type MyApplicationRow } from "@/components/features/jobs/MyApplications";
import { Link } from "@/i18n/routing";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { isOtpConfigured } from "@/lib/otp/infobip";
import { COMPANY } from "@/lib/legal/company";
import {
  BookingList,
  type BookingRow,
  type MyReviews,
} from "@/components/features/booking/BookingList";
import {
  UnlockedContacts,
  type UnlockedContact,
} from "@/components/features/contact/UnlockedContacts";

function StatCard({
  icon,
  value,
  label,
  tone = "primary",
}: {
  icon: React.ReactNode;
  value: number | string;
  label: string;
  tone?: "primary" | "secondary";
}) {
  return (
    <div className="bg-card p-6 rounded-3xl border border-border shadow-soft flex items-center gap-4">
      <div
        className={`h-12 w-12 rounded-xl flex items-center justify-center ${
          tone === "primary" ? "bg-primary/10 text-primary" : "bg-secondary/10 text-secondary"
        }`}
      >
        {icon}
      </div>
      <div>
        <p className="text-2xl font-bold">{value}</p>
        <p className="text-sm text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

export default async function CandidateDashboard() {
  const user = await requireUser({ role: "candidate" });
  const supabase = await createClient();

  // RLS scopes these to the candidate: their own applications, their own inbox.
  const [applications, unread, reviews, profile, bookings, unlocked, avisLaisses] = await Promise.all([
    // Ses candidatures et leur étape. La RLS limite aux siennes ; le titre
    // d'une offre fermée ou échue revient vide, la jointure étant filtrée.
    supabase
      .from("applications")
      .select("id, status, applied_at, job_id, jobs(title)", { count: "exact" })
      .order("applied_at", { ascending: false })
      .limit(30),
    supabase
      .from("messages")
      .select("id", { count: "exact", head: true })
      .eq("receiver_id", user.profileId ?? "")
      .eq("is_read", false),
    supabase.from("reviews").select("rating").eq("reviewee_id", user.profileId ?? ""),
    supabase
      .from("profiles")
      .select("is_validated")
      .eq("id", user.profileId ?? "")
      .maybeSingle(),
    // Visibles des deux côtés par la policy « Bookings are visible to both
    // parties » : une simple lecture suffit, chacun ne voit que les siennes.
    supabase
      .from("bookings")
      .select(
        "id, status, amount, currency, contract_type, start_date, address, payment_declared_at, created_at, " +
          "contrepartie:profiles!bookings_employer_id_fkey(id, full_name)"
      )
      .eq("candidate_id", user.profileId ?? "")
      .order("created_at", { ascending: false })
      .limit(20),
    // Vide (et sans erreur affichée) tant que la migration n'est pas passée.
    supabase.rpc("my_unlocked_contacts"),
    // Les avis que cette candidate a laissés, sur `reviewer_id` : `reviews`
    // juste au-dessus porte l'inverse, ceux qu'elle a reçus.
    supabase
      .from("reviews")
      .select("reviewee_id, rating, comment")
      .eq("reviewer_id", user.profileId ?? ""),
  ]);

  const mesAvis: MyReviews = Object.fromEntries(
    ((avisLaisses.data ?? []) as { reviewee_id: string; rating: number; comment: string | null }[])
      .map((avis) => [avis.reviewee_id, { rating: avis.rating, comment: avis.comment }])
  );

  const ratings = (reviews.data ?? []) as { rating: number }[];
  const averageRating =
    ratings.length > 0
      ? (ratings.reduce((total, review) => total + review.rating, 0) / ratings.length).toFixed(1)
      : "—";

  const published = profile.data?.is_validated ?? false;
  // Toutes les cases de src/lib/profile/completeness.ts, lues par le DAL : la
  // même règle que celle qui bloque l'enregistrement, la candidature et le
  // déblocage d'un numéro.
  const profileComplete = user.missingProfileFields.length === 0;
  // La modération ne voit une inscription qu'une fois terminée : profil
  // complet et numéro confirmé par SMS. Avant, dire « vous n'avez rien à
  // faire » laissait attendre quelqu'un qui n'arriverait jamais dans la file.
  // Sans envoi de SMS configuré, /verification renvoie ici : ne pas la proposer.
  const phoneUnconfirmed = isOtpConfigured() && user.hasPhone && !user.phoneVerifiedAt;
  const readyForReview = profileComplete && !phoneUnconfirmed;

  return (
    <div className="flex-1 bg-surface bg-grain">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <h1 className="text-3xl font-bold mb-1">Mon Espace Candidat</h1>
        <p className="text-muted-foreground mb-8">Bonjour {user.fullName}</p>

        <ActiverNotifications />

        {/* Profile status replaces the old "profile views" tile: nothing in the
            schema records views, and inventing a number would be misleading. */}
        {user.rejection ? (
          // Refusé par la modération : le dire, avec le motif s'il y en a un,
          // plutôt que de laisser croire à une vérification en cours.
          <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6 mb-6 flex items-start gap-4">
            <Ban className="h-6 w-6 text-destructive shrink-0" />
            <div>
              <p className="font-semibold">Votre profil n&apos;a pas été retenu par notre équipe</p>
              {user.rejection.reason && (
                <p className="text-sm mt-1">
                  Motif : <span className="font-medium">{user.rejection.reason}</span>
                </p>
              )}
              <p className="text-sm text-muted-foreground mt-1">
                Il n&apos;apparaît pas dans la recherche, et vous ne pouvez pas postuler pour le
                moment. Corrigez ce qui est indiqué dans{" "}
                <Link href="/profil" className="font-medium text-primary hover:underline">
                  votre profil
                </Link>
                , puis écrivez-nous :{" "}
                <a
                  href={`https://wa.me/${COMPANY.whatsapp}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-primary hover:underline"
                >
                  WhatsApp {COMPANY.phone}
                </a>
                .
              </p>
            </div>
          </div>
        ) : (
          <div
            className={`rounded-2xl border p-6 mb-6 flex items-start gap-4 ${
              published ? "bg-card border-border" : "bg-secondary/10 border-secondary/40"
            }`}
          >
            {published ? (
              <ShieldCheck className="h-6 w-6 text-green-500 shrink-0" />
            ) : (
              <Clock className="h-6 w-6 text-secondary shrink-0" />
            )}
            <div>
              <p className="font-semibold">
                {published
                  ? "Votre profil est en ligne"
                  : readyForReview
                    ? "Votre profil est en cours de vérification"
                    : profileComplete
                      ? "Votre numéro reste à confirmer"
                      : "Votre profil n'est pas encore envoyé à notre équipe"}
              </p>
              <p className="text-sm text-muted-foreground">
                {published
                  ? "Les employeurs peuvent vous trouver dans la recherche par proximité."
                  : readyForReview
                    ? "Notre équipe le vérifie. Une fois publié, il apparaîtra dans la recherche, et vous pourrez postuler et obtenir le numéro des employeurs. Vous n'avez rien à faire, nous vous préviendrons."
                    : profileComplete
                      ? // Le SMS n'est pas passé : la modération voit ce profil dans
                        // « Numéro à confirmer par appel », comme l'inscription l'a promis.
                        "Notre équipe va vous appeler pour le confirmer, puis vérifiera votre profil. Si vous recevez nos SMS, vous pouvez aussi le confirmer tout de suite :"
                      : "Notre équipe ne l'examinera qu'une fois ces étapes terminées :"}
              </p>
              {!published && !readyForReview && (
                <ul className="mt-2 space-y-1 text-sm">
                  {!profileComplete && (
                    <li>
                      •{" "}
                      <Link href="/profil" className="font-medium text-primary hover:underline">
                        Remplir toutes les cases de mon profil
                      </Link>
                    </li>
                  )}
                  {phoneUnconfirmed && (
                    <li>
                      •{" "}
                      <Link href="/verification" className="font-medium text-primary hover:underline">
                        Confirmer mon numéro par SMS
                      </Link>
                    </li>
                  )}
                </ul>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
          <StatCard icon={<Send className="h-6 w-6" />} value={applications.count ?? 0} label="Candidatures envoyées" />
          <StatCard
            icon={<MessageSquare className="h-6 w-6" />}
            value={unread.count ?? 0}
            label="Messages non lus"
            tone="secondary"
          />
          <StatCard
            icon={<Star className="h-6 w-6" />}
            value={averageRating}
            label={ratings.length > 0 ? `Note moyenne (${ratings.length} avis)` : "Pas encore d'avis"}
            tone="secondary"
          />
        </div>

        <div
          className={`rounded-3xl border p-6 sm:p-7 mb-6 ${
            profileComplete ? "bg-card border-border shadow-soft" : "bg-primary/5 border-primary/30"
          }`}
        >
          <h2 className="font-semibold mb-2 flex items-center gap-2">
            <UserPen className="h-5 w-5 text-primary" />
            {profileComplete ? "Mon profil" : "Complétez votre profil"}
          </h2>
          <p className="text-sm text-muted-foreground mb-4">
            {profileComplete
              ? "Métier, compétences, disponibilités : tenez vos informations à jour."
              : `Tant que votre profil n'est pas complet, vous ne pouvez ni postuler ni obtenir le numéro des employeurs. Il manque : ${user.missingProfileFields.join(", ")}.`}
          </p>
          <Link
            href="/profil"
            className={buttonVariants({
              variant: profileComplete ? "outline" : "default",
              className: "rounded-full gap-2",
            })}
          >
            <UserPen className="h-4 w-4" />
            {profileComplete ? "Modifier mon profil" : "Remplir mon profil"}
          </Link>
        </div>

        <div className="bg-card rounded-3xl border border-border shadow-soft p-6 sm:p-7">
          <h2 className="font-semibold mb-2">Trouvez votre prochain emploi</h2>
          <p className="text-sm text-muted-foreground mb-4">
            Consultez les offres publiées par les familles et employeurs près de chez vous.
          </p>
          <Link href="/offres" className={buttonVariants({ variant: "outline", className: "rounded-full gap-2" })}>
            <Briefcase className="h-4 w-4" />
            Voir les offres
          </Link>
        </div>

        <MyApplications
          applications={(applications.data ?? []) as unknown as MyApplicationRow[]}
        />

        <UnlockedContacts contacts={(unlocked.data ?? []) as UnlockedContact[]} />

        {/* Seulement s'il en reste : la réservation a été retirée. */}
        {(bookings.data ?? []).length > 0 && (
          <section className="bg-card rounded-3xl border border-border shadow-soft p-6 sm:p-7 mt-6">
            <h2 className="font-semibold mb-1">Familles qui vous ont réservé</h2>
            <p className="text-sm text-muted-foreground mb-5">Les familles qui ont réservé vos services et réglé la mise en relation.</p>
            <BookingList
              bookings={(bookings.data ?? []) as unknown as BookingRow[]}
              role="candidate"
              reviews={mesAvis}
            />
          </section>
        )}

      </div>
    </div>
  );
}
