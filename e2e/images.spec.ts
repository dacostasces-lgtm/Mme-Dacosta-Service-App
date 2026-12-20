import { test, expect } from "@playwright/test";

/**
 * Les photos d'illustration sont servies telles quelles, sans l'optimiseur de
 * Vercel : son quota gratuit (5 000 transformations par mois) a été épuisé en
 * décembre 2026, et au-delà Vercel renvoie des erreurs au lieu des images.
 *
 * Ce test échoue si une image repasse par `/_next/image`, ou si l'une d'elles
 * ne se charge pas.
 */
test("les images de l'accueil se chargent sans l'optimiseur", async ({ page }) => {
  await page.goto("/fr");
  const images = page.locator("main img");
  await expect(images.first()).toBeVisible();

  // Les images en lazy-loading ne partent qu'à l'approche : on fait défiler
  // toute la page pour qu'elles soient toutes demandées.
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 400) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  const sources = await images.evaluateAll((els) =>
    els.map((el) => (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src)
  );
  expect(sources.length).toBeGreaterThan(5);
  for (const src of sources) expect(src).not.toContain("/_next/image");
  await expect
    .poll(() =>
      images.evaluateAll((els) =>
        els.every((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0)
      )
    )
    .toBe(true);
});
