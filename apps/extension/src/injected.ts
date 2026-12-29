(() => {
  const INIT_FLAG = Symbol.for("__BUGSNAP_MAIN_INITIALIZED__");
  const globalWindow = window as unknown as Record<symbol, boolean>;
  if (globalWindow[INIT_FLAG]) {
    return;
  }
  globalWindow[INIT_FLAG] = true;

  const MESSAGE_SOURCE = "__BUGSNAP_MAIN__";

  function postEvent(kind: "console" | "network", payload: Record<string, unknown>): void {
    try {
      window.postMessage(
        {
          source: MESSAGE_SOURCE,
          kind,
          payload,
        },
        "*"
      );
    } catch {
      // Never break host page
    }
  }

  function safeStringify(value: unknown): string {
    const seen = new WeakSet<object>();
    try {
      return JSON.stringify(value, (_key, val: unknown) => {
        if (val instanceof Error) {
          return {
            name: val.name,
            message: val.message,
            stack: val.stack,
          };
        }
        if (typeof val === "object" && val !== null) {
          if (seen.has(val)) {
            return "[Circular]";
          }
          seen.add(val);
        }
        if (typeof val === "bigint") {
          return val.toString();
        }
        return val;
      });
    } catch {
      return "[Unserializable Object]";
    }
  }

  function formatConsoleArgs(args: unknown[]): { message: string; stack?: string } {
    const parts: string[] = [];
    let stack: string | undefined;

    for (const arg of args) {
      if (arg instanceof Error) {
        parts.push(arg.message || arg.name || "Error");
        if (!stack && typeof arg.stack === "string") {
          stack = arg.stack;
        }
      } else if (typeof arg === "string") {
        parts.push(arg);
      } else if (arg === null || arg === undefined || typeof arg !== "object") {
        parts.push(String(arg));
      } else {
        parts.push(safeStringify(arg));
      }
    }

    return {
      message: parts.join(" "),
      stack,
    };
  }

  function patchConsoleMethod(level: "error" | "warn"): void {
    try {
      const original = console[level];
      if (typeof original !== "function") return;

      console[level] = function (...args: unknown[]): void {
        original.apply(console, args);
        try {
          const formatted = formatConsoleArgs(args);
          postEvent("console", {
            level,
            message: formatted.message,
            stack: formatted.stack,
            timestamp: new Date().toISOString(),
          });
        } catch {
          // Never break host page
        }
      };
    } catch {
      // Never break host page
    }
  }

  function listenWindowErrors(): void {
    try {
      window.addEventListener("error", (event: ErrorEvent) => {
        try {
          const err = event.error;
          const message =
            (err instanceof Error && err.message) || event.message || "Uncaught error";
          const stack = err instanceof Error ? err.stack : undefined;
          postEvent("console", {
            level: "error",
            message,
            stack,
            timestamp: new Date().toISOString(),
          });
        } catch {
          // Never break host page
        }
      });

      window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
        try {
          const reason = event.reason;
          let message = "Unhandled promise rejection";
          let stack: string | undefined;

          if (reason instanceof Error) {
            message = reason.message || reason.name || message;
            stack = reason.stack;
          } else if (typeof reason === "string") {
            message = reason;
          } else if (reason !== undefined) {
            message = safeStringify(reason);
          }

          postEvent("console", {
            level: "error",
            message,
            stack,
            timestamp: new Date().toISOString(),
          });
        } catch {
          // Never break host page
        }
      });
    } catch {
      // Never break host page
    }
  }

  function extractFetchRequestInfo(
    input: RequestInfo | URL,
    init?: RequestInit
  ): { url: string; method: string } {
    let url = "";
    let method = init?.method ?? "GET";

    if (typeof input === "string") {
      url = input;
    } else if (input instanceof URL) {
      url = input.toString();
    } else if (typeof Request !== "undefined" && input instanceof Request) {
      url = input.url;
      if (!init?.method && input.method) {
        method = input.method;
      }
    }

    return {
      url,
      method: String(method || "GET").toUpperCase(),
    };
  }

  function patchFetch(): void {
    try {
      if (typeof window.fetch !== "function") return;
      const originalFetch = window.fetch.bind(window);

      window.fetch = async function (
        input: RequestInfo | URL,
        init?: RequestInit
      ): Promise<Response> {
        let info = { url: "", method: "GET" };
        try {
          info = extractFetchRequestInfo(input, init);
        } catch {
          // Ignore extraction error
        }

        const startTime = performance.now();
        try {
          const response = await originalFetch(input, init);
          try {
            if (response.status >= 400) {
              postEvent("network", {
                url: response.url || info.url,
                method: info.method,
                status: response.status,
                durationMs: performance.now() - startTime,
                errorText: response.statusText || undefined,
                timestamp: new Date().toISOString(),
              });
            }
          } catch {
            // Never break host page
          }
          return response;
        } catch (err) {
          try {
            postEvent("network", {
              url: info.url,
              method: info.method,
              status: 0,
              durationMs: performance.now() - startTime,
              errorText: err instanceof Error ? err.message : String(err),
              timestamp: new Date().toISOString(),
            });
          } catch {
            // Never break host page
          }
          throw err;
        }
      };
    } catch {
      // Never break host page
    }
  }

  interface XhrMeta {
    method: string;
    url: string;
    startTime: number;
  }

  function patchXHR(): void {
    try {
      if (typeof XMLHttpRequest === "undefined") return;
      const metaMap = new WeakMap<XMLHttpRequest, XhrMeta>();
      const originalOpen = XMLHttpRequest.prototype.open;
      const originalSend = XMLHttpRequest.prototype.send;

      XMLHttpRequest.prototype.open = function (
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        async?: boolean,
        username?: string | null,
        password?: string | null
      ): void {
        try {
          metaMap.set(this, {
            method: String(method || "GET").toUpperCase(),
            url: typeof url === "string" ? url : url.toString(),
            startTime: 0,
          });
        } catch {
          // Never break host page
        }
        return originalOpen.call(
          this,
          method,
          url,
          async ?? true,
          username ?? null,
          password ?? null
        );
      };

      XMLHttpRequest.prototype.send = function (
        this: XMLHttpRequest,
        body?: Document | XMLHttpRequestBodyInit | null
      ): void {
        try {
          const meta = metaMap.get(this);
          if (meta) {
            meta.startTime = performance.now();
            this.addEventListener(
              "loadend",
              () => {
                try {
                  if (this.status === 0 || this.status >= 400) {
                    postEvent("network", {
                      url: this.responseURL || meta.url,
                      method: meta.method,
                      status: this.status,
                      durationMs: performance.now() - meta.startTime,
                      errorText: this.statusText || undefined,
                      timestamp: new Date().toISOString(),
                    });
                  }
                } catch {
                  // Never break host page
                }
              },
              { once: true }
            );
          }
        } catch {
          // Never break host page
        }
        return originalSend.call(this, body);
      };
    } catch {
      // Never break host page
    }
  }

  patchConsoleMethod("error");
  patchConsoleMethod("warn");
  listenWindowErrors();
  patchFetch();
  patchXHR();
})();
