import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { remettreMessageDirect } from "@/lib/communication/remise";

/**
 * Relance automatique des comptes restés bloqués, appelée chaque jour par la
 * tâche planifiée de Vercel (vercel.json), qui présente `CRON_SECRET` en
 * jeton Bearer.
 *
 * Qui relancer, et la garantie de ne jamais écrire deux fois à la même
 * personne, vivent en base (preparer_relances) : la route ne fait que remettre
 * les messages que la fonction a réservés. L'interrupteur de /admin/message
 * coupe la fonction elle-même, donc aussi un appel manuel de cette route.
 *
 * Quotidienne et non horaire : l'offre gratuite de Vercel n'accepte qu'une
 * tâche par jour, et un projet qui la dépasse ne se déploie plus. La relance
 * part donc entre 24 et 48 heures après l'inscription, ce qui reste dans
 * l'esprit — le lendemain.
 */

export const maxDuration = 60;

function secretValide(fourni: string | null, attendu: string) {
  if (!fourni) return false;
  const a = Buffer.from(fourni);
  const b = Buffer.from(`Bearer ${attendu}`);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  // Sans secret, la route resterait ouverte à quiconque connaît son adresse :
  // fermée plutôt que permissive.
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET absent." }, { status: 503 });
  }
  if (!secretValide(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Clé de service absente." }, { status: 503 });
  }

  const { data, error } = await admin.rpc("preparer_relances", { p_limite: 100 });
  if (error) {
    console.error("Relances non préparées :", error);
    return NextResponse.json({ error: "Préparation impossible." }, { status: 500 });
  }

  const relances = (data ?? []) as { message_id: string; motif: string }[];
  // Une à une : chaque remise peut coûter un SMS, et le plafond quotidien se
  // consomme mieux dans l'ordre qu'en rafale concurrente.
  for (const relance of relances) {
    await remettreMessageDirect(relance.message_id);
  }

  return NextResponse.json({ relances: relances.length });
}
