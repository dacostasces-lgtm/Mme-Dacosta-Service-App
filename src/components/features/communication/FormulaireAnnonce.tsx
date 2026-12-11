"use client";

import { useActionState, useState } from "react";
import { AlertTriangle, Briefcase, Loader2, Send, Smartphone, UserRound, Users } from "lucide-react";
import { useRouter } from "@/i18n/routing";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { creerAnnonce, type EtatAction } from "@/lib/communication/actions";

export type Audiences = { tous: number; candidats: number; employeurs: number };
type Cible = keyof Audiences;

const CIBLES: { valeur: Cible; titre: string; detail: string; icone: typeof Users }[] = [
  { valeur: "tous", titre: "Tout le monde", detail: "Candidats et employeurs", icone: Users },
  { valeur: "candidats", titre: "Candidats", detail: "Personnes qui cherchent un emploi", icone: UserRound },
  { valeur: "employeurs", titre: "Employeurs", detail: "Familles et entreprises qui recrutent", icone: Briefcase },
];

const TITRE_MAX = 60;
const MESSAGE_MAX = 160;

function appareils(n: number) {
  return `${n} appareil${n > 1 ? "s" : ""}`;
}

/** « 12/60 », en alerte à l'approche de la limite. */
function Compteur({ id, valeur, max }: { id: string; valeur: string; max: number }) {
  const proche = valeur.length > max * 0.9;
  return (
    <span id={id} className={`text-xs tabular-nums ${proche ? "text-amber-700 dark:text-amber-500" : "text-muted-foreground"}`}>
      {valeur.length}/{max}
    </span>
  );
}

/**
 * L'annonce à un groupe.
 *
 * Le nombre d'appareils joignables est sur chaque carte parce que c'est ce
 * qui rend l'écran utile : on voit à qui l'on parle avant d'appuyer. L'envoi
 * se fait en deux temps — relire, puis confirmer — parce qu'une notification
 * partie ne se rattrape pas.
 */
export function FormulaireAnnonce({ audiences }: { audiences: Audiences }) {
  const router = useRouter();
  const [cible, setCible] = useState<Cible>("tous");
  const [titre, setTitre] = useState("");
  const [message, setMessage] = useState("");
  const [lien, setLien] = useState("");
  const [relecture, setRelecture] = useState(false);
  const [etat, action, envoiEnCours] = useActionState<EtatAction, FormData>(
    async (precedent, formData) => {
      const resultat = await creerAnnonce(precedent, formData);
      if (resultat.ok) {
        setTitre("");
        setMessage("");
        setLien("");
        setRelecture(false);
        router.refresh();
      }
      return resultat;
    },
    {}
  );

  const pret = titre.trim().length > 0 && message.trim().length > 0;
  const cibleChoisie = CIBLES.find((c) => c.valeur === cible)!;

  return (
    <form action={action} className="grid gap-8 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-6">
        {/* La cible part par ce champ caché : le groupe de cartes est désactivé
            pendant la relecture, et un champ désactivé n'est pas envoyé. */}
        <input type="hidden" name="cible" value={cible} />
        <fieldset disabled={relecture}>
          <legend className="font-semibold mb-3">À qui ?</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            {CIBLES.map(({ valeur, titre: nom, detail, icone: Icone }) => (
              // Le bouton radio est masqué (sr-only) : c'est la carte qu'on
              // clique. L'anneau `has-[:focus-visible]` rend la sélection au
              // clavier visible, sans quoi l'écran est inutilisable sans souris.
              <label
                key={valeur}
                className="cursor-pointer rounded-2xl border border-border bg-card p-4 transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-default"
              >
                <input
                  type="radio"
                  name="cible-carte"
                  value={valeur}
                  checked={cible === valeur}
                  onChange={() => setCible(valeur)}
                  className="sr-only"
                />
                <Icone className="h-5 w-5 text-primary mb-2" />
                <span className="block font-semibold">{nom}</span>
                <span className="block text-xs text-muted-foreground">{detail}</span>
                <span className="mt-3 flex items-center gap-1.5 text-sm font-medium">
                  <Smartphone className="h-4 w-4" />
                  {appareils(audiences[valeur])}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <div className="flex items-baseline justify-between mb-1.5">
            <label htmlFor="annonce-titre" className="font-semibold">Titre</label>
            <Compteur id="annonce-titre-compte" valeur={titre} max={TITRE_MAX} />
          </div>
          <Input
            id="annonce-titre"
            name="titre"
            value={titre}
            onChange={(event) => setTitre(event.target.value)}
            maxLength={TITRE_MAX}
            readOnly={relecture}
            aria-describedby="annonce-titre-compte"
            className="h-11 rounded-xl"
            placeholder="Nouvelles offres à Bacongo"
          />
        </div>

        <div>
          <div className="flex items-baseline justify-between mb-1.5">
            <label htmlFor="annonce-message" className="font-semibold">Message</label>
            <Compteur id="annonce-message-compte" valeur={message} max={MESSAGE_MAX} />
          </div>
          <textarea
            id="annonce-message"
            name="message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            maxLength={MESSAGE_MAX}
            readOnly={relecture}
            aria-describedby="annonce-message-compte"
            rows={3}
            className="w-full rounded-xl border border-input bg-transparent px-3 py-2 text-base md:text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            placeholder="Dix familles cherchent une nounou cette semaine. Postulez depuis votre espace."
          />
        </div>

        <div>
          <label htmlFor="annonce-lien" className="font-semibold block mb-1.5">
            Lien <span className="font-normal text-muted-foreground">(facultatif)</span>
          </label>
          <Input
            id="annonce-lien"
            name="lien"
            value={lien}
            onChange={(event) => setLien(event.target.value)}
            readOnly={relecture}
            className="h-11 rounded-xl"
            placeholder="/fr/offres"
          />
          <p className="text-xs text-muted-foreground mt-1">
            Une page de ce site. Laissé vide, la notification ouvre l&apos;accueil.
          </p>
        </div>

        {relecture ? (
          <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 space-y-3">
            <p className="text-sm">
              Vous allez envoyer cette annonce à <strong>{cibleChoisie.titre.toLowerCase()}</strong>, soit{" "}
              <strong>{appareils(audiences[cible])}</strong>. Une notification partie ne se rattrape pas.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={envoiEnCours} className="h-11 rounded-full px-5 gap-2">
                {envoiEnCours ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Confirmer l&apos;envoi
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={envoiEnCours}
                className="h-11 rounded-full px-5"
                onClick={() => setRelecture(false)}
              >
                Modifier
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            disabled={!pret}
            className="h-11 rounded-full px-5"
            onClick={() => setRelecture(true)}
          >
            Relire avant d&apos;envoyer
          </Button>
        )}

        {etat.error && <p role="alert" className="text-sm text-destructive">{etat.error}</p>}
        {etat.ok && !relecture && (
          <p role="status" className="text-sm text-green-700 dark:text-green-500">
            Annonce enregistrée. L&apos;envoi se poursuit en arrière-plan ; le résultat apparaît dans
            l&apos;historique.
          </p>
        )}
      </div>

      <aside className="space-y-3">
        <p className="font-semibold">Aperçu</p>
        <div
          role="region"
          aria-label="Aperçu écran verrouillé"
          className="rounded-[2rem] bg-gradient-to-b from-slate-800 to-slate-950 p-4 pt-8 text-white shadow-lg"
        >
          <p className="text-center text-4xl font-light tabular-nums">09:41</p>
          <p className="text-center text-xs opacity-70 mb-6">mardi</p>
          <div className="rounded-2xl bg-white/15 backdrop-blur p-3">
            <div className="flex items-center gap-2 text-[11px] opacity-80 mb-1">
              {/* eslint-disable-next-line @next/next/no-img-element -- icône locale de 192 px, rien à optimiser */}
              <img src="/icon-192x192.png" alt="" className="h-4 w-4 rounded" />
              <span className="flex-1">Madame Dacosta Services</span>
              <span>maintenant</span>
            </div>
            <p className="text-sm font-semibold break-words">{titre || "Titre de l'annonce"}</p>
            <p className="text-sm opacity-90 break-words">{message || "Le message apparaîtra ici."}</p>
          </div>
        </div>
        <p className="flex gap-2 text-xs text-muted-foreground">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
          Un téléphone se partage. N&apos;écrivez rien qui gêne la personne si un proche le lit par-dessus
          son épaule.
        </p>
      </aside>
    </form>
  );
}
