import { ArrowLeft } from "lucide-react";
import { Link } from "@/i18n/routing";
import { buttonVariants } from "@/components/ui/button";

/** Retour à la modération, titre et chapeau : communs aux trois écrans. */
export function EnTeteAdmin({ titre, children }: { titre: string; children: React.ReactNode }) {
  return (
    <>
      <Link
        href="/admin"
        className={buttonVariants({ variant: "ghost", className: "rounded-full gap-2 mb-4 -ml-2" })}
      >
        <ArrowLeft className="h-4 w-4" />
        Modération
      </Link>
      <h1 className="text-3xl font-bold mb-2">{titre}</h1>
      <p className="text-muted-foreground mb-8 max-w-2xl">{children}</p>
    </>
  );
}

export function formatMoment(iso: string) {
  return new Date(iso).toLocaleString("fr-FR", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Brazzaville",
  });
}

/** Erreur de lecture qui ne vient que d'une migration pas encore passée. */
export function MigrationManquante({ message }: { message: string }) {
  return (
    <div className="bg-card border border-border rounded-2xl p-6 text-sm mb-8">
      <p className="font-medium mb-1">Écran indisponible.</p>
      <p className="text-muted-foreground">
        La migration <code className="font-mono">20261211100000_centre_communication</code> n&apos;est
        pas encore appliquée. Lancez <code className="font-mono">supabase db push</code>.
      </p>
      <p className="text-muted-foreground/70 mt-2 font-mono text-xs">{message}</p>
    </div>
  );
}
