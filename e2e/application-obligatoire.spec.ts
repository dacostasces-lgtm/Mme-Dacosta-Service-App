import { test, expect, devices, type Browser, type BrowserContextOptions } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { PASSWORD, uniqueEmail } from "./helpers";

/**
 * L'écran obligatoire des téléphones : installer l'application, puis
 * autoriser les notifications.
 *
 * Les téléphones sont imités dans Chromium (agent utilisateur, écran
 * tactile) : seul Chromium est installé, et c'est l'agent utilisateur que
 * l'écran lit. L'ouverture « depuis l'icône » est simulée en posant
 * `navigator.standalone`, ce que fait Safari pour un site de l'écran
 * d'accueil.
 *
 * Chaque test crée son propre compte : l'écran ne dépend que de l'appareil,
 * jamais de ce qu'un autre test aurait laissé.
 */

// Sans `defaultBrowserType` : il ferait chercher WebKit, absent ici.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _a, ...IPHONE } = devices["iPhone 13"];
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _b, ...ANDROID } = devices["Pixel 7"];

async function compteCandidat() {
  const email = uniqueEmail("pwa");
  const service = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
  const { error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: {
      role: "candidate",
      full_name: "Téléphone Test",
      city: "Brazzaville",
      neighborhood: "Bacongo",
    },
  });
  expect(error).toBeNull();
  return email;
}

async function telephone(
  browser: Browser,
  options: BrowserContextOptions,
  { ouverteDepuisIcone = false, permissionDemandable = false } = {}
) {
  const context = await browser.newContext({ ...options, locale: "fr-FR" });
  // Le Chromium sans interface des tests répond toujours « denied », même
  // après grantPermissions. Pour voir l'état d'un téléphone neuf, à qui la
  // question n'a pas encore été posée, on le lui fait dire.
  if (permissionDemandable) {
    await context.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "default" });
    });
  }
  if (ouverteDepuisIcone) {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { get: () => true });
    });
  }
  return { context, page: await context.newPage() };
}

async function seConnecter(page: import("@playwright/test").Page, email: string) {
  await page.goto("/fr/login");
  await page.getByPlaceholder("email@exemple.com").fill(email);
  await page.getByPlaceholder("••••••••").fill(PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), { timeout: 30_000 });
}

const ECRAN = { name: "Installez l'application Madame Dacosta" } as const;

test("iPhone dans Safari : l'installation d'abord, les notifications attendent l'application", async ({
  browser,
}) => {
  const email = await compteCandidat();
  const { context, page } = await telephone(browser, IPHONE, { permissionDemandable: true });

  // La page de connexion reste libre : il faut pouvoir s'y connecter.
  await page.goto("/fr/login");
  await expect(page.getByRole("dialog", ECRAN)).toHaveCount(0);

  await seConnecter(page, email);
  const ecran = page.getByRole("dialog", ECRAN);
  await expect(ecran).toBeVisible({ timeout: 30_000 });

  const installer = ecran.getByRole("listitem", { name: /^Étape 1/ });
  await expect(installer).toContainText("À faire");
  await expect(installer).toContainText("Sur l'écran d'accueil");
  // Safari 26 (l'iPhone imité ici) range Partager dans le menu « ⋯ ».
  await expect(installer).toContainText("à droite de la barre d'adresse, puis « Partager »");
  await expect(installer).toContainText("Ouvrir comme app web");

  // Safari cache le push hors de l'application : l'étape n'est pas cochée
  // pour autant, elle attend.
  const notifier = ecran.getByRole("listitem", { name: /^Étape 2/ });
  await expect(notifier).toContainText("À faire");
  await expect(notifier).toContainText("cette étape se fait dans l'application");
  await expect(notifier.getByRole("button")).toHaveCount(0);

  // Les conditions restent lisibles, et l'écran revient en sortant.
  await page.goto("/fr/cgu");
  await expect(ecran).toHaveCount(0);
  await page.goto("/fr/dashboard/candidate");
  await expect(ecran).toBeVisible({ timeout: 30_000 });

  // On peut toujours se déconnecter : l'écran disparaît avec la session.
  await ecran.getByRole("button", { name: "Se déconnecter" }).click();
  await expect(ecran).toHaveCount(0, { timeout: 30_000 });

  await context.close();
});

test("iPhone, lien ouvert dans une autre application : envoyer vers Safari", async ({ browser }) => {
  const email = await compteCandidat();
  // La vue web d'une application (WhatsApp, Messenger…) donne l'agent de
  // Safari sans « Version/ » ni « Safari/ » : elle ne sait pas installer.
  const { context, page } = await telephone(browser, {
    ...IPHONE,
    userAgent: IPHONE.userAgent.replace(/ Version\/\S+/, "").replace(/ Safari\/\S+/, ""),
  });

  await seConnecter(page, email);
  const ecran = page.getByRole("dialog", ECRAN);
  await expect(ecran).toBeVisible({ timeout: 30_000 });
  const installer = ecran.getByRole("listitem", { name: /^Étape 1/ });
  await expect(installer).toContainText("à l'intérieur d'une autre application");
  await expect(installer).toContainText("Ouvrir dans Safari");
  await expect(installer.getByRole("button", { name: "Copier le lien" })).toBeVisible();

  await context.close();
});

test("iPhone : l'icône et les balises de l'écran d'accueil sont servies", async ({ page, request }) => {
  await page.goto("/fr");
  const icone = page.locator('link[rel="apple-touch-icon"]');
  await expect(icone).toHaveCount(1);
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "Mme Dacosta");

  const reponse = await request.get((await icone.getAttribute("href"))!);
  expect(reponse.status()).toBe(200);
  expect(reponse.headers()["content-type"]).toContain("image/png");

  const manifeste = await (await request.get("/manifest.webmanifest")).json();
  expect(manifeste).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone" });
});

test("iPhone ouvert depuis l'icône : l'étape 1 est cochée, reste à autoriser les notifications", async ({
  browser,
}) => {
  const email = await compteCandidat();
  const { context, page } = await telephone(browser, IPHONE, {
    ouverteDepuisIcone: true,
    permissionDemandable: true,
  });

  await seConnecter(page, email);
  const ecran = page.getByRole("dialog", ECRAN);
  await expect(ecran).toBeVisible({ timeout: 30_000 });
  await expect(ecran.getByRole("listitem", { name: /^Étape 1/ })).toContainText("Fait");

  const notifier = ecran.getByRole("listitem", { name: /^Étape 2/ });
  await expect(notifier).toContainText("À faire");
  await expect(notifier.getByRole("button", { name: "Activer les notifications" })).toBeVisible();

  await context.close();
});

test("Android dans un onglet, notifications bloquées : instructions pour les deux étapes", async ({
  browser,
}) => {
  const email = await compteCandidat();
  // Sans permissionDemandable : Chromium répond « denied », comme un
  // téléphone où la personne a déjà refusé.
  const { context, page } = await telephone(browser, ANDROID);

  await seConnecter(page, email);
  const ecran = page.getByRole("dialog", ECRAN);
  await expect(ecran).toBeVisible({ timeout: 30_000 });

  // Chrome n'envoie pas de proposition d'installation à un navigateur piloté :
  // c'est le repli manuel qui s'affiche, celui de Firefox ou Samsung Internet.
  const installer = ecran.getByRole("listitem", { name: /^Étape 1/ });
  await expect(installer).toContainText("À faire");
  await expect(installer).toContainText("Installer l'application");

  // Un refus ne se rattrape que dans les réglages : on l'explique, et on
  // revérifie au retour plutôt que de proposer un bouton qui ne ferait rien.
  const notifier = ecran.getByRole("listitem", { name: /^Étape 2/ });
  await expect(notifier).toContainText("À faire");
  await expect(notifier).toContainText("Les notifications sont bloquées");
  await expect(notifier.getByRole("button", { name: "Vérifier à nouveau" })).toBeVisible();

  await context.close();
});

test("ordinateur : aucun écran obligatoire", async ({ page }) => {
  const email = await compteCandidat();
  await seConnecter(page, email);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("dialog", ECRAN)).toHaveCount(0);
});
