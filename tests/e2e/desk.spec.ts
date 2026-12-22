import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const credentials = JSON.parse(
  readFileSync(process.env.NORTHSTAR_E2E_CREDENTIALS ?? resolve(__dirname, "../../var/local-credentials.json"), "utf8"),
);

test("a customer message is investigated, checked and handed to a person", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/");
  await page.getByLabel("Username").fill(credentials.users.operator);
  await page.getByLabel("Password").fill(credentials.passwords.operator);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Use cases" })).toBeVisible();
  await expect(page.getByText("Two problems. First")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("try.png"), fullPage: true });
  const mobile = testInfo.project.name === "mobile";
  const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await noSideScroll();

  await page.getByRole("button", { name: "Results" }).click();
  await expect(page.getByRole("heading", { name: /messages fully right/ })).toBeVisible();
  await expect(page.getByText("What these numbers do not show")).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: testInfo.outputPath("scorecard.png"), fullPage: true });

  await page.getByRole("button", { name: "Inbox" }).click();
  await page.getByRole("button", { name: /^Kemi Adeyemi/ }).click();
  await expect(page.getByRole("heading", { name: "Kemi Adeyemi" })).toBeVisible();
  await noSideScroll();
  test.skip(await page.getByText("The local AI model is not running").isVisible(), "Needs the local model.");
  await page.getByRole("button", { name: /^Investigate/ }).first().click();
  await expect(page.getByRole("button", { name: "Investigating…" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Investigate again" })).toBeVisible({ timeout: 90_000 });
  const decisions = page.getByRole("region", { name: "Decisions" });
  await expect(decisions.getByRole("heading", { name: "Support missed a plan change" })).toBeVisible();
  await expect(decisions.getByRole("heading", { name: "Charged twice for the same thing" })).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: testInfo.outputPath("investigated.png") });
  if (!mobile) {
    await page.getByRole("button", { name: /Start the repair|Open the repair case/ }).click();
    await expect(page.getByRole("heading", { name: /^Kemi Adeyemi \w{4}$/ })).toBeVisible();
    await expect(page.getByText("From a support message")).toBeVisible();
  }
  expect(errors).toEqual([]);
});
