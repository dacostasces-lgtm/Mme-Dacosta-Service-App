import { test, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { PASSWORD, register, uniqueEmail } from "./helpers";

/**
 * Le centre de communication de l'administration : annonce à un groupe,
 * message à une personne, assistance.
 *
 * Chaque test pose le monde qu'il compte. Les cartes de l'écran d'annonce
 * affichent un nombre d'appareils : le test vide d'abord les abonnements et
 * en crée un nombre connu, sans quoi un autre test (ou un passage précédent)
 * changerait le chiffre attendu.
 *
 * Les clés VAPID ne sont pas posées sur la pile de test : rien ne part vers
 * un vrai service de push, et l'envoi différé enregistre zéro appareil joint.
 * C'est justement ce qui prouve qu'il a tourné après la réponse.
 */

function service() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

/** Le rôle admin se pose avec la clé de service : protect_profile_columns
 *  le refuse à tout autre (voir admin-ajout-candidat.spec.ts). */
async function createAdmin() {
  const admin = service();
  const email = uniqueEmail("admin");
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { role: "candidate", full_name: "Modération Test" },
  });
  expect(error).toBeNull();
  const { error: roleError } = await admin
    .from("profiles")
    .update({ role: "admin", is_validated: true })
    .eq("user_id", data.user!.id)
    .select("id")
    .single();
  expect(roleError).toBeNull();
  return email;
}

async function compte(role: "candidate" | "employer", nom: string) {
  const { data, error } = await service().auth.admin.createUser({
    email: uniqueEmail(role),
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { role, full_name: nom, city: "Brazzaville", neighborhood: "Bacongo" },
  });
  expect(error).toBeNull();
  return data.user!.id;
}

async function appareil(userId: string) {
  const { error } = await service()
    .from("push_abonnements")
    .insert({
      user_id: userId,
      endpoint: `https://push.example.test/${userId}/${Math.random()}`,
      p256dh: "cle",
      auth: "secret",
    });
  expect(error).toBeNull();
}

async function signInAdmin(page: Page, email: string) {
  await page.goto("/fr/login");
  await page.getByPlaceholder("email@exemple.com").fill(email);
  await page.getByPlaceholder("••••••••").fill(PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await page.waitForURL(/\/fr\/admin/, { timeout: 30_000 });
}

test.describe("centre de communication", () => {
  test("annonce : choisir la cible, écrire, relire, envoyer", async ({ page }) => {
    const db = service();
    // Le monde de ce test : aucun abonnement, aucun jeton d'annonce en cours.
    await db.from("push_abonnements").delete().not("id", "is", null);
    await db.from("rate_limits").delete().eq("cle", "annonce");

    const candidat1 = await compte("candidate", "Awa Annonce");
    const candidat2 = await compte("candidate", "Bintou Annonce");
    const employeur = await compte("employer", "Famille Annonce");
    await appareil(candidat1);
    await appareil(candidat2);
    await appareil(employeur);

    await signInAdmin(page, await createAdmin());
    await page.getByRole("main").getByRole("link", { name: "Annonces" }).click();
    await page.waitForURL(/\/fr\/admin\/annonces/, { timeout: 30_000 });

    // « Tout le monde » se décrit comme « Candidats et employeurs » : chaque
    // carte se reconnaît au début de son texte, pas à un mot qu'elle contient.
    const cartes = page.getByRole("group", { name: "À qui ?" });
    await expect(cartes.locator("label", { hasText: "Tout le monde" })).toContainText("3 appareils");
    await expect(cartes.locator("label", { hasText: /^Candidats/ })).toContainText("2 appareils");
    await expect(cartes.locator("label", { hasText: /^Employeurs/ })).toContainText("1 appareil");

    // Le bouton radio est sr-only : on clique la carte, comme une personne.
    await cartes.locator("label", { hasText: /^Employeurs/ }).click();
    await expect(cartes.getByRole("radio", { name: /Employeurs/ })).toBeChecked();

    const titre = `Réunion des familles ${Date.now() % 10000}`;
    await page.getByLabel("Titre", { exact: true }).fill(titre);
    await page.getByLabel("Message", { exact: true }).fill("Rendez-vous samedi à Bacongo pour présenter les nouveaux profils.");
    await expect(page.getByText(`${titre.length}/60`)).toBeVisible();

    // L'aperçu et le champ portent le même texte : la recherche se limite à
    // la région de l'aperçu.
    const apercu = page.getByRole("region", { name: "Aperçu écran verrouillé" });
    await expect(apercu).toContainText(titre);
    await expect(page.getByText("Un téléphone se partage")).toBeVisible();

    await page.getByRole("button", { name: "Relire avant d'envoyer" }).click();
    await expect(page.getByText(/soit 1 appareil\./)).toBeVisible();
    await page.getByRole("button", { name: "Confirmer l'envoi" }).click();
    await expect(page.getByRole("status")).toContainText("Annonce enregistrée");

    const historique = page.getByRole("list", { name: "Historique des annonces" });
    await expect(historique.getByText(titre)).toBeVisible({ timeout: 15_000 });

    // L'envoi différé a tourné après la réponse et posé son résultat.
    await expect
      .poll(
        async () =>
          (
            await db
              .from("annonces")
              .select("cible, appareils_vises, appareils_joints, envoyee_le")
              .eq("titre", titre)
              .single()
          ).data,
        { timeout: 20_000 }
      )
      .toMatchObject({ cible: "employeurs", appareils_vises: 1, appareils_joints: 0 });

    // Une double soumission dans la minute ne part pas deux fois.
    await page.getByLabel("Titre", { exact: true }).fill(`${titre} bis`);
    await page.getByLabel("Message", { exact: true }).fill("Doublon.");
    await page.getByRole("button", { name: "Relire avant d'envoyer" }).click();
    await page.getByRole("button", { name: "Confirmer l'envoi" }).click();
    // Dans la page : Next pose son propre role="alert" pour annoncer les navigations.
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Une annonce vient de partir");
    const { count } = await db
      .from("annonces")
      .select("id", { count: "exact", head: true })
      .eq("titre", `${titre} bis`);
    expect(count).toBe(0);
  });

  test("message à une personne : bandeau à la prochaine visite, refermé pour de bon", async ({
    page,
    browser,
  }) => {
    const nom = `Clarisse Bandeau ${Date.now() % 100000}`;
    await register(page, "candidate", nom);

    const adminPage = await (await browser.newContext()).newPage();
    await signInAdmin(adminPage, await createAdmin());
    await adminPage.goto("/fr/admin/message");
    await adminPage.getByLabel("Personne", { exact: true }).selectOption({ label: `${nom} — candidat` });
    await adminPage.getByLabel("Message", { exact: true }).fill("Votre dossier est complet : il passe en modération aujourd'hui.");
    await adminPage.getByRole("button", { name: "Envoyer" }).click();
    await expect(adminPage.getByRole("status")).toContainText("Message enregistré");

    // La candidate change de page : le bandeau apparaît sans rechargement.
    await page.goto("/fr");
    const bandeau = page.getByRole("region", { name: "Messages de l'équipe" });
    await expect(bandeau).toContainText("Votre dossier est complet", { timeout: 15_000 });
    await bandeau.getByRole("button", { name: "Fermer ce message" }).click();
    await expect(bandeau).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("region", { name: "Messages de l'équipe" })).toHaveCount(0);

    // L'administration voit que le message a été refermé.
    await adminPage.reload();
    const derniers = adminPage.getByRole("list", { name: "Derniers messages" });
    await expect(derniers.locator("li", { hasText: nom })).toContainText("refermé le");
  });

  test("assistance : la personne écrit, l'équipe répond, la bulle s'ouvre sur la réponse", async ({
    page,
    browser,
  }) => {
    const nom = `Grâce Assistance ${Date.now() % 100000}`;
    const email = uniqueEmail("candidate");

    // Arrivée sans être connectée : pas de bulle. Puis connexion pendant la
    // visite — la mise en page ne se remonte pas, la bulle doit apparaître.
    await page.goto("/fr");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /^Assistance/ })).toHaveCount(0);
    await register(page, "candidate", nom, email);
    await page.goto("/fr");

    await page.getByRole("button", { name: /^Assistance/ }).click();
    const bulle = page.getByRole("dialog", { name: "Assistance" });
    await bulle.getByLabel("Votre message").fill("Bonjour, je n'arrive pas à déposer ma pièce d'identité.");
    await bulle.getByRole("button", { name: "Envoyer" }).click();
    await expect(bulle.getByRole("log", { name: "Conversation avec l'équipe" })).toContainText(
      "déposer ma pièce"
    );

    const adminPage = await (await browser.newContext()).newPage();
    await signInAdmin(adminPage, await createAdmin());
    await expect(adminPage.getByRole("link", { name: /^Assistance — \d+ non lu/ })).toBeVisible({
      timeout: 15_000,
    });
    await adminPage.goto("/fr/admin/support");

    // Le nom apparaît dans la file et en tête de la conversation : chaque
    // recherche se limite à sa région.
    const file = adminPage.getByRole("navigation", { name: "File d'attente" });
    await file.getByRole("link", { name: new RegExp(nom) }).click();
    const conversation = adminPage.getByRole("region", { name: "Conversation" });
    await expect(conversation).toContainText("déposer ma pièce");
    await conversation.getByLabel("Votre réponse").fill("Envoyez-la en photo ici, nous la déposons pour vous.");
    await conversation.getByRole("button", { name: "Répondre" }).click();
    await expect(conversation).toContainText("Envoyez-la en photo", { timeout: 15_000 });
    await expect(file.getByRole("link", { name: new RegExp(nom) })).not.toContainText(/non lu/);

    // La cible de la notification « vous avez une réponse » : la bulle
    // s'ouvre d'emblée, réponse visible, et la pastille s'éteint.
    await page.goto("/fr?assistance=1");
    const bulleRouverte = page.getByRole("dialog", { name: "Assistance" });
    await expect(
      bulleRouverte.getByRole("log", { name: "Conversation avec l'équipe" })
    ).toContainText("Envoyez-la en photo", { timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Assistance", exact: true })).toBeVisible();

    // Fermée à la main sur cette même adresse, elle reste fermée.
    await bulleRouverte.getByRole("button", { name: "Fermer l'assistance" }).click();
    await expect(page.getByRole("dialog", { name: "Assistance" })).toHaveCount(0);
  });
});
