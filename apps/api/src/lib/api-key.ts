const KEY_PREFIX = "bs_live_";

export function generateApiKey(): { rawKey: string; prefix: string } {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return {
    rawKey: `${KEY_PREFIX}${hex}`,
    prefix: `${KEY_PREFIX}${hex.slice(0, 6)}`,
  };
}

export async function hashApiKey(rawKey: string): Promise<string> {
  const data = new TextEncoder().encode(rawKey);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}
