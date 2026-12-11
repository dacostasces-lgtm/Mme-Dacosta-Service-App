"use client";

import { useActionState, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { useRouter } from "@/i18n/routing";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { envoyerMessageDirect, type EtatAction } from "@/lib/communication/actions";

export type Personne = { id: string; nom: string; role: "candidate" | "employer" };

const MAX = 500;

export function FormulaireMessageDirect({ personnes }: { personnes: Personne[] }) {
  const router = useRouter();
  const [profil, setProfil] = useState("");
  const [corps, setCorps] = useState("");
  const [lien, setLien] = useState("");
  const [etat, action, enCours] = useActionState<EtatAction, FormData>(
    async (precedent, formData) => {
      const resultat = await envoyerMessageDirect(precedent, formData);
      if (resultat.ok) {
        setCorps("");
        setLien("");
        router.refresh();
      }
      return resultat;
    },
    {}
  );

  return (
    <form action={action} className="space-y-5">
      <div>
        <label htmlFor="message-personne" className="font-semibold block mb-1.5">
          Personne
        </label>
        <select
          id="message-personne"
          name="profil"
          value={profil}
          onChange={(event) => setProfil(event.target.value)}
          className="h-11 w-full rounded-xl border border-input bg-background px-3 text-base md:text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <option value="">Choisir une personne…</option>
          {personnes.map((personne) => (
            <option key={personne.id} value={personne.id}>
              {personne.nom} — {personne.role === "employer" ? "employeur" : "candidat"}
            </option>
          ))}
        </select>
      </div>

      <div>
        <div className="flex items-baseline justify-between mb-1.5">
          <label htmlFor="message-corps" className="font-semibold">Message</label>
          <span id="message-corps-compte" className="text-xs tabular-nums text-muted-foreground">
            {corps.length}/{MAX}
          </span>
        </div>
        <textarea
          id="message-corps"
          name="corps"
          value={corps}
          onChange={(event) => setCorps(event.target.value)}
          maxLength={MAX}
          rows={4}
          aria-describedby="message-corps-compte"
          className="w-full rounded-xl border border-input bg-transparent px-3 py-2 text-base md:text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </div>

      <div>
        <label htmlFor="message-lien" className="font-semibold block mb-1.5">
          Lien <span className="font-normal text-muted-foreground">(facultatif)</span>
        </label>
        <Input
          id="message-lien"
          name="lien"
          value={lien}
          onChange={(event) => setLien(event.target.value)}
          placeholder="/fr/profil"
          className="h-11 rounded-xl"
        />
      </div>

      <Button
        type="submit"
        disabled={enCours || !profil || !corps.trim()}
        className="h-11 rounded-full px-5 gap-2"
      >
        {enCours ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        Envoyer
      </Button>

      {etat.error && <p role="alert" className="text-sm text-destructive">{etat.error}</p>}
      {etat.ok && (
        <p role="status" className="text-sm text-green-700 dark:text-green-500">
          Message enregistré : il s&apos;affichera à sa prochaine visite.
        </p>
      )}
    </form>
  );
}
