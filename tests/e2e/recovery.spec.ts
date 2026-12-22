import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const credentials = JSON.parse(
  readFileSync(process.env.NORTHSTAR_E2E_CREDENTIALS ?? resolve(__dirname, "../../var/local-credentials.json"), "utf8"),
);
// Resetting replaces shared simulator records, so a run against a disposable copy has to ask for it.
const allowReset = process.env.NORTHSTAR_E2E_ALLOW_RESET === "1";

async function signIn(page: import("@playwright/test").Page, username: string, password: string) {
  await page.goto("/");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Repairs", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Repairs", exact: true })).toBeVisible();
}

async function signOut(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  // Leaving before the server answers would restore a session that is being revoked.
  await expect(page.getByLabel("Username")).toBeVisible();
}

async function openAlex(page: import("@playwright/test").Page, person: "operator" | "approver") {
  await signIn(page, credentials.users[person], credentials.passwords[person]);
  await page.getByRole("row").filter({ hasText: "Alex Rivera" }).first().click();
  await expect(page.getByRole("heading", { name: "Alex Rivera" })).toBeVisible();
}

test("a second investigation keeps the first repair in history", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The full repair is checked on desktop; mobile checks the queue.");
  test.skip(!allowReset, "Set NORTHSTAR_E2E_ALLOW_RESET=1 only for a disposable copy.");
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await signIn(page, credentials.users.admin, credentials.passwords.admin);
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.getByRole("button", { name: "Demo controls" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Reset demo workspace" }).click();
  await expect(page.getByText("missing-update")).toBeVisible();
  await signOut(page);

  await openAlex(page, "operator");
  await page.getByRole("button", { name: "Investigate" }).click();
  await expect(page.getByText("propose_repair")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Approve repair" })).toHaveCount(0);
  await signOut(page);

  await openAlex(page, "approver");
  await page.getByLabel("Approval reason").fill("Checked both revisions in the browser test.");
  await page.getByRole("button", { name: "Approve repair" }).click();
  await expect(page.getByText("Incident resolved: yes")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Repair verified: yes")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("run-a-verified.png"), fullPage: true });
  const repaired = page.url();
  await signOut(page);

  // Run B reads two records that now agree. Run A's repair must not describe it.
  await signIn(page, credentials.users.operator, credentials.passwords.operator);
  await page.goto(repaired); // Earlier resets can leave other cases with the same name.
  await page.getByRole("button", { name: "Reopen" }).click();
  await page.getByRole("button", { name: "Investigate again" }).click();
  await expect(page.getByRole("heading", { name: "The plans already match" })).toBeVisible({ timeout: 30_000 });
  for (const visit of ["first view", "after refresh"]) {
    await test.step(visit, async () => {
      const snapshot = page.getByRole("region", { name: "Investigation snapshot" });
      await expect(snapshot.getByText("premium", { exact: true })).toHaveCount(2);
      await expect(page.getByText("No change is proposed by this investigation.")).toBeVisible();
      await expect(page.getByText("Repair verified")).toHaveCount(0);
      await expect(page.getByText("The support plan was changed")).toHaveCount(0);
      const history = page.getByRole("region", { name: "Earlier investigations" });
      await expect(history.getByText("basic → premium")).toBeVisible();
      await expect(history.getByRole("button")).toHaveCount(0);
    });
    await page.screenshot({ path: testInfo.outputPath(`run-b-${visit.replace(" ", "-")}.png`), fullPage: true });
    await page.reload();
  }
  expect(errors).toEqual([]);
});

test("a lost reply is recovered from its receipt with one write", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The recovery is checked once.");
  // Adds one fictional customer and resets nothing.
  await signIn(page, credentials.users.operator, credentials.passwords.operator);
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.getByRole("button", { name: "Demo controls" }).click();
  await expect(page.getByRole("button", { name: "Reset demo workspace" })).toHaveCount(0);
  await page.getByRole("button", { name: "Create a lost-reply case" }).click();
  const heading = page.getByRole("heading", { name: /^Morgan Vale/ });
  await expect(heading).toBeVisible();
  const customer = (await heading.textContent()) ?? "";
  await page.getByRole("button", { name: "Investigate" }).click();
  await expect(page.getByText("Waiting for an approver")).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath("waiting.png"), fullPage: true });
  await signOut(page);

  await signIn(page, credentials.users.approver, credentials.passwords.approver);
  await page.getByRole("row").filter({ hasText: customer }).click();
  await page.getByLabel("Approval reason").fill("CRM is newer and support has not changed.");
  await page.getByRole("button", { name: "Approve repair" }).click();
  const story = page.getByRole("region", { name: "What happened" });
  await expect(story.getByText("Both systems read again")).toBeVisible({ timeout: 30_000 });
  for (const view of ["live", "reloaded"]) {
    await test.step(view, async () => {
      await expect(story.getByText("Support answered with an error (HTTP 500)")).toBeVisible();
      await expect(story.getByText("Receipt found")).toBeVisible();
      await expect(story.getByText("Proof that this repair changed the record exactly once")).toBeVisible();
      await expect(story.getByText("0 → 1")).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve repair" })).toHaveCount(0);
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath(`lost-reply-${view}.png`), fullPage: true });
    await page.reload();
  }
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(story).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("mobile queue is reachable from the keyboard", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Viewport check.");
  await signIn(page, credentials.users.viewer, credentials.passwords.viewer);
  await page.getByRole("button", { name: "Repairs", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Repairs", exact: true })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Repairs" })).toBeVisible();
});

test("viewer cannot approve", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Permission copy is checked once.");
  await signIn(page, credentials.users.viewer, credentials.passwords.viewer);
  const row = page.getByRole("row").filter({ hasText: "Alex Rivera" }).first();
  if (await row.count()) {
    await row.click();
    await expect(page.getByRole("button", { name: "Approve repair" })).toHaveCount(0);
  }
});
