/**
 * A camp's whole life on testnet, in Pixel 7 emulation, with real
 * transactions: keys, recovery file, PIN, friendbot as the exchange, the
 * camp deploy, the keeper's pass (ML-DSA-65 + LMS), the sweep and, with the
 * practice service, the keeper's buy, the rogue keeper and the take-out to
 * the practice exchange. Every owner signature shows the sign sheet: a pass
 * decoded from the call that is signed, a take-out read from its plan. axe
 * checks every sheet on the way.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

const practice = Boolean(process.env["PRACTICE_URL"]);
const REBALANCE = "/api/practice/rebalance";
const HOSTED = "https://practice.usebondfire.app";

async function axe(page: Page, where: string) {
  // @axe-core/playwright types a newer Page; the API it calls is the same in 1.63.
  const result = await new AxeBuilder({
    page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"],
  }).analyze();
  expect(result.violations.map((v) => `${where}: ${v.id} (${String(v.nodes.length)})`)).toEqual([]);
}

/** Presses "Hold to sign" for longer than its 0.8 s once it is enabled. */
async function hold(page: Page, scope: Page | Locator) {
  const button = scope.getByRole("button", { name: "Hold to sign" });
  await expect(button).toBeEnabled();
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (!box) throw new Error("no button box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1100);
  await page.mouse.up();
}

test("a camp from key to take-out on testnet", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // A pass is signed only once the practice service has moved the pool to its target. The
  // static build has no such route, so there the hosted service is asked.
  if (!practice) {
    await page.route(`**${REBALANCE}`, async (route) => {
      await route.fulfill({ response: await route.fetch({ url: HOSTED + REBALANCE }) });
    });
  }

  await page.goto("/");
  await expect(page.getByText("A little into US Treasuries, every week.")).toBeVisible();
  // The story in two lines, and the terms name the stand-in and who decides.
  await expect(page.getByText("A bot buys for you.", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Only you can take money out, with two post-quantum keys."),
  ).toBeVisible();
  await expect(page.getByText("New and not audited.")).toBeVisible();
  await expect(page.getByText(/the bond is pUSTRY, a practice stand-in/)).toBeAttached();
  if (practice)
    await expect(page.getByText(/Here the bot (asks|runs its fixed rule)/)).toBeAttached();
  await expect(page.getByText(/AI keeper/)).toHaveCount(0);
  await axe(page, "welcome");

  // 1. Keys, recovery file saved and opened again, PIN.
  await page.getByRole("button", { name: "Get started" }).click();
  const save = page.getByRole("button", { name: "Save file" });
  await expect(save).toBeVisible();
  await axe(page, "save key");
  // Nothing is stored yet, so the first step can be left again.
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(save).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
  const file = join(tmpdir(), `bondfire-e2e-${String(Date.now())}.json`);
  await download.saveAs(file);
  await page.locator("input[type=file]").setInputFiles(file);
  const pin = page.getByRole("textbox", { name: "Set a 6-digit PIN" });
  await expect(pin).toBeVisible();
  await axe(page, "pin");
  await pin.fill("135790");
  await page.getByRole("button", { name: "OK" }).click();

  // 2. Friendbot plays the exchange; the camp deploys by itself.
  const wood = page.getByRole("dialog", { name: "Add money" });
  await expect(wood).toBeVisible();
  await axe(page, "add money");
  await wood.getByText("Or send XLM or USDC yourself").click();
  await axe(page, "add money: the other ways");
  await wood.getByRole("button", { name: "Get free test money" }).click();
  await wood.getByRole("button", { name: "Close" }).click();

  // 3. The keeper's pass, then conversion and sweep with no tap.
  // "Sign a plan" before the first signature, "Plan" after it.
  const pass = page.getByRole("dialog", { name: /^(Sign a plan|Plan)$/ });
  await expect(pass).toBeVisible({ timeout: 180_000 });
  // The sheet opens at its top, with the first choice in view, while the camp's line still shows.
  await expect(pass.getByText("Your account is ready.")).toBeAttached();
  await expect(pass.getByText("How often")).toBeInViewport({ ratio: 1 });
  // What is signed and the button that signs it are in view too, also in a laptop's low window,
  // where the sheet scrolls: a form whose button is below the edge looks finished.
  const size = page.viewportSize();
  if (size !== null && size.width > 900) await page.setViewportSize({ width: 1366, height: 625 });
  await expect(pass.getByText(/^Up to \$10 a week/)).toBeInViewport({ ratio: 1 });
  await expect(pass.getByRole("button", { name: "Hold to sign" })).toBeInViewport({ ratio: 1 });
  if (size !== null) await page.setViewportSize(size);
  await axe(page, "plan");
  // It starts from every week, $10, dip buying off; another plan is chosen and signed here.
  await expect(pass.getByRole("radio", { name: "Weekly" })).toBeChecked();
  await expect(pass.getByRole("radio", { name: "$10" })).toBeChecked();
  await pass.getByText("More options").click();
  const dip = pass.getByRole("switch", { name: "Buy the dip" });
  await expect(dip).not.toBeChecked();
  await pass.getByRole("radio", { name: "Daily" }).click();
  await pass.getByRole("radio", { name: "$2" }).click();
  await dip.check();
  await expect(pass.getByText(/^Up to \$2 a day, and one more \$2 on a dip, until /)).toBeVisible();
  // An amount outside the chain's bounds cannot be signed.
  await pass.getByRole("radio", { name: "Other" }).click();
  await pass.getByRole("textbox", { name: "Whole dollars" }).fill("8");
  await expect(pass.getByRole("button", { name: "Hold to sign" })).toBeDisabled();
  await axe(page, "plan: amount refused");
  await pass.getByRole("radio", { name: "$2" }).click();
  await axe(page, "plan: every day with the dip");
  await hold(page, pass);
  const signing = page.getByRole("dialog", { name: "You are signing" });
  // On a failure, name what the app said: the pass sheet's and the page's alert lines.
  await test.step("first pass signed", async () => {
    try {
      await expect(signing.getByText("Up to $2 a day, and one more $2 on a dip")).toBeVisible();
      await expect(signing.getByText("Can't withdraw or send.")).toBeVisible();
      await expect(signing.getByText(/^First buy: can come at/)).toBeVisible();
      // The signing moment names both post-quantum schemes.
      await expect(
        signing.getByText("Signed with both post-quantum keys: ML-DSA-65 and LMS."),
      ).toBeVisible({ timeout: 180_000 });
      await expect(page.getByText("Plan signed")).toBeVisible({ timeout: 180_000 });
    } catch (e) {
      const alerts = await page.getByRole("alert").allTextContents();
      throw new Error(`first pass not signed; alerts: ${JSON.stringify(alerts)}`, { cause: e });
    }
  });
  // `Buy by rule now` follows only a run in which the model chose to wait.
  await expect(pass.getByRole("button", { name: "Buy by rule now" })).toHaveCount(0);
  // Until the first wood is in camp the keeper would find no fuel: the run waits, and says why.
  // A fast sweep can land before this check, so either state is right; the wait must not
  // offer the run.
  const woodWait = pass.getByText(/Your money is on its way in/);
  await expect(woodWait.or(page.getByText("The money is in your account."))).toBeVisible({
    timeout: 60_000,
  });
  if (await woodWait.isVisible())
    await expect(pass.getByRole("button", { name: "Run the bot now" })).toBeDisabled();
  await pass.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("The money is in your account.")).toBeVisible({ timeout: 240_000 });
  await expect(page.getByText(/(next buy|the bot's next run) · /)).toBeVisible({
    timeout: 120_000,
  });

  // Home shows the signed plan and how long the wood lasts.
  await expect(page.getByText("Up to $2 a day, and one more $2 on a dip")).toBeVisible();
  await expect(
    page.getByText(/^\$\d+\.\d{2} (lasts \d+ more buys?|is enough for one smaller buy)$/),
  ).toBeVisible();

  // The gift page for this camp: its own page, no keys, wallets labelled honestly.
  const campHref = await page.locator(".numbers a.big").getAttribute("href");
  const camp = /C[A-Z2-7]{55}/.exec(campHref ?? "")?.[0];
  expect(camp).toBeTruthy();
  const gift = await page.context().newPage();
  await gift.goto(practice ? `/c/${camp ?? ""}` : `/gift.html?c=${camp ?? ""}`);
  await expect(gift.getByRole("heading", { name: "Add money to this account" })).toBeVisible();
  await expect(gift.getByText("Gifts can't be undone.")).toBeVisible();
  await expect(gift.getByText(/Not tested by us/).first()).toBeVisible();
  await axe(gift, "gift page");
  await gift.close();

  await page.getByRole("button", { name: "Menu" }).click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  await menu.getByRole("button", { name: "Proof" }).click();
  for (const group of [
    "Owner key: two post-quantum signatures",
    "The bot: buys only, inside limits the chain enforces",
    "The asset",
  ])
    await expect(menu.getByRole("heading", { name: group })).toBeVisible();
  await expect(menu.getByRole("link", { name: "npm run proof" })).toBeVisible();
  await axe(page, "menu: proof");
  await menu.getByRole("button", { name: "Close" }).click();

  if (practice) {
    // 4-5. The real keeper, then the rogue keeper.
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(
      pass.getByText(/The bot (follows a fixed rule|asks .+, inside this plan)/),
    ).toBeVisible();
    await pass.getByRole("button", { name: "Run the bot now" }).click();
    await expect(pass.locator(".results li").first()).toContainText(/The bot (bought|is waiting)/, {
      timeout: 240_000,
    });
    // Without the service's `buyByRule` flag the button never shows.
    const health = (await (await page.request.get("/healthz")).json()) as { buyByRule?: unknown };
    if (health.buyByRule !== true)
      await expect(pass.getByRole("button", { name: "Buy by rule now" })).toHaveCount(0);
    await pass.getByRole("button", { name: "Pretend the bot is hacked" }).click();
    // Five requests, each refused by a named control or not run; the service's note follows them.
    const lines = pass.locator(".results li:not(.note)");
    await expect(lines).toHaveCount(5, { timeout: 120_000 });
    for (const line of await lines.allTextContents())
      expect(line).toMatch(
        /refused by (the spending limit|the swap guard|the account's rules|another check)|Not run/,
      );
    // A request that was not run is never counted as one that got through.
    await expect(page.getByText(/ of 5 rejected/)).toHaveCount(0);
    await pass.getByRole("button", { name: "Close" }).click();

    // 6. Take out to the practice exchange (memo required), as XLM.
    await expect(page.getByText(/[1-9]\d*\.\d{2} bonds/)).toBeVisible({ timeout: 120_000 });
    await page.getByRole("button", { name: "Take out" }).click();
    const out = page.getByRole("dialog", { name: "Take out" });
    await axe(page, "take out");
    // A sheet closed during the hold takes its action back: nothing is signed.
    await out.getByRole("textbox", { name: "Memo" }).fill("424242");
    const sign = out.getByRole("button", { name: "Hold to sign" });
    await expect(sign).toBeEnabled();
    await sign.scrollIntoViewIfNeeded();
    const at = await sign.boundingBox();
    if (at === null) throw new Error("no Hold to sign");
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    await expect(out).toBeHidden();
    await page.waitForTimeout(1200);
    await page.mouse.up();
    await expect(signing).toHaveCount(0);
    await page.getByRole("button", { name: "Take out" }).click();
    await out.getByRole("textbox", { name: "Memo" }).fill("424242");
    await hold(page, out);
    // The pool is shared: when its price moved since the sheet was read, the app signs
    // nothing and asks for another hold.
    const goes = signing.getByText(/Goes to exchange .*, memo 424242/);
    const again = out.getByText(/^Price changed: .* Hold again\.$/);
    for (let i = 0; i < 3; i++) {
      await expect(goes.or(again)).toBeVisible();
      if (await goes.isVisible()) break;
      await hold(page, out);
      await expect(again).toBeHidden();
    }
    await expect(goes).toBeVisible();
    // On a phone on its side too, what is signed is in view.
    const size = page.viewportSize();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(signing.locator("li, .lines > *").first()).toBeInViewport();
    if (size !== null) await page.setViewportSize(size);
    // Bonds, the sale, fuel (when the camp holds some): the count varies; the send is last,
    // then one line that counts the linked transactions.
    await expect(out.locator(".results li:not(.note)").last()).toContainText("memo 424242", {
      timeout: 240_000,
    });
    await expect(out.locator(".results li.note").last()).toContainText(/^Done: \d+ transactions?/);
  }
  expect(errors).toEqual([]);
});
