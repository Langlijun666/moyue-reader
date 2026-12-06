import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { build } from "vite";
import { mockStore } from "./fixtures/store.mjs";
import { serialVolumeFile, serialVolumeTransport, storedSerialVolumes } from "./fixtures/serialVolumes.mjs";

const origin = "http://localhost:1420";
const fixture = "/tests/fixtures/harness.html";
const sample = await readFile("public/sample.epub");
const { version: appVersion } = JSON.parse(await readFile("package.json", "utf8"));
let browser, output;

before(async () => {
  const candidates = [
    process.env.MOYUE_TEST_BROWSER,
    chromium.executablePath(),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
  ];
  const executablePath = candidates.find((file) => file && existsSync(file));
  assert.ok(executablePath, "Install Edge/Chromium or set MOYUE_TEST_BROWSER");
  output = await mkdtemp(path.join(os.tmpdir(), "moyue-regression-"));
  for (const mode of ["local", "online"]) {
    await build({
      mode: mode === "online" ? "online" : "production",
      configLoader: "runner", logLevel: "error",
      build: {
        outDir: path.join(output, mode),
        rolldownOptions: { input: ["index.html", fixture.slice(1)] },
      },
    });
  }
  browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-background-networking"] });
});

after(async () => {
  await browser?.close();
  if (output) await rm(output, { recursive: true, force: true });
});

async function withPage(run, { mode = "local", files, context = {} } = {}) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 880 }, deviceScaleFactor: 1, ...context });
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  await page.addInitScript((version) => {
    localStorage.setItem("moyue.lastSeenVersion.v1", version);
    localStorage.setItem("moyue.update.autoCheck.v1", "0");
    localStorage.setItem("moyue.backup.auto.v1", "0");
  }, appVersion);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/mock-files/") && files) return files(route, url.pathname);
    const root = path.join(output, mode);
    const file = path.join(root, url.pathname === "/" ? "index.html" : url.pathname);
    if (!file.startsWith(root + path.sep) || !existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ path: file });
  });
  try {
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function core(name) {
  let result;
  await withPage(async (page) => {
    await page.goto(origin + fixture);
    result = await page.evaluate(async (method) => window.regressions[method](), name);
  });
  return result;
}

test("IndexedDB reports an abort after request success and leaves no book", { timeout: 25_000 }, async () => {
  assert.deepEqual(await core("transactionRollback"), [true, true, false]);
});

test("serial checks preserve a known update while offline and reject stale checks after refollow", async () => {
  await withPage(async (page) => {
    await page.addInitScript(() => {
      window.replies = [];
      window.__TAURI_INTERNALS__ = { invoke: (command, { url }) => {
        if (command !== "fetch_store_page" || new URL(url).searchParams.get("q") !== "原书名") throw Error("wrong lookup");
        return new Promise((resolve, reject) => window.replies.push({ resolve, reject }));
      } };
      window.feed = (id, updated) => '<feed><entry><id>urn:wenku8articleid:' + id +
        '</id><title>原书名</title><author><name>Author</name></author><updated>' + updated +
        '</updated><link rel="acquisition" href="/epub/a.epub" /></entry></feed>';
    });
    await page.goto(origin + fixture);
    await page.evaluate(() => window.regressions.mountSerialShelf("2026-01-01"));
    await page.waitForFunction(() => window.serial);
    const key = "wenku8:17";
    await page.evaluate(() => window.serial.toggle(window.serialEntry));
    await page.waitForFunction(() => window.replies.length === 1);
    await page.evaluate(() => window.replies[0].resolve(window.feed("17", "2026-02-01")));
    await page.waitForFunction((key) => window.serial.follows[key]?.available, key);
    await page.evaluate((key) => { void window.serial.check(key); void window.serial.check(key); }, key);
    await page.waitForFunction(() => window.replies.length === 2);
    await page.evaluate(() => window.replies[1].reject(Error("offline")));
    await page.waitForFunction((key) => window.serial.errors[key] === "offline" && window.serial.follows[key].available, key);
    await page.evaluate((key) => { void window.serial.check(key); }, key);
    await page.waitForFunction(() => window.replies.length === 3);
    await page.evaluate(() => window.replies[2].resolve(window.feed("17", "")));
    await page.waitForFunction((key) => window.serial.follows[key].available && window.serial.follows[key].needsBaseline, key);
    await page.evaluate((key) => { void window.serial.check(key); }, key);
    await page.waitForFunction(() => window.replies.length === 4);
    await page.evaluate(() => window.replies[3].resolve(window.feed("17", "2025-12-01")));
    await page.waitForFunction((key) => window.serial.errors[key]?.includes("较早") && window.serial.follows[key].available, key);
    await page.evaluate((key) => { void window.serial.check(key); }, key);
    await page.waitForFunction(() => window.replies.length === 5);
    await page.evaluate(() => {
      window.serial.toggle(window.serialEntry);
      window.serial.toggle(window.serialEntry);
      window.replies[4].resolve(window.feed("17", "2026-03-01"));
    });
    await page.waitForFunction(() => window.replies.length === 6);
    await page.evaluate(() => window.replies[5].resolve(window.feed("18", "2026-04-01")));
    await page.waitForFunction((key) => window.serial.errors[key]?.includes("相同编号"), key);
    assert.equal(await page.evaluate((key) => window.serial.follows[key].available, key), false);
    await page.reload();
    await page.evaluate(() => window.regressions.mountSerialShelf());
    await page.waitForFunction(() => window.replies.length === 1);
    await page.evaluate(() => window.replies[0].resolve(window.feed("17", "2026-04-01")));
    await page.waitForFunction((key) => window.serial.follows[key]?.checkedAt, key);
    assert.deepEqual(await page.evaluate((key) => {
      const follow = window.serial.follows[key];
      return [follow.needsBaseline, follow.available];
    }, key), [true, false]);
  });
});

test("serial updates keep reading anchors, stack new volumes and roll back the entire set on failure", async () => {
  assert.deepEqual(await core("serialImportRegression"), {
    stale: true, textGrew: true, sameQuote: true, oldTextKept: true,
    rollback: true, epubGrew: true, editions: [3, 3], originalGroup: true,
    ids: ["kept-one", "kept-two", "new-2"], unchangedBytes: true, metadataPreserved: true,
    repeatChanged: false, repeatWrites: 0, addedParagraph: true, assetRefused: true, epubRewriteRefused: true,
  });
});

test("serial updates verify a legacy stack before linking and never restore a copy deleted during download", async () => {
  const result = await core("serialLegacyRegression");
  assert.deepEqual(result, {
    forcedPartial: true, rejectedDifferent: true, stillUnlinked: true, originalGroup: "legacy-split:legacy-01",
    preserved: Array(3).fill("legacy-split:legacy-01"), oldIds: ["legacy-01", "legacy-02"],
    sourceTitle: "岛记", hasRevision: false, rejectedRelink: true, wrongTxt: true, conflict: true, trashKept: true,
  });
});

test("a failed restore rolls back the database and reading progress and can be retried", { timeout: 25_000 }, async () => {
  assert.deepEqual(await core("backupRollback"), {
    failed: [true, true, true, false, 0, false, true], books: 2, fonts: 1, progress: "new",
    pins: ["local-pin", "first"], exportedPins: ["first"],
  });
});

test("the app rolls back an interrupted restore at startup before opening the library", { timeout: 25_000 }, async () => {
  await withPage(async (page) => {
    await page.goto(origin + fixture);
    await page.evaluate(() => window.regressions.prepareInterruptedRestore());
    await page.goto(origin);
    await page.getByRole("button", { name: "设置", exact: true }).waitFor();
    const saved = await page.evaluate(() => localStorage.getItem("moyue.progress.v1"));
    assert.deepEqual(JSON.parse(saved), { before: "original" });
  });
});

test("EPUB volumes preserve chapters, resources and stable IDs and reject loss of a spine entry", { timeout: 25_000 }, async () => {
  assert.deepEqual(await core("splitIdentity"), {
    content: [
      { chapters: ["one.xhtml", "two.xhtml"], includesResources: true },
      { chapters: ["three.xhtml"], includesResources: true },
    ],
    rejectedSparse: true, keptAnchored: true, matched: "legacy-id", stable: true,
  });
});

test("old volumes from separate imports stay separate and duplicate indices are left alone", { timeout: 25_000 }, async () => {
  assert.deepEqual(await core("legacyBatches"), {
    "batch-a-1": "legacy-split:batch-a-1", "batch-a-2": "legacy-split:batch-a-1",
    "batch-b-1": "legacy-split:batch-b-1", "batch-b-2": "legacy-split:batch-b-1",
    "ambiguous-first": null, "ambiguous-duplicate": null, "ambiguous-second": null,
  });
});

test("Online stacks existing generated volumes and preserves a separate book and its existing reading data", { timeout: 35_000 }, async () => {
  await withPage(async (page) => {
    await page.goto(origin + fixture);
    const progress = await page.evaluate(() => window.regressions.prepareLegacyVolumes());
    await page.goto(origin);
    const stack = page.getByRole("button", { name: "旧版测试小说，共 2 卷", exact: true });
    await stack.waitFor();
    await page.getByText("旧版测试小说 卷03 · 第03卷序章", { exact: true }).waitFor();
    await stack.click();
    const picker = page.getByRole("dialog", { name: "旧版测试小说 分卷" });
    await picker.waitFor();
    assert.deepEqual(await picker.locator(".volume-picker__number").allTextContents(), ["01", "02"]);
    await picker.getByRole("button", { name: /第01卷序章/ }).click();
    await page.locator(".reader__title").filter({ hasText: "第01卷序章" }).waitFor();
    await page.waitForFunction(() => {
      const saved = JSON.parse(localStorage.getItem("moyue.progress.v1") || "{}");
      return saved["legacy-01"]?.cfi?.startsWith("epubcfi(") &&
        [...document.querySelectorAll(".reader iframe")].some((frame) =>
          frame.contentDocument?.body?.textContent?.includes("旧分卷正文"));
    });
    await page.getByRole("button", { name: "回到书架", exact: true }).click();
    await stack.waitFor();
    await stack.click();
    await picker.getByRole("button", { name: /第01卷序章/ }).click();
    await page.getByRole("button", { name: "回到书架", exact: true }).click();
    await stack.waitFor();
    await page.reload();
    await stack.waitFor();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("moyue.progress.v1")));
    assert.deepEqual(saved["legacy-02"], progress);
    assert.ok(!Object.keys(saved).some((key) => key.startsWith("legacy-split:")));
  }, { mode: "online" });
});

for (const mode of ["local", "online"]) {
  test(`${mode} continues the last-read volume directly from the shelf`, { timeout: 30_000 }, async () => {
    await withPage(async (page) => {
      await page.goto(origin + fixture);
      await page.evaluate(() => window.regressions.prepareLegacyVolumes());
      await page.goto(origin);
      const resume = page.getByRole("button", { name: /继续阅读/ });
      await resume.getByText("原有位置").waitFor();
      assert.equal(await resume.getByText("30%", { exact: true }).count(), 1);
      await resume.click();
      await page.locator(".reader__title").filter({ hasText: "第02卷序章" }).waitFor();
      assert.equal(await page.getByRole("dialog", { name: /分卷/ }).count(), 0);
    }, { mode });
  });

  test(`${mode} quickly opens a specific volume from the shelf and from inside an EPUB`, { timeout: 35_000 }, async () => {
    await withPage(async (page) => {
      await page.goto(origin + fixture);
      await page.evaluate(() => window.regressions.prepareLegacyVolumes());
      await page.goto(origin);
      const quickButton = page.getByRole("button", { name: "快速打开", exact: true });
      const dialog = page.getByRole("dialog", { name: "快速打开" });
      const search = dialog.getByRole("combobox", { name: "搜索本地书籍" });
      const stack = page.getByRole("button", { name: "旧版测试小说，共 2 卷", exact: true });
      await stack.waitFor();
      await quickButton.focus();
      await page.keyboard.press("Control+k");
      await search.waitFor();
      assert.equal(await search.evaluate((element) => element === document.activeElement), true);
      await search.press("Tab");
      await page.keyboard.press("Control+k");
      assert.equal(await search.evaluate((element) => element === document.activeElement), true);
      await search.press("Escape");
      assert.equal(await quickButton.evaluate((element) => element === document.activeElement), true);

      await quickButton.click();
      await search.fill("旧版测试小说-卷01");
      assert.equal(await dialog.getByRole("option").count(), 1);
      await search.press("Enter");
      const title = page.locator(".reader__title");
      await title.filter({ hasText: "第01卷序章" }).waitFor();
      await page.frameLocator(".reader iframe").getByText("旧分卷正文。").click();
      await page.keyboard.press("Control+k");
      await search.fill("旧版测试小说");
      assert.equal(await dialog.getByRole("option").count(), 3);
      const options = dialog.getByRole("option");
      await search.press("ArrowDown");
      assert.equal(await options.nth(1).getAttribute("aria-selected"), "true");
      await search.press("ArrowUp");
      assert.equal(await options.nth(0).getAttribute("aria-selected"), "true");
      await search.fill("第02卷序章");
      await search.press("Enter");
      await title.filter({ hasText: "第02卷序章" }).waitFor();
      assert.equal(await page.getByRole("dialog", { name: /分卷/ }).count(), 0);
    }, { mode });
  });

  test(`${mode} pins a volume stack across shelf layouts, filters and reloads`, { timeout: 35_000 }, async () => {
    await withPage(async (page) => {
      await page.goto(origin + fixture);
      await page.evaluate(async () => {
        await window.regressions.prepareLegacyVolumes();
        localStorage.setItem("moyue.sort.v1", "added");
        localStorage.setItem("moyue.categories.v1", JSON.stringify({
          categories: [{ id: "other", name: "单本分类" }],
          assignments: { "ordinary-03": ["other"] },
        }));
      });
      await page.goto(origin);
      const stackPin = page.getByRole("button", { name: "置顶《旧版测试小说》", exact: true });
      await stackPin.waitFor();
      const gridTitles = page.locator(".full-shelf__grid h3");
      assert.deepEqual(await gridTitles.allTextContents(), ["旧版测试小说 卷03 · 第03卷序章", "旧版测试小说"]);
      await stackPin.press("Space");
      assert.equal(await stackPin.getAttribute("aria-pressed"), "true");
      assert.deepEqual(await gridTitles.allTextContents(), ["旧版测试小说", "旧版测试小说 卷03 · 第03卷序章"]);
      assert.equal(await page.getByRole("dialog", { name: /分卷/ }).count(), 0);

      await page.reload();
      await stackPin.waitFor();
      assert.equal(await stackPin.getAttribute("aria-pressed"), "true");
      await page.getByRole("button", { name: "切换为列表模式" }).click();
      const rowTitles = page.locator(".shelf-list h3");
      assert.deepEqual(await rowTitles.allTextContents(), ["旧版测试小说", "旧版测试小说 卷03 · 第03卷序章"]);
      await page.getByRole("button", { name: "分类", exact: true }).click();
      await page.getByRole("button", { name: /单本分类/ }).click();
      assert.deepEqual(await rowTitles.allTextContents(), ["旧版测试小说 卷03 · 第03卷序章"]);
      await page.getByRole("button", { name: "全部", exact: true }).click();
      const filter = page.getByRole("textbox", { name: "筛选书架" });
      await filter.fill("第03卷序章");
      assert.deepEqual(await rowTitles.allTextContents(), ["旧版测试小说 卷03 · 第03卷序章"]);
      await filter.clear();
      await stackPin.click();
      assert.equal(await stackPin.getAttribute("aria-pressed"), "false");
      assert.deepEqual(await rowTitles.allTextContents(), ["旧版测试小说 卷03 · 第03卷序章", "旧版测试小说"]);
    }, { mode });
  });

  test(`${mode} keeps shelf actions separate from opening the book in both layouts`, { timeout: 35_000 }, async () => {
    await withPage(async (page) => {
      const button = (name) => page.getByRole("button", { name, exact: true });
      await page.goto(origin);
      await page.getByRole("heading", { name: "书架还是空的" }).waitFor();
      assert.equal(await button("导入书籍").count(), 1);
      assert.equal(await page.getByRole("textbox", { name: "筛选书架" }).count(), 0);

      await page.goto(origin + fixture);
      await page.evaluate(() => window.regressions.prepareLegacyVolumes());
      await page.goto(origin);
      await page.setViewportSize({ width: 900, height: 620 });
      const name = "旧版测试小说 卷03 · 第03卷序章";
      const more = button(`《${name}》的更多操作`);
      await more.waitFor();
      await more.focus();
      await more.press("Space");
      assert.equal(await more.getAttribute("aria-expanded"), "true");
      await page.keyboard.press("Tab");
      assert.equal(await button("加入分类").evaluate((element) => element === document.activeElement), true);
      await page.keyboard.press("Escape");
      assert.equal(await more.getAttribute("aria-expanded"), "false");
      assert.equal(await more.evaluate((element) => element === document.activeElement), true);

      await more.click();
      await button("加入分类").click();
      const categoryDialog = page.getByRole("dialog", { name: "把书加入分类" });
      await categoryDialog.waitFor();
      assert.equal(await page.locator(".reader__title").count(), 0);
      await categoryDialog.getByRole("button", { name: "关闭分类选择", exact: true }).click();

      await button("切换为列表模式").click();
      const row = page.locator(".shelf-row").filter({ has: button(name) });
      assert.equal(await row.getByText("未读", { exact: true }).count(), 1);
      await more.click();
      const chooser = page.waitForEvent("filechooser");
      await button("更换封面").click();
      await (await chooser).setFiles("public/favicon.png");
      await row.locator(".book-cover--image img").waitFor();
      assert.equal(await page.locator(".reader__title").count(), 0);

      await more.click();
      let confirmation = "";
      page.once("dialog", async (dialog) => {
        confirmation = dialog.message();
        await dialog.dismiss();
      });
      await button("从书架移除").click();
      assert.match(confirmation, /旧版测试小说.*移除/);
      const cover = await row.locator(".shelf-row__cover").boundingBox();
      assert.ok(cover);
      await page.mouse.click(cover.x + cover.width / 2, cover.y + cover.height / 2);
      await page.locator(".reader__title").filter({ hasText: "第03卷序章" }).waitFor();
    }, { mode });
  });
}

test("legacy TXT anchors still select the same words and preserve source lines in the body", { timeout: 25_000 }, async () => {
  const result = await core("txtAnchor");
  assert.ok(result.quote.length > 0);
  assert.equal(result.newQuote, result.quote);
  assert.equal(result.moved, true);
  assert.equal(result.preservedSource, true);
});

test("a stopped speech session cannot replace the next session or reuse audio at another speed", { timeout: 25_000 }, async () => {
  assert.deepEqual(await core("neuralSessions"), {
    old: "old.wav", outdated: "cancelled", next: "new-1.wav", duplicate: true, faster: "new-1.5.wav",
    calls: [["old", 1], ["new", 1], ["new", 1.5]],
  });
});

test("a delayed PDF page cannot overwrite the new page, and loading tasks are destroyed", { timeout: 35_000 }, async () => {
  await withPage(async (page) => {
    await page.goto(origin + fixture);
    await page.evaluate(async () => { window.pdf = await window.regressions.mountDelayedPdf(); });
    await page.waitForFunction(() => window.pdf.waiting());
    await page.getByRole("button", { name: "下一页" }).click();
    await page.getByRole("button", { name: "放大" }).click();
    await page.waitForFunction(() => document.querySelector(".pdf-reader__canvas")?.style.width === "270px");
    await page.evaluate(() => window.pdf.release());
    await page.waitForFunction(() => window.pdf.delivered());
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    assert.equal(await page.locator(".pdf-reader__canvas").evaluate((canvas) => canvas.style.width), "270px");
    const progress = await page.evaluate(() => window.pdf.progress());
    assert.deepEqual([...new Set(progress)], ["pdf:2"]);
    await page.evaluate(() => window.pdf.destroy());
    await page.waitForFunction(() => window.pdf.destroyed() === 3);
  });
});

test("PDF retains the drawn page while the next page is rendering", async () => {
  await withPage(async (page) => {
    await page.goto(origin + fixture);
    await page.evaluate(async () => { window.pdf = await window.regressions.mountDelayedPdf(true); });
    const canvas = page.locator(".pdf-reader__canvas");
    await page.waitForFunction(() => window.pdf.progress().includes("pdf:1"));
    const firstPage = await canvas.evaluate((node) => node.toDataURL());
    await page.getByRole("button", { name: "下一页" }).click();
    await page.waitForFunction(() => window.pdf.waiting());
    assert.equal(await canvas.evaluate((node) => node.toDataURL()), firstPage);
    assert.equal(await page.getByRole("status").textContent(), "正在绘制页面…");
    await page.evaluate(() => window.pdf.release());
    await page.waitForFunction(() => window.pdf.progress().includes("pdf:2"));
    assert.notEqual(await canvas.evaluate((node) => node.toDataURL()), firstPage);
    await page.evaluate(() => window.pdf.destroy());
  });
});

test("a PDF spread keeps its unfinished second canvas hidden", async () => {
  await withPage(async (page) => {
    await page.goto(origin + fixture);
    await page.evaluate(async () => { window.pdf = await window.regressions.mountDelayedPdf(true); });
    await page.waitForFunction(() => window.pdf.progress().includes("pdf:1"));
    await page.getByRole("button", { name: "单页", exact: true }).click();
    await page.waitForFunction(() => window.pdf.waiting());
    const pages = page.locator(".pdf-reader__page");
    assert.equal(await pages.count(), 2);
    assert.equal(await pages.first().isVisible(), true);
    assert.equal(await pages.last().isVisible(), false);
    await page.evaluate(() => window.pdf.release());
    await pages.last().waitFor({ state: "visible" });
    assert.equal(await pages.last().locator("canvas").evaluate((canvas) => canvas.style.width), "240px");
    await page.evaluate(() => window.pdf.destroy());
  });
});

const turnChapters = ["第一章 起步", "第二章 路口", "第三章 溪边", "第四章 归途", "第五章 灯火"];

async function openTurnBook(page, pageEffect, paragraphs = [], readingMode = "paginated") {
  await page.addInitScript((settings) => localStorage.setItem("moyue.settings.v1", JSON.stringify(settings)),
    { readingMode, pageEffect, columns: 1 });
  await page.goto(origin);
  const book = turnChapters.map((chapter, i) => `${chapter}\n\n${paragraphs[i] ?? "这一章只有一段短文。"}`).join("\n\n");
  await page.locator('input[type=file][multiple]').setInputFiles({
    name: "翻页测试.txt", mimeType: "text/plain", buffer: Buffer.from(book),
  });
  const chapter = page.locator(".reader__chapter-label");
  await chapter.filter({ hasText: turnChapters[0] }).waitFor();
  return chapter;
}

test("rapid desktop page turns remain ordered with motion disabled", { timeout: 35_000 }, async () => {
  for (const [effect, reducedMotion] of [["none", "no-preference"], ["sweep", "reduce"], ["curl", "reduce"], ["slide", "reduce"]]) {
    await withPage(async (page) => {
      const chapter = await openTurnBook(page, effect);
      await page.evaluate(() => {
        window.pageFlipCount = 0;
        const viewport = document.querySelector(".reader__viewport");
        const animate = viewport.animate.bind(viewport);
        viewport.animate = (...args) => { window.pageFlipCount++; return animate(...args); };
        if (document.startViewTransition) {
          const transition = document.startViewTransition.bind(document);
          document.startViewTransition = (...args) => { window.pageFlipCount++; return transition(...args); };
        }
        new MutationObserver((records) => {
          for (const record of records) for (const node of record.addedNodes) {
            if (node instanceof Element && node.matches(".page-flip")) window.pageFlipCount += 1;
          }
        }).observe(document.querySelector(".reader__stage"), { childList: true, subtree: true });
        // The first two turns reach the start of the book before three advances.
        for (const key of ["ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight", "ArrowRight"]) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key }));
        }
      });
      await chapter.filter({ hasText: turnChapters[3] }).waitFor();
      await page.locator(".reader__viewport").dispatchEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
      await chapter.filter({ hasText: turnChapters[4] }).waitFor();
      await page.evaluate(() => {
        for (const key of ["ArrowRight", "ArrowRight", "ArrowLeft"]) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key }));
        }
      });
      await chapter.filter({ hasText: turnChapters[3] }).waitFor();
      assert.equal(await page.evaluate(() => window.pageFlipCount), 0);
    }, { mode: effect === "curl" ? "online" : "local", context: { reducedMotion } });
  }
});

async function pauseTurnAnimations(page) {
  await page.evaluate(() => {
    const viewport = document.querySelector(".reader__viewport");
    const animate = Element.prototype.animate;
    window.turnAnimations = [];
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (viewport.contains(this)) {
        animation.pause();
        animation.currentTime = 0;
        window.turnAnimations.push(animation);
      }
      return animation;
    };
  });
}

test("an active slide, fade or zoom never holds back the next page", { timeout: 35_000 }, async () => {
  for (const effect of ["slide", "fade", "zoom"]) {
    await withPage(async (page) => {
      const chapter = await openTurnBook(page, effect);
      await pauseTurnAnimations(page);
      await page.keyboard.press("ArrowRight");
      await chapter.filter({ hasText: turnChapters[1] }).waitFor();
      await page.waitForFunction(() => window.turnAnimations.length === 1);
      await page.keyboard.press("ArrowRight");
      await chapter.filter({ hasText: turnChapters[2] }).waitFor();
      await page.waitForFunction(() => window.turnAnimations[0].playState === "idle");
    }, { mode: effect === "zoom" ? "online" : "local" });
  }
});

test("a zoomed page saves the same EPUB anchor as an instant turn deep inside a chapter", { timeout: 35_000 }, async () => {
  const text = Array.from({ length: 160 }, (_, i) =>
    `第${i + 1}个路标。风从两侧的田野吹来，我们沿着溪边慢慢走。远处的房子越来越近，屋子的门窗都敞开着。`).join("\n\n");
  const positions = {};
  for (const effect of ["none", "zoom"]) {
    await withPage(async (page) => {
      const chapter = await openTurnBook(page, effect, [text]);
      if (effect === "zoom") await pauseTurnAnimations(page);
      const saved = await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem("moyue.progress.v1") || "{}"))[0]?.cfi);
      const anchors = [await saved.jsonValue()];
      for (let turn = 1; turn <= 8; turn++) {
        const left = await page.locator(".reader__viewport .epub-container").evaluate((node) => node.scrollLeft);
        await page.keyboard.press("ArrowRight");
        if (effect === "zoom") await page.waitForFunction((count) => window.turnAnimations.length >= count, turn);
        await page.waitForFunction((previous) => document.querySelector(".reader__viewport .epub-container").scrollLeft > previous, left);
        // epub.js measures again on the rendering frames following the scroll.
        anchors.push(await page.evaluate(async () => {
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
          return Object.values(JSON.parse(localStorage.getItem("moyue.progress.v1")))[0].cfi;
        }));
      }
      assert.ok((await chapter.textContent()).includes(turnChapters[0]));
      positions[effect] = anchors;
    });
  }
  assert.equal(new Set(positions.none).size, 9);
  assert.deepEqual(positions.zoom, positions.none);
});

test("the light sweep reverses direction and leaves the text stationary", async () => {
  await withPage(async (page) => {
    const chapter = await openTurnBook(page, "sweep");
    await page.evaluate(() => {
      const viewport = document.querySelector(".reader__viewport");
      const animate = viewport.animate.bind(viewport);
      window.sweeps = [];
      viewport.animate = (...args) => {
        const animation = animate(...args);
        window.sweeps.push(animation);
        return animation;
      };
    });
    for (const [i, key] of ["ArrowRight", "ArrowLeft"].entries()) {
      await page.keyboard.press(key);
      await chapter.filter({ hasText: turnChapters[1 - i] }).waitFor();
      await page.waitForFunction((count) => window.sweeps.length === count, i + 1);
    }
    const effects = await page.evaluate(() => window.sweeps.map(({ effect }) => ({
      pseudo: effect.pseudoElement, from: effect.getKeyframes()[0].transform,
    })));
    assert.deepEqual(effects, [
      { pseudo: "::after", from: "translateX(60%)" },
      { pseudo: "::after", from: "translateX(-60%)" },
    ]);
  });
});

test("scroll reading keeps fine wheel motion and Page Up retraces Page Down", async () => {
  await withPage(async (page) => {
    const longChapter = Array.from({ length: 85 }, (_, i) => `第${i + 1}排，在纸上留一行字。`).join("\n\n");
    await openTurnBook(page, "none", [longChapter], "scroll");
    const scroller = page.locator(".reader__viewport .epub-container");
    await page.waitForFunction(() => {
      const node = document.querySelector(".reader__viewport .epub-container");
      return node && node.scrollHeight > node.clientHeight * 2;
    });
    const [before, afterWheel] = await scroller.evaluate((node) => {
      const before = node.scrollTop;
      for (let i = 0; i < 8; i++) {
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: 0.5, bubbles: true, cancelable: true }));
      }
      return [before, node.scrollTop];
    });
    assert.equal(afterWheel - before, 4);
    await page.keyboard.press("PageDown");
    const [afterPageDown, height] = await scroller.evaluate((node) => [node.scrollTop, node.clientHeight]);
    assert.ok(Math.abs(afterPageDown - afterWheel - height * 0.85) <= 1);
    await page.keyboard.press("PageUp");
    assert.ok(Math.abs(await scroller.evaluate((node) => node.scrollTop) - afterWheel) <= 1);
  });
});

test("the paper turn captures actual EPUB ink and returns to the same page inside a chapter", { timeout: 35_000 }, async () => {
  await withPage(async (page) => {
    const longChapter = Array.from({ length: 45 }, (_, i) => `路标${i + 1}。风从两侧的田野吹来，我们沿着溪边慢慢走。`).join("\n\n");
    const chapter = await openTurnBook(page, "curl", [undefined, longChapter]);
    // Hold the outgoing face flat so its pixels can be compared after the old iframe is gone.
    const styles = await page.addStyleTag({ content: `
      :root[data-turn-playing]::view-transition-image-pair(reader-page) { animation-play-state: paused !important; }
    ` });
    const clip = await page.evaluate(() => {
      const frame = document.querySelector(".reader__viewport iframe");
      const doc = frame.contentDocument;
      const stamp = doc.createElement("div");
      stamp.style.cssText = "position:fixed;top:60px;left:80px;width:20px;height:20px;background:#c4285a;z-index:1000";
      doc.body.append(stamp);
      const local = stamp.getBoundingClientRect();
      const outer = frame.getBoundingClientRect();
      return { x: Math.round(outer.left + local.left + 8), y: Math.round(outer.top + local.top + 8), width: 4, height: 4 };
    });
    const ink = await page.screenshot({ clip });
    await page.evaluate(() => {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = (...args) => {
        window.paperTurn = start(...args);
        return window.paperTurn;
      };
    });
    await page.keyboard.press("ArrowRight");
    await chapter.filter({ hasText: turnChapters[1] }).waitFor();
    await page.evaluate(() => window.paperTurn.ready);
    assert.deepEqual(await page.screenshot({ clip }), ink, "the compositor retained the outgoing iframe pixels");
    await styles.evaluate((node) => node.remove());
    await page.evaluate(() => window.paperTurn.finished);
    assert.notDeepEqual(await page.screenshot({ clip }), ink);
    assert.equal(await page.locator("[data-reader-turn], [data-turn-playing], [data-capture-page]").count(), 0);

    const scroller = page.locator(".reader__viewport .epub-container");
    assert.equal(await scroller.evaluate((node) => node.scrollLeft), 0);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector(".reader__viewport .epub-container").scrollLeft > 0);
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => document.querySelector(".reader__viewport .epub-container").scrollLeft === 0);
    assert.ok((await chapter.textContent()).includes(turnChapters[1]));
    await page.keyboard.press("ArrowLeft");
    await chapter.filter({ hasText: turnChapters[0] }).waitFor();
  });
});

test("paper turns still navigate in a browser without page snapshots", async () => {
  await withPage(async (page) => {
    await page.addInitScript(() => Object.defineProperty(document, "startViewTransition", { value: undefined }));
    const chapter = await openTurnBook(page, "curl");
    await page.keyboard.press("ArrowRight");
    await chapter.filter({ hasText: turnChapters[1] }).waitFor();
    await page.keyboard.press("ArrowLeft");
    await chapter.filter({ hasText: turnChapters[0] }).waitFor();
  });
});

test("Local opens and restores a real EPUB; Ctrl+B still toggles the reader layout", { timeout: 45_000 }, async () => {
  await withPage(async (page) => {
    await page.goto(origin);
    await page.getByRole("button", { name: "设置", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "书城" }).count(), 0);
    await page.locator('input[type=file][multiple]').setInputFiles({
      name: "fixture.epub", mimeType: "application/epub+zip", buffer: sample,
    });
    await page.locator(".reader__title").filter({ hasText: "慢读的理由" }).waitFor();
    await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem("moyue.progress.v1") || "{}"))
      .some(({ cfi }) => cfi.startsWith("epubcfi(")));
    await page.getByRole("button", { name: "目录", exact: true }).click();
    await page.getByRole("button", { name: "一间朝南的书房", exact: true }).click();
    await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem("moyue.progress.v1") || "{}"))
      .some(({ chapter, cfi }) => chapter === "一间朝南的书房" && cfi.startsWith("epubcfi(")));
    await page.reload();
    await page.getByRole("button", { name: /慢读的理由/ }).first().click();
    await page.locator(".reader__chapter-label").filter({ hasText: "一间朝南的书房" }).waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll(".reader iframe")].some((frame) => {
      const frameBounds = frame.getBoundingClientRect();
      const view = document.querySelector(".reader__viewport")?.getBoundingClientRect();
      return frame.contentDocument?.querySelector("h1")?.textContent?.includes("一间朝南的书房") &&
        frameBounds.height > 0 && (!view || (frameBounds.bottom > view.top && frameBounds.top < view.bottom));
    }));
    const initiallyHidden = await page.locator(".app").evaluate((app) => app.classList.contains("app--sidebar-hidden"));
    await page.keyboard.press("Control+b");
    await page.waitForFunction((hidden) =>
      document.querySelector(".app").classList.contains("app--sidebar-hidden") !== hidden, initiallyHidden);
  }, { context: { viewport: { width: 1250, height: 620 } } });
});

test("Desktop readers share navigation and floating EPUB settings keep the reading view in place", { timeout: 45_000 }, async () => {
  await withPage(async (page) => {
    await page.goto(origin);
    const importInput = page.locator('input[type=file][multiple]');
    await importInput.setInputFiles({ name: "fixture.epub", mimeType: "application/epub+zip", buffer: sample });
    const toolbar = page.locator(".reader__topbar, .pdf-reader__head");
    const action = (name) => toolbar.getByRole("button", { name, exact: true });
    await action("目录").click();
    await page.getByRole("button", { name: "一间朝南的书房", exact: true }).click();
    const chapter = page.locator(".reader__chapter-label");
    await chapter.filter({ hasText: "一间朝南的书房" }).waitFor({ state: "attached" });
    const navigationPositions = () => Promise.all(["回到书架", "目录", "全文搜索"].map((name) => action(name).boundingBox()));
    const epubNav = await navigationPositions();

    const more = action("更多阅读操作");
    await more.press("Space");
    await action("更换封面").waitFor();
    await action("音乐").waitFor();
    await action("听书").waitFor();
    await more.press("Escape");
    assert.equal(await action("更换封面").count(), 0);

    const viewport = page.locator(".reader__viewport");
    const currentChapter = "一间朝南的书房";
    const position = () => page.evaluate((name) => Object.values(JSON.parse(localStorage.getItem("moyue.progress.v1") || "{}"))
      .find(({ chapter }) => chapter === name)?.cfi, currentChapter);
    await page.waitForFunction((name) => Object.values(JSON.parse(localStorage.getItem("moyue.progress.v1") || "{}"))
      .some(({ chapter, cfi }) => chapter === name && cfi.startsWith("epubcfi(")), currentChapter);
    const currentFrame = await page.waitForFunction((name) => [...document.querySelectorAll(".reader__viewport iframe")].find((frame) =>
      frame.contentDocument?.querySelector("h1")?.textContent?.includes(name),
    )?.contentDocument, currentChapter);
    const anchor = await position();
    const full = await viewport.boundingBox();
    const settings = page.getByRole("dialog", { name: "阅读设置" });
    await action("阅读设置").click();
    const box = await settings.boundingBox();
    assert.ok(full.x < box.x && box.x < full.x + full.width);
    assert.equal(await settings.evaluate((panel) => getComputedStyle(panel).position), "absolute");
    assert.equal(await page.locator(".drawer-backdrop").count(), 0);
    const assertStableReadingView = async () => {
      assert.deepEqual(await viewport.boundingBox(), full);
      assert.equal(await viewport.evaluate((view, doc) => [...view.querySelectorAll("iframe")]
        .some((frame) => frame.contentDocument === doc), currentFrame), true);
      assert.equal(await position(), anchor);
    };
    await settings.evaluate((panel) => Promise.allSettled(panel.getAnimations().map((animation) => animation.finished)));
    await assertStableReadingView();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await assertStableReadingView();
    await currentFrame.dispose();

    await action("阅读设置").click();
    const font = settings.getByRole("slider", { name: "字号" });
    const line = settings.getByRole("slider", { name: "行距" });
    await font.press("ArrowRight");
    await line.press("ArrowRight");
    const fontSize = Number(await font.inputValue());
    const lineHeight = Number(await line.inputValue());
    await page.waitForFunction(({ fontSize, lineHeight }) => [...document.querySelectorAll(".reader__viewport iframe")].some((frame) => {
      const doc = frame.contentDocument;
      if (!doc?.querySelector("h1")?.textContent?.includes("一间朝南的书房")) return false;
      const css = doc.defaultView.getComputedStyle(doc.body);
      return parseFloat(css.fontSize) === fontSize && Math.abs(parseFloat(css.lineHeight) / fontSize - lineHeight) < 0.02;
    }), { fontSize, lineHeight });
    await line.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await chapter.filter({ hasText: "一间朝南的书房" }).waitFor({ state: "attached" });
    assert.deepEqual(await viewport.boundingBox(), full);

    await action("阅读设置").click();
    await settings.getByRole("button", { name: /左右翻页/ }).click();
    await page.locator(".reader--paginated").waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll(".reader__viewport iframe")].some((frame) =>
      frame.contentDocument?.querySelector("h1")?.textContent?.includes("一间朝南的书房"),
    ));
    await action("阅读设置").click();
    await settings.waitFor({ state: "hidden" });
    await page.waitForFunction(() => {
      const view = document.querySelector(".reader__viewport");
      const reading = view.querySelector(".epub-container");
      return reading && Math.abs(view.clientWidth - reading.clientWidth) <= 1 &&
        [...reading.querySelectorAll("iframe")].some((frame) =>
          frame.contentDocument?.querySelector("h1")?.textContent?.includes("一间朝南的书房"),
        );
    });

    await action("划线与笔记").click();
    await action("全文搜索").click();
    await page.getByRole("textbox", { name: "搜索书内内容" }).waitFor();
    await action("回到书架").click();
    await importInput.setInputFiles("tests/fixtures/searchable.pdf");
    await page.locator(".pdf-reader__title").waitFor();
    const pdfNav = await navigationPositions();
    assert.deepEqual(pdfNav.map(({ x, y }) => [x, y]), epubNav.map(({ x, y }) => [x, y]));
    await page.keyboard.press("Control+f");
    const input = page.getByRole("textbox", { name: "搜索 PDF 内容" });
    await input.waitFor();
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);
    await page.locator(".pdf-reader__title small").filter({ hasText: "1/1 页" }).waitFor();
    await input.fill("Searchable");
    await input.press("Enter");
    await page.locator(".pdf-reader__search-result").filter({ hasText: /Searchable/i }).first().waitFor();
    await input.press("Escape");
    await input.waitFor({ state: "hidden" });
  }, { context: { viewport: { width: 900, height: 620 } } });
});

test("Desktop settings keep keyboard focus inside the top dialog and return it to the opener", { timeout: 30_000 }, async () => {
  await withPage(async (page) => {
    await page.goto(origin);
    const opener = page.getByRole("button", { name: "设置", exact: true });
    const settings = page.locator(".app-settings");
    await opener.click();
    const close = settings.getByRole("button", { name: "关闭软件设置", exact: true });
    assert.equal(await close.evaluate((button) => button === document.activeElement), true);
    assert.equal(await settings.getAttribute("aria-modal"), "true");
    assert.equal(await settings.locator(".app-theme-option small").first().evaluate((label) => getComputedStyle(label).fontSize), "12px");
    assert.equal(await page.locator(".app-rail__nav button").first().evaluate((nav) => getComputedStyle(nav).fontSize), "13px");

    await page.keyboard.press("Shift+Tab");
    const custom = settings.getByRole("button", { name: /自定义/ });
    assert.equal(await custom.evaluate((button) => button === document.activeElement), true);
    await page.keyboard.press("Tab");
    assert.equal(await close.evaluate((button) => button === document.activeElement), true);
    await opener.focus();
    assert.equal(await settings.evaluate((dialog) => dialog.contains(document.activeElement)), true);

    const data = settings.getByRole("button", { name: "数据与备份", exact: true });
    await data.click();
    assert.equal(await data.getAttribute("aria-pressed"), "true");
    await settings.getByRole("button", { name: "立即备份" }).waitFor();
    assert.equal(await custom.count(), 0);
    await settings.getByRole("button", { name: "更新与关于", exact: true }).click();
    await settings.getByRole("button", { name: "检查更新", exact: true }).waitFor();
    const support = settings.getByRole("button", { name: "支持开发", exact: true });
    await support.click();
    const sponsor = page.getByRole("dialog", { name: "支持墨阅", exact: true });
    assert.equal(await sponsor.evaluate((dialog) => dialog.contains(document.activeElement)), true);
    assert.equal(await settings.evaluate((dialog) => dialog.inert), true);
    await page.keyboard.press("Escape");
    await sponsor.waitFor({ state: "hidden" });
    assert.equal(await settings.evaluate((dialog) => dialog.inert), false);
    assert.equal(await support.evaluate((button) => button === document.activeElement), true);
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    assert.equal(await opener.evaluate((button) => button === document.activeElement), true);
  }, { context: { viewport: { width: 900, height: 620 } } });
});

test("touch Windows stays desktop while Android uses its own behavior", { timeout: 25_000 }, async () => {
  for (const [userAgent, expected] of [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0", undefined],
    ["Mozilla/5.0 (Linux; Android 14) Chrome/130.0.0.0 Mobile", "android"],
  ]) {
    await withPage(async (page) => {
      await page.goto(origin);
      await page.getByRole("button", { name: "设置", exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.platform), expected);
    }, { context: { userAgent, hasTouch: true, viewport: { width: 780, height: 650 }, screen: { width: 780, height: 650 } } });
  }
});

test("Online keeps download jobs isolated and retries only volumes that failed to import", { timeout: 55_000 }, async () => {
  let allowSecond = false;
  const reads = [];
  await withPage(async (page) => {
    await page.addInitScript(mockStore);
    await page.goto(origin);
    const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
    const tab = (name) => page.getByRole("tab", { name, exact: true });
    const message = (text) => page.getByText(text, { exact: typeof text === "string" }).waitFor();
    await button("书城").click();
    await tab("轻小说文库").click();
    await button(/Wenku Fixture/).press("Enter");
    await button("只放进书架").click();
    await page.waitForFunction(() => window.storeJobs.starts.length === 1);
    const wenku = await page.evaluate(() => window.storeJobs.starts[0]);
    await page.evaluate((id) => window.storeJobs.emit(id, 20), wenku);
    await message(/^20%/);
    await button("关闭详情").click();
    await button("返回书架").click();
    await button("书城").click();
    await tab("公版书").click();
    await button("下载 EPUB →").click();
    await page.waitForFunction(() => window.storeJobs.starts.length === 2);
    const gutenberg = await page.evaluate(() => window.storeJobs.starts[1]);
    assert.match(wenku, /^[a-f0-9]{32}$/);
    assert.notEqual(wenku, gutenberg);
    await button("取消下载").click();
    await message("已取消下载");
    await tab("轻小说文库").click();
    await button(/Wenku Fixture/).click();
    await page.evaluate((id) => window.storeJobs.emit(id, 99), gutenberg);
    await message(/^20%/);
    assert.deepEqual(await page.evaluate(() => window.storeJobs.cancelled), [gutenberg]);
    await page.evaluate((id) => window.storeJobs.complete(id), wenku);
    await message("入库 1 卷");
    await message(/1 个文件未能入库/);
    assert.deepEqual(reads, ["a.epub", "b.epub"]);
    assert.deepEqual(await page.evaluate(() => window.storeJobs.finished), [gutenberg]);
    allowSecond = true;
    await button("重试未入库文件").click();
    await message("入库 0 卷，已在书架 1 卷");
    assert.deepEqual(reads, ["a.epub", "b.epub", "b.epub"]);
    await page.waitForFunction(() => window.storeJobs.finished.length === 2);
    assert.deepEqual(await page.evaluate(() => window.storeJobs.finished), [gutenberg, wenku]);
    assert.equal(await page.evaluate(() => window.storeJobs.starts.length), 2);
  }, { mode: "online", files: (route, pathname) => {
    const name = pathname.split("/").at(-1);
    reads.push(name);
    if (name === "b.epub" && !allowSecond) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: "application/epub+zip", body: sample });
  } });
});

test("Online shows background downloads on the shelf and saves wishlist and linked volume state", { timeout: 50_000 }, async () => {
  let allowSecond = false;
  const reads = [];
  await withPage(async (page) => {
    await page.addInitScript(mockStore);
    await page.goto(origin);
    await page.evaluate(() => { window.storeJobs.stableVolumes = true; });

    const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
    const tab = (name) => page.getByRole("tab", { name, exact: true });
    const details = page.getByRole("dialog", { name: "Wenku Fixture 详情" });
    const panel = page.getByRole("dialog", { name: "下载任务" });
    await button("书城").click();
    await tab("轻小说文库").click();
    await button(/Wenku Fixture/).click();
    await details.getByRole("button", { name: "加入想读" }).click();
    await details.getByRole("button", { name: "取消想读" }).waitFor();
    await details.getByRole("button", { name: "只放进书架" }).click();
    await page.waitForFunction(() => window.storeJobs.starts.length === 1);
    await button("关闭详情").click();
    await button("返回书架").click();
    await button("下载任务").click();
    await panel.getByRole("heading", { name: "Wenku Fixture" }).waitFor();
    await page.evaluate(() => window.storeJobs.emit(window.storeJobs.starts[0], 35));
    await panel.getByText("35%", { exact: true }).waitFor();
    await page.evaluate(() => window.storeJobs.complete(window.storeJobs.starts[0]));
    await panel.getByText(/1 个文件未能入库/).waitFor();
    const retry = panel.getByRole("button", { name: "重试未入库文件" });
    await retry.waitFor();

    await page.keyboard.press("Escape");
    await button("书城").click();
    await tab("想读").click();
    await page.getByRole("button", { name: /Wenku Fixture.+已入库 1\/2 卷/ }).click();
    await details.getByRole("button", { name: "阅读已入库的卷" }).waitFor();
    assert.equal(await details.getByText("已在书架", { exact: true }).count(), 0);
    await button("关闭详情").click();
    await button("下载任务").click();
    allowSecond = true;
    await retry.click();
    await panel.getByText("入库 1 卷", { exact: true }).waitFor();
    assert.deepEqual(reads, ["a.epub", "b.epub", "b.epub"]);
    assert.equal(await page.evaluate(() => window.storeJobs.starts.length), 1);

    await page.evaluate(() => {
      localStorage.setItem("moyue.progress.v1", JSON.stringify({
        "fixture-book-2": { cfi: "epubcfi(/6/2!/4/2/1:0)", percent: 0.3, chapter: "第 2 卷", updatedAt: 42 },
      }));
    });
    await page.reload();
    await button("书城").click();
    await tab("想读").click();
    await page.getByRole("button", { name: /Wenku Fixture.+已在书架/ }).click();
    await details.getByText("已在书架", { exact: true }).waitFor();
    assert.equal(await details.getByRole("button", { name: "下载 EPUB 并阅读" }).count(), 0);
    await details.getByRole("button", { name: "打开阅读" }).click();
    await page.waitForFunction(() => {
      const progress = JSON.parse(localStorage.getItem("moyue.progress.v1") ?? "{}");
      return progress["fixture-book-2"]?.updatedAt > 42 && !progress["fixture-book-1"];
    });
    assert.equal(await page.evaluate(() => window.storeJobs.starts.length), 0);
  }, { mode: "online", files: (route, pathname) => {
    const name = pathname.split("/").at(-1);
    reads.push(name);
    return name === "b.epub" && !allowSecond
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: "application/epub+zip", body: sample });
  } });
});

test("a followed TXT survives a stale source package and gains chapters in its original shelf entry", { timeout: 35_000 }, async () => {
  await withPage(async (page) => {
    // Install both layers in a single script so initialization order survives reload.
    await page.addInitScript({ content: `(${mockStore.toString()})(); (${function () {
      localStorage.setItem("moyue.settings.v1", JSON.stringify({ readingMode: "paginated", columns: 1 }));
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        const titles = ["第一章 山路", "第二章 渡口", "第三章 灯塔"];
        const count = Number(localStorage.getItem("fixture.txtCatalog") || 2);
        if (command === "fetch_store_page" && args.url.includes("/fenlei/"))
          return '<div class="item"><h3><a href="/42/">沿海行记</a></h3></div>';
        if (command === "fetch_store_page" && args.url.endsWith("/42/"))
          return '<div class="item"><h1><a href="/42/">沿海行记</a></h1></div><div id="list">' +
            titles.slice(0, count).map((title, i) => '<li><a href="/42/' + i + '.html">' + title + '</a></li>').join("") + '</div>';
        if (command === "fetch_store_segment") {
          window.storeJobs.txtSegments.push(args.url);
          const packed = Number(localStorage.getItem("fixture.txtPackage") || 2);
          const txt = titles.slice(0, packed).map((title, i) => title + "\n\n此处是第" + (i + 1) + "章的正文。").join("\n\n");
          return btoa(String.fromCharCode(...new TextEncoder().encode(txt)));
        }
        return original(command, args);
      };
    }.toString()})();` });
    await page.goto(origin);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("书城").click();
    await page.locator(".book-store:visible").getByRole("button", { name: /沿海行记/ }).click();
    const detail = page.getByRole("dialog", { name: "沿海行记 详情" });
    await detail.getByText(/最新 第二章 渡口/).waitFor();
    await detail.getByRole("button", { name: "只放进书架" }).click();
    await detail.getByRole("button", { name: "开启追更" }).click();
    await detail.getByRole("button", { name: "取消追更" }).waitFor();
    const shelfRecords = () => new Promise((resolve) => {
      const open = indexedDB.open("moyue-library");
      open.onsuccess = () => {
        const db = open.result;
        const get = db.transaction("books").objectStore("books").getAll();
        get.onsuccess = () => { db.close(); resolve(get.result.map((book) => ({ id: book.id, text: new TextDecoder().decode(book.data) }))); };
      };
    });
    const old = await page.evaluate(shelfRecords);
    assert.equal(old.length, 1);
    await page.evaluate(() => localStorage.setItem("fixture.txtCatalog", "3"));
    await page.reload();
    const update = button("更新《沿海行记》");
    await update.waitFor();
    assert.equal(await page.evaluate(() => window.storeJobs.txtSegments.length), 0);
    await update.click();
    await page.getByText(/书源的 TXT 尚未包含最新章节/).waitFor();
    assert.deepEqual(await page.evaluate(shelfRecords), old);
    await page.evaluate(() => localStorage.setItem("fixture.txtPackage", "3"));
    await update.click();
    await page.getByText("已是最新", { exact: true }).waitFor();
    const updated = await page.evaluate(shelfRecords);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].id, old[0].id);
    assert.ok(updated[0].text.startsWith(old[0].text) && updated[0].text.includes("第三章 灯塔"));
    await page.locator('input[type=file][multiple]').setInputFiles({
      name: "沿海行记.txt", mimeType: "text/plain", buffer: Buffer.from(old[0].text),
    });
    await button("目录").click();
    await button("第三章 灯塔").click();
    await page.locator(".reader__chapter-label").filter({ hasText: "第三章 灯塔" }).waitFor();
  }, { mode: "online" });
});

test("Online searches sources independently and keeps same-title listings separate", { timeout: 35_000 }, async () => {
  await withPage(async (page) => {
    await page.addInitScript(mockStore);
    await page.goto(origin);
    await page.evaluate(() => { window.storeJobs.offlineSearch = true; });
    const tab = (name) => page.getByRole("tab", { name, exact: true });
    await page.getByRole("button", { name: "书城", exact: true }).click();
    const header = page.getByRole("search", { name: "跨书源搜索" });
    const search = header.getByRole("textbox", { name: "搜索所有书源" });
    await search.fill("Wenku Fixture");
    await search.press("Enter");
    await page.getByRole("heading", { name: "“Wenku Fixture”的搜索结果" }).waitFor();
    const online = page.getByRole("region", { name: "线上书城" });
    const wenku = page.getByRole("region", { name: "轻小说文库" });
    const gutenberg = page.getByRole("region", { name: "公版书" });
    await online.getByText("此来源暂时无法搜索。").waitFor();
    await online.getByText("此来源需要完整书名。").waitFor();
    await wenku.getByRole("button", { name: /Wenku Fixture/ }).waitFor();
    await gutenberg.getByRole("button", { name: /Gutenberg Fixture/ }).waitFor();
    await tab("线上书城").click();
    await tab("搜索结果").click();
    assert.equal(await search.inputValue(), "Wenku Fixture");
    await gutenberg.getByRole("button", { name: /Gutenberg Fixture/ }).waitFor();
    await page.evaluate(() => { window.storeJobs.offlineSearch = false; });
    await online.getByRole("button", { name: "重试此来源" }).click();
    assert.deepEqual(await page.evaluate(() => window.storeJobs.searches.sort()), ["gutenberg", "online", "online", "wenku8"]);
    const firstSource = online.getByRole("button", { name: /Wenku Fixture.+同名作品/ });
    await firstSource.click();
    const details = page.getByRole("dialog", { name: "Wenku Fixture 详情" });
    assert.equal(await details.evaluate((dialog) => dialog.contains(document.activeElement)), true);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "hidden" });
    assert.equal(await firstSource.evaluate((button) => button === document.activeElement), true);
    await firstSource.click();
    await details.getByRole("button", { name: "加入想读" }).click();
    await details.getByRole("button", { name: "只放进书架" }).click();
    await details.getByText("已在书架", { exact: true }).waitFor();
    await details.getByRole("button", { name: "关闭详情" }).click();
    await wenku.getByRole("button", { name: /Wenku Fixture/ }).click();
    await details.getByRole("button", { name: "加入想读" }).click();
    assert.equal(await details.getByText("已在书架", { exact: true }).count(), 0);
    await details.getByRole("button", { name: "关闭详情" }).click();
    await tab("想读").click();
    await page.locator(".store-catalog:visible").getByRole("button", { name: /Wenku Fixture.+线上书城.+已在书架/ }).waitFor();
    await page.locator(".store-catalog:visible").getByRole("button", { name: /Wenku Fixture.+轻小说文库/ }).click();
    await details.getByRole("button", { name: "取消想读" }).click();
    await details.getByRole("button", { name: "关闭详情" }).click();
    assert.equal(await page.locator(".store-catalog:visible .store-entry-list__row").count(), 1);
    assert.equal(await page.evaluate(() => window.storeJobs.txtSegments.length), 1);
  }, { mode: "online" });
});

test("Online shows a full first row at desktop window sizes and keeps global search visible on scroll", async () => {
  await withPage(async (page) => {
    await page.addInitScript(mockStore);
    await page.goto(origin);
    await page.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      tauri.invoke = (command, args) => {
        if (command !== "fetch_store_page" || !args.url.includes("/fenlei/")) return invoke(command, args);
        const html = (prefix) => Array.from({ length: 16 }, (_, index) =>
          `<div class="item"><h3><a href="/${100 + index}/">${prefix} ${index + 1}</a></h3></div>`,
        ).join("");
        if (window.holdCatalog) return new Promise((resolve) => { window.releaseCatalog = () => resolve(html("新书目")); });
        return html("测试小说");
      };
    });
    await page.getByRole("button", { name: "书城", exact: true }).click();
    const grid = page.locator(".book-store:visible .online-store__grid");
    await grid.getByRole("button", { name: /测试小说 1，/ }).waitFor();
    await page.evaluate(() => { window.holdCatalog = true; });
    await page.getByRole("button", { name: "刷新线上书城" }).click();
    await page.waitForFunction(() => Boolean(window.releaseCatalog));
    assert.equal(await grid.getByRole("button", { name: /测试小说 1，/ }).count(), 1);
    assert.equal(await grid.getAttribute("aria-busy"), "true");
    assert.equal(await grid.locator(".store-card--skeleton").count(), 0);
    await page.evaluate(() => window.releaseCatalog());
    await grid.getByRole("button", { name: /新书目 1，/ }).waitFor();

    for (const [width, height] of [[900, 620], [980, 620], [981, 620], [1280, 840]]) {
      await page.setViewportSize({ width, height });
      const rows = await grid.locator(".store-card").evaluateAll((cards) => {
        const firstTop = cards[0].getBoundingClientRect().top;
        return cards.filter((card) => card.getBoundingClientRect().top === firstTop).map((card) =>
          card.querySelector(".online-book-card__body strong").getBoundingClientRect().bottom,
        );
      });
      assert.ok(rows.length >= 4, `Expected at least four books in the first row at ${width}px`);
      assert.ok(rows.every((bottom) => bottom <= height), `Expected visible titles at ${width}×${height}`);
    }

    const search = page.getByRole("textbox", { name: "搜索所有书源" });
    const before = await search.boundingBox();
    const scrollTop = await page.locator(".online-store").evaluate((store) => {
      store.scrollTop = 500;
      return store.scrollTop;
    });
    assert.ok(scrollTop > 0);
    assert.equal((await search.boundingBox()).y, before.y);
    await search.fill("Wenku Fixture");
    await search.press("Enter");
    await page.getByRole("heading", { name: "“Wenku Fixture”的搜索结果" }).waitFor();
    assert.equal(await page.locator(".online-store").evaluate((store) => store.scrollTop), 0);
  }, { mode: "online" });
});

test("Online loads and downloads public-domain books during Project Gutenberg maintenance", { timeout: 40_000 }, async () => {
  await withPage(async (page) => {
    await page.addInitScript(mockStore);
    await page.goto(origin);
    await page.evaluate(() => {
      window.storeJobs.gutenbergMaintenance = true;
      window.storeJobs.gutendexUnavailable = true;
    });
    await page.getByRole("button", { name: "书城", exact: true }).click();
    await page.getByRole("tab", { name: "公版书", exact: true }).click();
    const retry = page.getByRole("button", { name: "重试加载" });
    await retry.waitFor();
    await page.evaluate(() => { window.storeJobs.gutendexUnavailable = false; });
    await retry.click();
    await page.getByRole("button", { name: "Alice's Adventures in Wonderland" }).waitFor();
    await page.getByRole("button", { name: "下载 EPUB →" }).click();
    await page.waitForFunction(() => window.storeJobs.starts.length === 1);
    assert.deepEqual(await page.evaluate(() => window.storeJobs.epubUrls), [
      "https://gutenberg.pglaf.org/cache/epub/11/pg11-images-3.epub",
    ]);
    await page.evaluate(() => window.storeJobs.complete(window.storeJobs.starts[0]));
    await page.locator(".reader__title").waitFor();
  }, { mode: "online", files: (route) => route.fulfill({ contentType: "application/epub+zip", body: sample }) });
});

test("Online tries a public-domain mirror when the original download fails", { timeout: 35_000 }, async () => {
  await withPage(async (page) => {
    await page.addInitScript(mockStore);
    await page.goto(origin);
    await page.evaluate(() => { window.storeJobs.gutenbergEpubUnavailable = true; });
    await page.getByRole("button", { name: "书城", exact: true }).click();
    await page.getByRole("tab", { name: "公版书", exact: true }).click();
    await page.getByRole("button", { name: "下载 EPUB →" }).click();
    await page.waitForFunction(() => window.storeJobs.starts.length === 1);
    assert.deepEqual(await page.evaluate(() => window.storeJobs.epubUrls), [
      "https://www.gutenberg.org/ebooks/1.epub3.images",
      "https://gutenberg.pglaf.org/cache/epub/1/pg1-images-3.epub",
    ]);
    await page.evaluate(() => window.storeJobs.complete(window.storeJobs.starts[0]));
    await page.locator(".reader__title").waitFor();
  }, { mode: "online", files: (route) => route.fulfill({ contentType: "application/epub+zip", body: sample }) });
});

test("Online follows a Wenku8 stack across restarts and adds a new volume without losing the old books", { timeout: 50_000 }, async () => {
  const volumes = await Promise.all([1, 2, 3].map((number) => serialVolumeFile(number)));
  let rejectThirdVolume = true;
  await withPage(async (page) => {
    await page.addInitScript({ content: serialVolumeTransport });
    await page.goto(origin);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("书城").click();
    await page.getByRole("tab", { name: "轻小说文库" }).click();
    await button("连载样书，作者甲").click();
    await button("只放进书架").click();
    const detail = page.getByRole("dialog", { name: "连载样书 详情" });
    await detail.getByText("已在书架", { exact: true }).waitFor();
    await button("关闭详情").click();
    await button("返回书架").click();

    const original = await page.evaluate(storedSerialVolumes);
    assert.equal(original.length, 2);
    await button("连载样书，共 2 卷").click();
    const picker = page.getByRole("dialog", { name: "连载样书 分卷" });
    await picker.locator(".volume-picker__item").nth(1).click();
    const secondId = original[1].id;
    await page.waitForFunction((id) => JSON.parse(localStorage.getItem("moyue.progress.v1") || "{}")[id]?.cfi, secondId);
    await button("回到书架").click();
    const marks = await page.evaluate((id) => {
      const progress = JSON.parse(localStorage.getItem("moyue.progress.v1"))[id];
      const location = { cfi: progress.cfi, chapter: progress.chapter, percent: progress.percent, createdAt: 1 };
      localStorage.setItem("moyue.bookmarks.v1", JSON.stringify({ [id]: [{ ...location, id: "bookmark" }] }));
      localStorage.setItem("moyue.highlights.v1", JSON.stringify({ [id]: [{
        ...location, id: "highlight", color: "gold", text: "正文", note: "连载笔记", updatedAt: 1,
      }] }));
      return ["moyue.progress.v1", "moyue.bookmarks.v1", "moyue.highlights.v1"].map((key) => localStorage.getItem(key));
    }, secondId);

    const more = button("《连载样书》的更多操作");
    await more.click();
    await button("开启追更").click();
    await button("检查《连载样书》的更新").waitFor();
    await page.waitForFunction(() => window.serialSearches > 0);
    await page.evaluate(() => localStorage.setItem("fixture.serialRevision", "2"));
    await page.reload();
    const update = button("更新《连载样书》");
    await update.waitFor();
    assert.equal(await page.evaluate(() => window.storeJobs.starts.length), 0);
    await button("切换为列表模式").click();
    await update.click();
    await page.getByText("重试更新", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(storedSerialVolumes), original);

    rejectThirdVolume = false;
    await update.click();
    await button("连载样书，共 3 卷").waitFor();
    const after = await page.evaluate(storedSerialVolumes);
    assert.equal(after.length, 3);
    assert.deepEqual(after.slice(0, 2), original);
    assert.equal(after[2].groupId, original[0].groupId);
    assert.equal(after[2].part, 3);
    assert.deepEqual(await page.evaluate(() =>
      ["moyue.progress.v1", "moyue.bookmarks.v1", "moyue.highlights.v1"].map((key) => localStorage.getItem(key))), marks);

    await more.click();
    await button("取消追更").click();
    await page.reload();
    await more.click();
    await button("开启追更").waitFor();
    assert.equal(await page.evaluate(() => window.serialSearches), 0);
  }, { mode: "online", files: (route, pathname) => {
    const number = Number(/\/(\d+)\.epub$/.exec(pathname)?.[1]);
    if (!volumes[number - 1] || (number === 3 && rejectThirdVolume)) return route.fulfill({ status: 503 });
    return route.fulfill({ contentType: "application/epub+zip", body: volumes[number - 1] });
  } });
});

async function openLegacySerialDetail(page, localFiles, fromShelf = false) {
  await page.addInitScript({ content: serialVolumeTransport });
  await page.goto(origin);
  await page.locator('input[type="file"][multiple]').setInputFiles(localFiles.map((buffer, i) => ({
    name: `旧书${i}.epub`, mimeType: "application/epub+zip", buffer,
  })));
  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  if (fromShelf) {
    await page.getByRole("button", { name: /连载样书.*的更多操作/ }).click();
    await page.getByRole("button", { name: "去书城找书源", exact: true }).click();
    assert.equal(await page.getByRole("textbox", { name: "搜索所有书源" }).inputValue(), "连载样书");
    const source = page.getByRole("region", { name: "轻小说文库", exact: true });
    await source.getByRole("button", { name: /连载样书.*作者甲/ }).click();
  } else {
    await page.getByRole("button", { name: "书城", exact: true }).click();
    await page.getByRole("tab", { name: "轻小说文库" }).click();
    await page.getByRole("button", { name: "连载样书，作者甲", exact: true }).click();
  }
  return page.getByRole("dialog", { name: "连载样书 详情" });
}

test("Online verifies a legacy EPUB before linking it, then keeps its ID and follows the new stack", { timeout: 35_000 }, async () => {
  const local = await serialVolumeFile(1, "《连载样书》");
  const first = await serialVolumeFile(1);
  const second = await serialVolumeFile(2);
  let wrongFirst = true;
  await withPage(async (page) => {
    const detail = await openLegacySerialDetail(page, [local], true);
    const link = detail.getByRole("button", { name: "关联书架旧版" });
    const original = await page.evaluate(storedSerialVolumes);
    await link.click();
    await detail.getByText(/原书和笔记已保留/).waitFor();
    assert.deepEqual(await page.evaluate(storedSerialVolumes), original);
    assert.equal(await detail.getByRole("button", { name: "取消追更" }).count(), 0);
    wrongFirst = false;
    await link.click();
    await detail.getByRole("button", { name: "取消追更" }).waitFor();
    await page.getByRole("button", { name: "关闭详情" }).click();
    await page.getByRole("button", { name: "返回书架" }).click();
    await page.getByRole("button", { name: "连载样书，共 2 卷" }).waitFor();
    await page.getByRole("button", { name: "《连载样书》的更多操作", exact: true }).click();
    await page.getByRole("button", { name: "取消追更", exact: true }).waitFor();
    const updated = await page.evaluate(storedSerialVolumes);
    assert.equal(updated.length, 2);
    assert.equal(updated[0].id, original[0].id);
    assert.deepEqual(updated[0].sha256, original[0].sha256);
    assert.ok(updated[0].groupId && updated[1].groupId === updated[0].groupId);
  }, { mode: "online", files: (route, pathname) => route.fulfill({
    contentType: "application/epub+zip", body: pathname.endsWith("/1.epub") && !wrongFirst ? first : second,
  }) });
});

test("Online keeps linking unavailable when two different legacy books share the store title", async () => {
  const books = await Promise.all([1, 2].map((number) => serialVolumeFile(number, "连载样书")));
  await withPage(async (page) => {
    const detail = await openLegacySerialDetail(page, books);
    await detail.getByRole("button", { name: "只放进书架" }).waitFor();
    assert.equal((await page.evaluate(storedSerialVolumes)).length, 2);
    assert.equal(await detail.getByRole("button", { name: "关联书架旧版" }).count(), 0);
    assert.equal(await page.evaluate(() => window.storeJobs.starts.length), 0);
  }, { mode: "online" });
});
