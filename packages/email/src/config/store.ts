function setting(key: string) {
  return process.env[key]?.trim() || undefined;
}

function webUrl(key: string, originOnly = false) {
  const value = setting(key);
  if (!value) return;
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" &&
      !(originOnly && local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    (originOnly && (url.pathname !== "/" || url.search || url.hash))
  )
    throw new Error(`Invalid ${key}`);
  return originOnly ? url.origin : url.href;
}

const name = setting("STORE_NAME") ?? "ProjectX";
if (/[<>\r\n]/.test(name) || name.length > 80)
  throw new Error("Invalid STORE_NAME");

const logoPath = setting("STORE_LOGO_PATH");
if (
  logoPath &&
  (!/^\/[\w./-]+$/.test(logoPath) ||
    logoPath.startsWith("//") ||
    logoPath.includes(".."))
)
  throw new Error("Invalid STORE_LOGO_PATH");

const supportEmail = setting("STORE_SUPPORT_EMAIL");
if (supportEmail && !/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(supportEmail))
  throw new Error("Invalid STORE_SUPPORT_EMAIL");

// Only these public fields are serialized by the web root loader.
export const storeSettings = {
  name,
  origin: webUrl("STORE_ORIGIN", true),
  logoPath,
  supportEmail,
  social: {
    Facebook: webUrl("STORE_FACEBOOK_URL"),
    Instagram: webUrl("STORE_INSTAGRAM_URL"),
    GitHub: webUrl("STORE_GITHUB_URL"),
  },
};
