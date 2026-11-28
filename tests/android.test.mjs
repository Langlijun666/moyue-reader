import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const script = await readFile("scripts/build-android.mjs", "utf8");
const config = JSON.parse(await readFile("src-tauri/tauri.android.conf.json", "utf8"));
const { join } = posix;

async function exerciseAndroidBuild(kind) {
  const root = "/fake/墨阅";
  const android = join(root, "src-tauri/gen/android");
  const manifest = join(root, "src-tauri/Cargo.toml");
  const properties = join(android, "gradle.properties");
  const debug = kind !== "release-fail";
  const profile = debug ? "debug" : "release";
  const apk = join(android, "app/build/outputs/apk/universal", profile, "app-universal-" + profile + ".apk");
  const jni = join(root, "src-tauri/target/aarch64-linux-android/debug/libmoyue_lib.so");
  const published = join(root, "release/android", "moyue-android-" + config.version + "-arm64-" + profile + ".apk");
  const aapt = "/sdk/build-tools/37/aapt2.exe";
  const signer = "/sdk/build-tools/37/lib/apksigner.jar";
  const oldManifest = '[lib]\r\ncrate-type = ["rlib"]\r\n';
  const oldProperties = "# preserved\r\nanotherOption=true\r\n";
  const staleTime = Date.now() - 10_000;

  const files = new Map();
  const put = (file, value, mtime = Date.now()) => files.set(file, { data: Buffer.from(value), mtime });
  const read = (file, encoding) => {
    const { data } = files.get(file);
    return encoding ? data.toString(encoding) : data;
  };
  put(aapt, "tool");
  put(signer, "tool");
  put(join(root, "src-tauri/tauri.android.conf.json"), JSON.stringify(config));
  put(manifest, oldManifest);
  put(properties, oldProperties);
  put(apk, "obsolete APK", staleTime);
  put(jni, "obsolete JNI", staleTime);

  const logs = [];
  const signals = new Map();
  let gradleRuns = 0;
  let verifyRuns = 0;
  const process = {
    cwd: () => root,
    argv: ["node", "script", "--apk", ...(debug ? ["--debug"] : []), "-t", "aarch64"],
    platform: "win32",
    pid: 42,
    execPath: "node.exe",
    env: { ANDROID_HOME: "/sdk", JAVA_HOME: "/java" },
    on: (name, listener) => signals.set(name, listener),
    removeListener: (name) => signals.delete(name),
    stdout: { write() {} },
    stderr: { write() {} },
  };

  function runCommand(program, args) {
    if (program === "node.exe") {
      assert.match(read(manifest, "utf8"), /"cdylib"/);
      assert.match(read(properties, "utf8"), /android.overridePathCheck=true/);
      if (["good", "wrong-version", "wrong-abi", "bad-signature"].includes(kind)) put(apk, "fresh APK");
      if (["link", "release-fail", "compile"].includes(kind)) {
        put(jni, "fresh JNI");
        return [1, kind === "compile" ? "Rust compilation failed" : "failed to create symlink (os error 1314)"];
      }
    } else if (program === "cmd.exe") {
      gradleRuns += 1;
      assert.ok(args.includes("assembleUniversalDebug"));
      put(apk, "fresh fallback APK");
    } else if (program === aapt) {
      assert.equal(args.at(-1), apk);
      const version = kind === "wrong-version" ? "0.0.1" : config.version;
      const abi = kind === "wrong-abi" ? "x86_64" : "arm64-v8a";
      const header = "package: name='" + config.identifier + "' versionCode='" +
        config.bundle.android.versionCode + "' versionName='" + version + "'\n";
      return [0, header + "native-code: '" + abi + "'\n" + (debug ? "application-debuggable\n" : "")];
    } else if (program === "/java/bin/java.exe") {
      verifyRuns += 1;
      assert.deepEqual([...args.slice(-2)], ["verify", apk]);
      return [kind === "bad-signature" ? 1 : 0, ""];
    } else {
      throw new Error("Unexpected build program " + program);
    }
    return [0, ""];
  }

  const modules = {
    "node:path": posix,
    "node:fs": {
      copyFileSync: (from, to) => put(to, read(from)),
      existsSync: (file) => file === android || file === "/sdk/build-tools" || files.has(file),
      mkdirSync() {},
      readFileSync: read,
      readdirSync: () => ["37"],
      renameSync(from, to) {
        files.set(to, files.get(from));
        files.delete(from);
      },
      rmSync: (file) => files.delete(file),
      statSync(file) {
        const { data, mtime } = files.get(file);
        return { size: data.length, mtimeMs: mtime, ctimeMs: mtime, isFile: () => true };
      },
      writeFileSync: put,
    },
    "node:child_process": {
      spawn(program, args) {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => child.emit("close", null);
        queueMicrotask(() => {
          const [status, line] = runCommand(program, args);
          if (line) child.stdout.emit("data", Buffer.from(line));
          child.emit("close", status);
        });
        return child;
      },
    },
  };

  const capture = (message) => logs.push(message);
  const context = vm.createContext({ process, Buffer, console: { error: capture, log: capture, warn: capture } });
  const module = new vm.SourceTextModule(script, { context });
  await module.link((specifier) => {
    const exports = Object.entries(modules[specifier]);
    return new vm.SyntheticModule(exports.map(([key]) => key), function () {
      for (const [key, value] of exports) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(read(manifest, "utf8"), oldManifest);
  assert.equal(read(properties, "utf8"), oldProperties);
  assert.equal(signals.size, 0);
  const accepted = kind === "good" || kind === "link";
  assert.equal(files.has(published), accepted, logs.join("\n"));
  assert.equal(process.exitCode, accepted ? undefined : 1);
  if (accepted) assert.equal(verifyRuns, 1);
  assert.equal(gradleRuns, kind === "link" ? 1 : 0);
}

for (const [kind, label] of [
  ["good", "accepts a fresh APK for the requested architecture"],
  ["link", "allows the Windows debug symlink fallback with freshly built JNI"],
  ["stale", "rejects the previous APK if the build produced nothing"],
  ["compile", "does not treat an unrelated Rust failure as a symlink error"],
  ["release-fail", "does not fall back to a debug APK for release"],
  ["wrong-version", "rejects a package with a different version"],
  ["wrong-abi", "rejects a package with a different ABI"],
  ["bad-signature", "rejects an APK whose signing verification fails"],
]) {
  test("Android " + label, () => exerciseAndroidBuild(kind));
}
