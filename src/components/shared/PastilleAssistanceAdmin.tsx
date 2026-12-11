"use client";

import { useEffect, useState } from "react";
import { LifeBuoy } from "lucide-react";
import { Link } from "@/i18n/routing";
import { buttonVariants } from "@/components/ui/button";
import { useSessionVivante } from "@/components/shared/useSessionVivante";

/**
 * Le lien vers /admin/support dans la barre du haut, avec le nombre de
 * questions non lues. Sans cette pastille, une question posée dans la bulle
 * n'est vue que le jour où quelqu'un pense à ouvrir l'écran.
 */
export function PastilleAssistanceAdmin() {
  const { supabase, pathname } = useSessionVivante();
  const [nonLus, setNonLus] = useState(0);

  useEffect(() => {
    let actif = true;
    const lire = () =>
      supabase.rpc("assistance_admin_non_lus").then(({ data, error }) => {
        if (actif && !error) setNonLus(Number(data ?? 0));
      });
    lire();
    const minuteur = window.setInterval(() => {
      if (document.visibilityState === "visible") lire();
    }, 60_000);
    return () => {
      actif = false;
      window.clearInterval(minuteur);
    };
  }, [supabase, pathname]);

  return (
    <Link
      href="/admin/support"
      aria-label={nonLus > 0 ? `Assistance — ${nonLus} non lu${nonLus > 1 ? "s" : ""}` : "Assistance"}
      className={buttonVariants({ variant: "ghost", className: "relative rounded-full gap-2" })}
    >
      <LifeBuoy className="h-4 w-4" />
      <span className="hidden lg:inline">Assistance</span>
      {nonLus > 0 && (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 min-w-5 h-5 px-1 rounded-full bg-destructive text-white text-xs font-semibold flex items-center justify-center"
        >
          {nonLus}
        </span>
      )}
    </Link>
  );
}
