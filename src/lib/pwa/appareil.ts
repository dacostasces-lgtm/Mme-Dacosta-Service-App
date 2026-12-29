/**
 * Ce que le navigateur sait de l'appareil : téléphone ou ordinateur, iPhone
 * ou Android, application installée ou simple onglet.
 *
 * Tout passe par l'agent utilisateur, faute de mieux : aucune API ne dit
 * « ceci est un téléphone ». Une erreur de détection coûte peu dans un sens
 * (un ordinateur traité en téléphone verrait l'écran d'installation), c'est
 * pourquoi on reste strict : seuls Android et iOS sont des téléphones.
 */

type NavigateurIos = Navigator & { standalone?: boolean };

export function estIos() {
  const ua = navigator.userAgent;
  // iPadOS se présente comme un Mac ; seul l'écran tactile le trahit.
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function estAndroid() {
  return /Android/i.test(navigator.userAgent);
}

export function estTelephone() {
  return estIos() || estAndroid();
}

/** Ouvert depuis l'icône de l'écran d'accueil, et non dans un onglet. */
export function estOuverteCommeApplication() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    (navigator as NavigateurIos).standalone === true
  );
}

/**
 * Navigateur intégré à une autre application (lien ouvert depuis Facebook,
 * Instagram, TikTok…, ou une WebView Android). Aucun ne sait installer un
 * site : il faut d'abord l'ouvrir dans Chrome ou Safari.
 */
export function estNavigateurIntegre() {
  const ua = navigator.userAgent;
  if (/FBAN|FBAV|FB_IAB|Instagram|Line\/|Snapchat|TikTok|musical_ly|WhatsApp|; wv\)/i.test(ua)) return true;
  // Sur iPhone, une application qui affiche un lien dans sa propre vue web
  // (WhatsApp, Messenger, Gmail…) donne l'agent de Safari amputé de son
  // « Safari/ » final. Safari, Chrome, Firefox et Edge le portent tous. Une
  // application de l'écran d'accueil peut aussi le perdre : elle est déjà
  // installée, elle ne compte pas.
  return estIos() && !/Safari\//.test(ua) && !estOuverteCommeApplication();
}

/** Sur iPhone, seul Safari affiche à coup sûr « Sur l'écran d'accueil ». */
export function estSafariIos() {
  return estIos() && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(navigator.userAgent);
}

/**
 * La version de Safari (« Version/26.1 » → 26), ou null.
 *
 * Pas celle d'iOS : depuis iOS 26, l'agent fige « iPhone OS 18_6 » quelle que
 * soit la version réelle, seule celle de Safari suit. Elle compte parce que
 * Safari 26 a rangé le bouton Partager dans le menu « ⋯ » de la barre
 * d'adresse : dire « en bas de l'écran » y envoie chercher un bouton absent.
 */
export function versionSafariIos(): number | null {
  if (!estSafariIos()) return null;
  const version = /Version\/(\d+)/.exec(navigator.userAgent);
  return version ? Number(version[1]) : null;
}

/** Posé quand Chrome confirme l'installation (`appinstalled`). */
const CLE_INSTALLEE = "mdc-application-installee";

export function memoriserInstallation() {
  try {
    localStorage.setItem(CLE_INSTALLEE, "1");
  } catch {
    // Stockage bloqué (navigation privée) : on redemandera, rien de plus.
  }
}

function installationMemorisee() {
  try {
    return localStorage.getItem(CLE_INSTALLEE) === "1";
  } catch {
    return false;
  }
}

/**
 * L'application est-elle sur l'écran d'accueil ?
 *
 * Sur iPhone, on ne le sait que lorsqu'elle est ouverte depuis l'icône :
 * Safari ne dit rien des sites installés. Sur Android, Chrome le dit aussi
 * depuis un onglet, par `getInstalledRelatedApps` (le manifeste se déclare
 * lui-même comme application liée), ou par l'événement `appinstalled` gardé
 * en mémoire — un lien ouvert depuis WhatsApp arrive dans un onglet, même
 * quand l'application est installée, et redemander serait absurde.
 */
export async function estInstallee() {
  if (estOuverteCommeApplication()) return true;
  if (!estAndroid()) return false;
  if (installationMemorisee()) return true;
  const nav = navigator as Navigator & {
    getInstalledRelatedApps?: () => Promise<unknown[]>;
  };
  try {
    const applis = await nav.getInstalledRelatedApps?.();
    return Boolean(applis && applis.length > 0);
  } catch {
    return false;
  }
}
