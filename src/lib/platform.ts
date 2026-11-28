const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "";

const nativePlatform = import.meta.env.TAURI_ENV_PLATFORM;

export const IS_ANDROID = nativePlatform
  ? nativePlatform === "android"
  : /\bAndroid\b/i.test(userAgent);
