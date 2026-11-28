import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const root = process.cwd();
const manifest = join(root, "src-tauri", "Cargo.toml");
const androidDir = join(root, "src-tauri", "gen", "android");
const gradleProps = join(androidDir, "gradle.properties");
const configPath = join(root, "src-tauri", "tauri.android.conf.json");
const isWindows = process.platform === "win32";
const exe = isWindows ? ".exe" : "";
const targetAbis = {
  aarch64: "arm64-v8a",
  armv7: "armeabi-v7a",
  i686: "x86",
  x86_64: "x86_64",
};

function requestedTargets(args) {
  const targets = new Set();
  for (let index = 0; index < args.length && args[index] !== "--"; index += 1) {
    const arg = args[index];
    if (arg.startsWith("--target=")) targets.add(arg.slice(9));
    else if (arg === "-t" || arg === "--target") {
      while (args[index + 1] && !args[index + 1].startsWith("-")) targets.add(args[++index]);
    }
  }
  for (const target of targets) {
    if (!Object.hasOwn(targetAbis, target)) throw new Error("不支持的 Android 架构 " + target);
  }
  return targets.size ? Array.from(targets) : Object.keys(targetAbis);
}

function fileStamp(path) {
  if (!existsSync(path)) return null;
  const stat = statSync(path);
  return stat.isFile() ? { size: stat.size, mtime: stat.mtimeMs, changed: stat.ctimeMs } : null;
}

function isFresh(path, previous, started) {
  const current = fileStamp(path);
  return Boolean(current?.size && current.mtime >= started &&
    (!previous || current.size !== previous.size || current.mtime !== previous.mtime ||
      current.changed !== previous.changed));
}

let child;
let interrupted;
function stop() {
  interrupted = true;
  child?.kill();
}

async function run(program, args, { cwd = root, quiet = false } = {}) {
  if (interrupted) throw new Error("Android 构建已取消");
  return new Promise((accept, reject) => {
    const command = spawn(program, args, { cwd, stdio: ["inherit", "pipe", "pipe"] });
    child = command;
    let output = "";
    const append = (chunk, stream) => {
      if (!quiet) stream.write(chunk);
      output = (output + chunk.toString("utf8")).slice(-65_536);
    };
    command.stdout.on("data", (chunk) => append(chunk, process.stdout));
    command.stderr.on("data", (chunk) => append(chunk, process.stderr));
    command.once("error", reject);
    command.once("close", (status) => {
      child = undefined;
      if (interrupted) reject(new Error("Android 构建已取消"));
      else accept({ status, output });
    });
  });
}

function signingTools() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error("请设置 ANDROID_HOME 或 ANDROID_SDK_ROOT 以检查 APK");
  const tools = join(sdk, "build-tools");
  if (!existsSync(tools)) throw new Error("Android SDK 缺少 build-tools");
  const directories = readdirSync(tools).sort((left, right) =>
    right.localeCompare(left, "en", { numeric: true }),
  );
  for (const directory of directories) {
    const aapt = join(tools, directory, "aapt2" + exe);
    const apksigner = join(tools, directory, "lib", "apksigner.jar");
    if (existsSync(aapt) && existsSync(apksigner)) return { aapt, apksigner };
  }
  throw new Error("Android SDK 缺少 aapt2 或 apksigner");
}

async function validateApk(apk, config, debug, targets, tools) {
  const badging = await run(tools.aapt, ["dump", "badging", apk], { quiet: true });
  if (badging.status !== 0) throw new Error("无法读取本次 APK 的元数据\n" + badging.output);
  const pkg = badging.output.match(/^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m);
  if (!pkg || pkg[1] !== config.identifier || pkg[2] !== String(config.bundle.android.versionCode) ||
    pkg[3] !== config.version) {
    throw new Error("APK 包名或版本与 Android 配置不匹配");
  }
  const abis = new Set(Array.from((badging.output.match(/^native-code:.*$/m)?.[0] ?? "")
    .matchAll(/'([^']+)'/g), (match) => match[1]));
  if (abis.size !== targets.length || targets.some((target) => !abis.has(targetAbis[target]))) {
    throw new Error("APK ABI 与请求的架构不匹配");
  }
  if (/^application-debuggable\b/m.test(badging.output) !== debug) {
    throw new Error("APK 的调试属性与请求的构建模式不匹配");
  }
  const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java" + exe) : "java";
  const signature = await run(java, ["-jar", tools.apksigner, "verify", apk], { quiet: true });
  if (signature.status !== 0) throw new Error("APK 签名验证失败\n" + signature.output);
}

async function build() {
  const args = process.argv.slice(2);
  const options = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  if (options.some((arg) => /^(?:--config(?:=|$)|-c|--split-per-abi$|--aab$|--open$|-o$)/.test(arg))) {
    throw new Error("此脚本验证并导出通用 APK，请使用项目 Android 配置和目标架构参数");
  }
  if (!existsSync(androidDir)) throw new Error("还没有 Android 工程，请先运行 npx tauri android init --ci");
  const tools = signingTools();
  const targets = requestedTargets(options);
  const debug = options.includes("--debug") || options.includes("-d");
  const profile = debug ? "debug" : "release";
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const builtApk = join(androidDir, "app", "build", "outputs", "apk", "universal", profile, "app-universal-" + profile + ".apk");
  const previousApk = fileStamp(builtApk);
  const targetDir = process.env.CARGO_TARGET_DIR
    ? resolve(process.env.CARGO_TARGET_DIR)
    : join(root, "src-tauri", "target");
  const builtSo = join(targetDir, "aarch64-linux-android", "debug", "libmoyue_lib.so");
  const previousSo = fileStamp(builtSo);
  const started = Math.floor(Date.now() / 1000) * 1000;

  const originalManifest = readFileSync(manifest);
  const manifestText = originalManifest.toString("utf8");
  if (!/^crate-type\s*=\s*\[[^\]\r\n]+\]/m.test(manifestText)) throw new Error("Cargo.toml 里找不到 crate-type");
  const originalProps = readFileSync(gradleProps);
  const needsPathOverride = isWindows && /[^\x00-\x7f]/.test(root) &&
    !/^android\.overridePathCheck\s*=\s*true\s*$/m.test(originalProps.toString("utf8"));

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    writeFileSync(manifest, manifestText.replace(
      /^crate-type\s*=\s*\[[^\]\r\n]+\]/m, 'crate-type = ["rlib", "cdylib"]',
    ));
    if (needsPathOverride) writeFileSync(gradleProps, originalProps + "\nandroid.overridePathCheck=true\n");
    const cli = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
    const tauriArgs = ["android", "build", "--config", configPath];
    if (!options.includes("--apk")) tauriArgs.push("--apk");
    const result = await run(process.execPath, [cli, ...tauriArgs, ...args]);
    if (result.status !== 0) {
      const symlinkFailure = /(?:symlink|symbolic link)/i.test(result.output) &&
        /(?:os error 1314|privilege|权限|access is denied)/i.test(result.output);
      if (!isWindows || !debug || targets.length !== 1 || targets[0] !== "aarch64" ||
        !symlinkFailure || !isFresh(builtSo, previousSo, started)) {
        throw new Error("Tauri Android 构建失败，未导出 APK");
      }
      console.warn("本次 ARM64 调试库已编译，使用 Gradle 完成 APK 打包");
      const jniDir = join(androidDir, "app", "src", "main", "jniLibs", "arm64-v8a");
      mkdirSync(jniDir, { recursive: true });
      const temporary = join(jniDir, "libmoyue_lib.so." + process.pid + ".tmp");
      try {
        copyFileSync(builtSo, temporary);
        renameSync(temporary, join(jniDir, "libmoyue_lib.so"));
      } finally {
        rmSync(temporary, { force: true });
      }
      const gradle = await run("cmd.exe", ["/d", "/c", "gradlew.bat", "assembleUniversalDebug",
        "-PtargetList=aarch64", "-ParchList=arm64", "-PabiList=arm64-v8a",
        "-x", "rustBuildUniversalDebug", "-x", "rustBuildArm64Debug", "--no-daemon"], { cwd: androidDir });
      if (gradle.status !== 0) throw new Error("Gradle 打包失败");
    }
    if (!isFresh(builtApk, previousApk, started)) throw new Error("本次构建没有生成新的 APK");
    await validateApk(builtApk, config, debug, targets, tools);
    const outDir = join(root, "release", "android");
    mkdirSync(outDir, { recursive: true });
    const architecture = targets.length === 1 && targets[0] === "aarch64"
      ? "arm64"
      : targets.map((target) => targetAbis[target]).join("+");
    const output = join(outDir, ["moyue-android", config.version, architecture, profile].join("-") + ".apk");
    const pending = output + "." + process.pid + ".tmp";
    try {
      copyFileSync(builtApk, pending);
      renameSync(pending, output);
    } finally {
      rmSync(pending, { force: true });
    }
    console.log("\nAPK: " + output);
  } finally {
    writeFileSync(manifest, originalManifest);
    if (needsPathOverride) writeFileSync(gradleProps, originalProps);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

build().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
