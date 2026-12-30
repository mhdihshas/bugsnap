export type ScreenshotDecodeErrorCode = "invalid_format" | "too_large";

export class ScreenshotDecodeError extends Error {
  readonly code: ScreenshotDecodeErrorCode;

  constructor(code: ScreenshotDecodeErrorCode, message: string) {
    super(message);
    this.name = "ScreenshotDecodeError";
    this.code = code;
  }
}

export interface DecodedScreenshot {
  bytes: Uint8Array;
  contentType: "image/webp" | "image/png";
  ext: "webp" | "png";
}

const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024;
const DATA_URL_REGEX = /^data:(image\/(?:webp|png));base64,([A-Za-z0-9+/]+={0,2})$/;

export function decodeScreenshotDataUrl(dataUrl: string): DecodedScreenshot {
  const match = DATA_URL_REGEX.exec(dataUrl.trim());
  if (!match) {
    throw new ScreenshotDecodeError(
      "invalid_format",
      "Screenshot must be a base64-encoded image/webp or image/png data URL"
    );
  }

  const contentType = match[1] as "image/webp" | "image/png";
  const base64Payload = match[2];
  if (!base64Payload) {
    throw new ScreenshotDecodeError("invalid_format", "Screenshot payload is empty");
  }

  // Fast upper-bound estimate before decoding to avoid unnecessary allocation
  const estimatedBytes = Math.floor((base64Payload.length * 3) / 4);
  if (estimatedBytes > MAX_SCREENSHOT_BYTES + 2) {
    throw new ScreenshotDecodeError(
      "too_large",
      "Screenshot exceeds the maximum allowed size of 3 MB"
    );
  }

  let binary: string;
  try {
    binary = atob(base64Payload);
  } catch {
    throw new ScreenshotDecodeError("invalid_format", "Screenshot base64 data is malformed");
  }

  if (binary.length > MAX_SCREENSHOT_BYTES) {
    throw new ScreenshotDecodeError(
      "too_large",
      "Screenshot exceeds the maximum allowed size of 3 MB"
    );
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  return {
    bytes,
    contentType,
    ext: contentType === "image/webp" ? "webp" : "png",
  };
}
