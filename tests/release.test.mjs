import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const siteScript = await readFile("site/app.js", "utf8");
const oss = "https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates";
const github = "https://github.com/Langlijun666/moyue-reader/releases/download";
const installer = (edition, version) => {
  const name = edition === "local" ? "Moyue" : "Moyue.Online";
  return github + "/" + edition + "-v" + version + "/" + name + "_" + version + "_x64-setup.exe";
};

async function resolveSite(fetch) {
  const ids = ["downloadButton", "downloadLocalBottom", "downloadOnlineBottom"];
  const elements = Object.fromEntries(ids.map((id) => [id, { removeAttribute() {} }]));
  const context = vm.createContext({
    document: {
      documentElement: { dataset: {} },
      querySelectorAll: () => [],
      getElementById: (id) => elements[id],
    },
    localStorage: { getItem: () => null },
    window: { addEventListener() {} }, location: { search: "", hash: "" },
    matchMedia: () => ({ matches: false }),
    URLSearchParams, AbortController, setTimeout, clearTimeout, fetch,
  });
  await vm.runInContext(siteScript, context, { filename: "site/app.js" });
  return elements;
}

test("website keeps the healthy mirror and uses a real GitHub asset for the failed edition", async () => {
  let releases = 0;
  const primary = oss + "/Moyue_0.34.8_x64-setup.exe";
  const links = await resolveSite(async (url) => {
    if (url === oss + "/latest.json") return { ok: true, json: async () => ({
      version: "0.34.8", platforms: { "windows-x86_64": { url: primary } },
    }) };
    if (url === oss + "/online/latest.json") return { ok: false, status: 503 };
    assert.match(url, /^https:\/\/api\.github\.com\//);
    releases += 1;
    return { ok: true, json: async () => [
      { tag_name: "online-v0.34.9", assets: [] },
      { tag_name: "online-v0.34.8", assets: [{ browser_download_url: installer("online", "0.34.8") }] },
    ] };
  });
  assert.equal(links.downloadButton.href, primary);
  assert.equal(links.downloadLocalBottom.href, primary);
  assert.equal(links.downloadOnlineBottom.href, installer("online", "0.34.8"));
  assert.equal(releases, 1);
});

test("website keeps edition-specific download links when both metadata sources are unavailable", async () => {
  const links = await resolveSite(async () => ({ ok: false, status: 503 }));
  for (const [edition, id] of [["local", "downloadLocalBottom"], ["online", "downloadOnlineBottom"]]) {
    const { version } = JSON.parse(await readFile("versions/" + edition + ".json", "utf8"));
    assert.equal(links[id].href, installer(edition, version));
  }
});
