"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bell,
  Check,
  Download,
  Loader2,
  LogOut,
  MessageCircle,
  RefreshCw,
  Share,
  SquarePlus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { signOut } from "@/lib/auth/actions";
import { useSessionVivante } from "@/components/shared/useSessionVivante";
import {
  estAndroid,
  estInstallee,
  estIos,
  estNavigateurIntegre,
  estOuverteCommeApplication,
  estSafariIos,
  estTelephone,
  memoriserInstallation,
  versionSafariIos,
} from "@/lib/pwa/appareil";
import {
  activerNotifications,
  lireEtatNotifications,
  type EtatNotifications,
} from "@/lib/push/client";

/** L'événement d'installation de Chrome n'a pas encore de type dans le DOM. */
type DemandeInstallation = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type Bilan = {
  ios: boolean;
  android: boolean;
  integre: boolean;
  safari: boolean;
  /** Safari 26 et après : Partager est dans le menu « ⋯ ». */
  versionSafari: number | null;
  /** Ouverte depuis l'icône : la seule preuve d'installation sur iPhone. */
  ouverte: boolean;
  installee: boolean;
  notifications: EtatNotifications;
};

/**
 * Pages où l'écran ne s'affiche jamais : se connecter, vérifier son numéro,
 * changer de mot de passe, lire les conditions. Bloquer ces pages-là
 * empêcherait justement de faire ce qui est demandé — l'application installée
 * sur iPhone demande de se reconnecter, et on doit pouvoir lire ce qu'on accepte.
 */
const PAGES_LIBRES =
  /^\/[a-z]{2}\/(login|register|verification|mot-de-passe|mot-de-passe-oublie|cgu|privacy|legal|compte-supprime)(\/|$)/;

const WHATSAPP = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER;

async function faireLeBilan(): Promise<Bilan> {
  const [installee, notifications] = await Promise.all([
    estInstallee(),
    lireEtatNotifications().catch((): EtatNotifications => "impossible"),
  ]);
  return {
    ios: estIos(),
    android: estAndroid(),
    integre: estNavigateurIntegre(),
    safari: estSafariIos(),
    versionSafari: versionSafariIos(),
    ouverte: estOuverteCommeApplication(),
    installee,
    notifications,
  };
}

/**
 * Deux étapes obligatoires sur téléphone, pour tout compte connecté — ancien
 * comme nouveau : mettre l'application sur l'écran d'accueil, puis autoriser
 * les notifications. Tant qu'elles ne sont pas cochées, cet écran recouvre le
 * site.
 *
 * Pourquoi obligatoire : les réponses de l'assistance, les annonces et les
 * relances partent par notification ; un compte qui ne les reçoit pas rate
 * l'essentiel, et un site perdu dans les onglets n'est jamais rouvert.
 *
 * Pourquoi l'ordre compte sur iPhone : Apple n'y autorise les notifications
 * que pour un site ouvert depuis l'écran d'accueil. Depuis Safari, l'étape 2
 * reste donc verrouillée ; elle se fait dans l'application.
 *
 * Les cases se cochent seules, d'après ce que dit le téléphone, jamais sur
 * déclaration : un bouton « c'est fait » serait coché sans rien faire.
 * Exception unique : une étape que ce téléphone ne peut pas faire (vieil
 * iPhone sans notifications, push non configuré) compte comme faite, plutôt
 * que d'enfermer quelqu'un devant une case impossible à cocher.
 *
 * Ordinateurs exclus : on n'y installe pas d'application d'écran d'accueil,
 * et l'administration y travaille. La carte du tableau de bord
 * (ActiverNotifications) y propose les notifications sans les imposer.
 */
export function ApplicationObligatoire() {
  const { userId, pathname } = useSessionVivante();
  const [bilan, setBilan] = useState<Bilan | null>(null);
  const [demande, setDemande] = useState<DemandeInstallation | null>(null);
  const [occupe, setOccupe] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [copie, setCopie] = useState(false);
  const titre = useRef<HTMLHeadingElement>(null);

  const concerne = Boolean(userId) && !PAGES_LIBRES.test(pathname);

  const reverifier = useCallback(() => {
    faireLeBilan().then(setBilan, () => undefined);
  }, []);

  // Le bilan est refait à chaque navigation et à chaque retour sur la page :
  // la personne quitte le site pour autoriser les notifications dans les
  // réglages, et doit voir la case cochée en revenant, sans recharger.
  useEffect(() => {
    if (!concerne || !estTelephone()) return;
    let actif = true;
    faireLeBilan().then(
      (b) => actif && setBilan(b),
      () => undefined
    );
    const auRetour = () => {
      if (document.visibilityState === "visible") reverifier();
    };
    document.addEventListener("visibilitychange", auRetour);
    return () => {
      actif = false;
      document.removeEventListener("visibilitychange", auRetour);
    };
  }, [concerne, pathname, reverifier]);

  // Chrome Android propose l'installation par un événement qu'il faut garder
  // pour le rejouer au clic ; il ne vient pas si l'application est déjà
  // installée, ni sur Firefox ou Samsung Internet — d'où les instructions
  // manuelles en repli.
  useEffect(() => {
    const garder = (e: Event) => {
      e.preventDefault();
      setDemande(e as DemandeInstallation);
    };
    const installee = () => {
      memoriserInstallation();
      setDemande(null);
      reverifier();
    };
    window.addEventListener("beforeinstallprompt", garder);
    window.addEventListener("appinstalled", installee);
    return () => {
      window.removeEventListener("beforeinstallprompt", garder);
      window.removeEventListener("appinstalled", installee);
    };
  }, [reverifier]);

  // Safari ne montre pas l'API de push hors de l'application installée : vue
  // depuis un onglet iPhone, l'étape paraît « impossible » alors qu'elle est
  // seulement à faire plus tard. Elle n'est donc jamais cochée là.
  const notificationsVerrouillees = bilan !== null && bilan.ios && !bilan.ouverte;
  const notificationsFaites =
    bilan !== null &&
    !notificationsVerrouillees &&
    (bilan.notifications === "actives" || bilan.notifications === "impossible");
  const visible = concerne && bilan !== null && !(bilan.installee && notificationsFaites);

  // Le site en dessous ne doit ni défiler ni être atteint au clavier ou par un
  // lecteur d'écran : l'écran est rendu directement dans <body> (portail),
  // et tout le reste devient inerte.
  useEffect(() => {
    if (!visible) return;
    const reste = document.querySelectorAll<HTMLElement>("body > *:not([data-application-obligatoire])");
    reste.forEach((el) => el.setAttribute("inert", ""));
    const avant = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    titre.current?.focus();
    return () => {
      document.body.style.overflow = avant;
      reste.forEach((el) => el.removeAttribute("inert"));
    };
  }, [visible]);

  if (!visible || !bilan) return null;

  async function installer() {
    if (!demande) return;
    await demande.prompt();
    const { outcome } = await demande.userChoice;
    // La demande ne sert qu'une fois ; Chrome en renverra une si refusée.
    setDemande(null);
    if (outcome === "accepted") {
      memoriserInstallation();
      reverifier();
    }
  }

  async function activer() {
    setOccupe(true);
    setErreur(null);
    const resultat = await activerNotifications();
    setErreur(resultat.erreur ?? null);
    setBilan((b) => (b ? { ...b, notifications: resultat.etat } : b));
    setOccupe(false);
  }

  async function copierLien() {
    try {
      await navigator.clipboard.writeText(window.location.origin + "/fr");
      setCopie(true);
    } catch {
      setCopie(false);
    }
  }

  return createPortal(
    <div
      data-application-obligatoire
      role="dialog"
      aria-modal="true"
      aria-labelledby="application-obligatoire-titre"
      className="fixed inset-0 z-[60] overflow-y-auto bg-background"
    >
      <div className="mx-auto max-w-md px-5 pt-[calc(2rem+env(safe-area-inset-top))] pb-[calc(2rem+env(safe-area-inset-bottom))]">
        {/* eslint-disable-next-line @next/next/no-img-element -- icône locale, déjà en cache du worker */}
        <img src="/icon-192x192.png" alt="" width={64} height={64} className="h-16 w-16 rounded-2xl shadow-sm" />
        <h1
          id="application-obligatoire-titre"
          ref={titre}
          tabIndex={-1}
          className="mt-5 font-heading text-2xl font-bold outline-none"
        >
          Installez l&apos;application Madame Dacosta
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Deux étapes obligatoires pour continuer. Vous recevrez sur ce téléphone les réponses de
          l&apos;équipe, les annonces et les nouvelles de vos offres, même site fermé.
        </p>

        <ol className="mt-6 space-y-4">
          <Etape numero={1} titre="Installer l'application sur l'écran d'accueil" faite={bilan.installee}>
            {bilan.installee ? (
              <p>L&apos;application est sur votre écran d&apos;accueil.</p>
            ) : bilan.integre ? (
              <>
                <p>
                  Ce lien s&apos;est ouvert à l&apos;intérieur d&apos;une autre application, qui ne sait pas
                  installer un site. Touchez <strong>⋯</strong> ou <strong>⋮</strong> puis «&nbsp;Ouvrir dans{" "}
                  {bilan.ios ? "Safari" : "Chrome"}&nbsp;», ou copiez le lien et collez-le dans{" "}
                  {bilan.ios ? "Safari" : "Chrome"}.
                </p>
                <Button onClick={copierLien} variant="outline" className="mt-3 h-10 rounded-full px-4">
                  {copie ? "Lien copié" : "Copier le lien"}
                </Button>
              </>
            ) : bilan.ios ? (
              <>
                <ol className="list-decimal space-y-2 pl-5">
                  {bilan.safari && (bilan.versionSafari ?? 0) >= 26 ? (
                    <li>
                      Touchez <strong>⋯</strong> à droite de la barre d&apos;adresse, puis «&nbsp;Partager&nbsp;»{" "}
                      <Share aria-label="(carré avec une flèche vers le haut)" className="inline h-4 w-4 align-text-bottom" />.
                      Pas de <strong>⋯</strong>&nbsp;? Le bouton Partager est alors en bas de l&apos;écran.
                    </li>
                  ) : (
                    <li>
                      Touchez le bouton Partager{" "}
                      <Share aria-label="(carré avec une flèche vers le haut)" className="inline h-4 w-4 align-text-bottom" />{" "}
                      {bilan.safari ? "en bas de l'écran" : "dans la barre d'adresse"}. Introuvable&nbsp;?
                      Touchez <strong>⋯</strong> à côté de la barre d&apos;adresse, puis «&nbsp;Partager&nbsp;».
                    </li>
                  )}
                  <li>
                    Faites défiler, puis touchez «&nbsp;Sur l&apos;écran d&apos;accueil&nbsp;»{" "}
                    <SquarePlus aria-hidden className="inline h-4 w-4 align-text-bottom" />. Absent de la
                    liste&nbsp;? Touchez «&nbsp;Plus&nbsp;» ou «&nbsp;Modifier les actions&nbsp;», tout en bas.
                  </li>
                  <li>
                    Laissez «&nbsp;Ouvrir comme app web&nbsp;» activé s&apos;il apparaît, puis touchez
                    «&nbsp;Ajouter&nbsp;».
                  </li>
                  <li>
                    Fermez Safari et ouvrez l&apos;application depuis la nouvelle icône{" "}
                    <strong>Mme Dacosta</strong>, puis reconnectez-vous. Cet écran ne se valide que dans
                    l&apos;application, jamais dans {bilan.safari ? "Safari" : "le navigateur"}.
                  </li>
                </ol>
                <p className="mt-3">
                  Pas de «&nbsp;Sur l&apos;écran d&apos;accueil&nbsp;»&nbsp;? Le lien s&apos;est sans doute ouvert dans
                  une autre application (WhatsApp, Gmail, Messenger…)&nbsp;: touchez «&nbsp;Ouvrir dans
                  Safari&nbsp;» ou la boussole, ou copiez le lien et collez-le dans Safari.
                </p>
                <Button onClick={copierLien} variant="outline" className="mt-3 h-10 rounded-full px-4">
                  {copie ? "Lien copié" : "Copier le lien"}
                </Button>
              </>
            ) : demande ? (
              <Button onClick={installer} className="h-11 rounded-full px-5 gap-2">
                <Download className="h-4 w-4" />
                Installer l&apos;application
              </Button>
            ) : (
              <p>
                Touchez <strong>⋮</strong> en haut à droite du navigateur, puis «&nbsp;Installer
                l&apos;application&nbsp;» ou «&nbsp;Ajouter à l&apos;écran d&apos;accueil&nbsp;». Déjà installée&nbsp;?
                Ouvrez-la depuis son icône <strong>Mme Dacosta</strong>.
              </p>
            )}
          </Etape>

          <Etape numero={2} titre="Activer les notifications" faite={notificationsFaites}>
            {notificationsVerrouillees ? (
              <p>Sur iPhone, cette étape se fait dans l&apos;application, une fois ouverte depuis son icône.</p>
            ) : bilan.notifications === "actives" ? (
              <p>Activées sur ce téléphone.</p>
            ) : bilan.notifications === "impossible" ? (
              <p>Ce téléphone ne permet pas les notifications : rien à faire ici.</p>
            ) : bilan.notifications === "refusees" ? (
              <>
                <p>
                  Les notifications sont bloquées.{" "}
                  {bilan.ios
                    ? "Ouvrez Réglages › Notifications › Mme Dacosta, puis activez « Autoriser les notifications »."
                    : bilan.ouverte
                      ? "Appui long sur l'icône Mme Dacosta › Infos sur l'appli › Notifications, puis autorisez."
                      : "Touchez l'icône à gauche de l'adresse du site › Autorisations › Notifications, puis autorisez."}{" "}
                  Revenez ensuite ici.
                </p>
                <Button onClick={reverifier} variant="outline" className="mt-3 h-10 rounded-full px-4 gap-2">
                  <RefreshCw className="h-4 w-4" />
                  Vérifier à nouveau
                </Button>
              </>
            ) : (
              <>
                <p>Touchez le bouton, puis «&nbsp;Autoriser&nbsp;».</p>
                <Button onClick={activer} disabled={occupe} className="mt-3 h-11 rounded-full px-5 gap-2">
                  {occupe ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bell className="h-4 w-4" />}
                  Activer les notifications
                </Button>
                {erreur && (
                  <p role="alert" className="mt-2 text-destructive">
                    {erreur}
                  </p>
                )}
              </>
            )}
          </Etape>
        </ol>

        <div className="mt-8 flex flex-wrap items-center gap-3 text-sm">
          {WHATSAPP && (
            <a
              href={`https://wa.me/${WHATSAPP}?text=${encodeURIComponent("Bonjour, j'ai besoin d'aide pour installer l'application Madame Dacosta.")}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center gap-2 rounded-full border border-border px-4 font-medium"
            >
              <MessageCircle className="h-4 w-4" />
              Besoin d&apos;aide ?
            </a>
          )}
          <form action={signOut.bind(null, "fr")}>
            <button type="submit" className="inline-flex h-10 items-center gap-2 rounded-full px-4 text-muted-foreground">
              <LogOut className="h-4 w-4" />
              Se déconnecter
            </button>
          </form>
        </div>
      </div>
    </div>,
    document.body
  );
}

/**
 * Une étape, avec sa case. La case n'est pas un vrai contrôle : elle dit ce
 * que le téléphone a constaté, et ne se coche pas à la main.
 */
function Etape({
  numero,
  titre,
  faite,
  children,
}: {
  numero: number;
  titre: string;
  faite: boolean;
  children: React.ReactNode;
}) {
  return (
    <li
      aria-label={`Étape ${numero} : ${titre}`}
      className={`rounded-2xl border p-4 ${faite ? "border-primary/40 bg-primary/5" : "border-border bg-card"}`}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 ${
            faite ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"
          }`}
        >
          {faite && <Check className="h-4 w-4" strokeWidth={3} />}
        </span>
        <div className="flex-1 text-sm">
          <p className="font-semibold">
            {numero}. {titre}
            <span className="ml-2 text-xs font-medium text-muted-foreground">{faite ? "Fait" : "À faire"}</span>
          </p>
          <div className="mt-2 text-muted-foreground">{children}</div>
        </div>
      </div>
    </li>
  );
}
