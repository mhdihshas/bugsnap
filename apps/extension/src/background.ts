import {
  sanitizeConsoleEntry,
  sanitizeNetworkEntry,
  type ConsoleLogEntry,
  type NetworkLogEntry,
} from "./redact";

const MAX_LOGS_PER_KIND = 50;

interface TabLogs {
  consoleLogs: ConsoleLogEntry[];
  networkLogs: NetworkLogEntry[];
}

type ExtensionMessage =
  | {
      type: "BUGSNAP_LOG";
      kind: "console" | "network";
      payload: unknown;
    }
  | {
      type: "BUGSNAP_GET_TAB_LOGS";
      tabId: number;
    }
  | {
      type: "BUGSNAP_CLEAR_TAB_LOGS";
      tabId: number;
    };

const writeQueues = new Map<number, Promise<void>>();

function storageKey(tabId: number): string {
  return `tab_logs_${tabId}`;
}

function emptyLogs(): TabLogs {
  return { consoleLogs: [], networkLogs: [] };
}

function enqueueTabWrite(tabId: number, task: () => Promise<void>): Promise<void> {
  const previous = writeQueues.get(tabId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  writeQueues.set(tabId, next);
  next.finally(() => {
    if (writeQueues.get(tabId) === next) {
      writeQueues.delete(tabId);
    }
  });
  return next;
}

async function getTabLogs(tabId: number): Promise<TabLogs> {
  const key = storageKey(tabId);
  const result = await chrome.storage.session.get(key);
  const raw = result[key] as Partial<TabLogs> | undefined;
  if (!raw || typeof raw !== "object") {
    return emptyLogs();
  }
  return {
    consoleLogs: Array.isArray(raw.consoleLogs) ? raw.consoleLogs : [],
    networkLogs: Array.isArray(raw.networkLogs) ? raw.networkLogs : [],
  };
}

async function appendTabLog(
  tabId: number,
  kind: "console" | "network",
  payload: unknown
): Promise<void> {
  await enqueueTabWrite(tabId, async () => {
    const logs = await getTabLogs(tabId);
    if (kind === "console") {
      logs.consoleLogs.push(sanitizeConsoleEntry(payload));
      if (logs.consoleLogs.length > MAX_LOGS_PER_KIND) {
        logs.consoleLogs = logs.consoleLogs.slice(-MAX_LOGS_PER_KIND);
      }
    } else {
      logs.networkLogs.push(sanitizeNetworkEntry(payload));
      if (logs.networkLogs.length > MAX_LOGS_PER_KIND) {
        logs.networkLogs = logs.networkLogs.slice(-MAX_LOGS_PER_KIND);
      }
    }
    await chrome.storage.session.set({ [storageKey(tabId)]: logs });
  });
}

async function clearTabLogs(tabId: number): Promise<void> {
  await enqueueTabWrite(tabId, async () => {
    await chrome.storage.session.remove(storageKey(tabId));
  });
}

chrome.runtime.onMessage.addListener(
  (message: ExtensionMessage, sender, sendResponse): boolean => {
    if (!message || typeof message !== "object" || !("type" in message)) {
      return false;
    }

    if (message.type === "BUGSNAP_LOG") {
      const tabId = sender.tab?.id;
      if (typeof tabId !== "number") {
        return false;
      }
      void appendTabLog(tabId, message.kind, message.payload);
      return false;
    }

    if (message.type === "BUGSNAP_GET_TAB_LOGS") {
      if (typeof message.tabId !== "number") {
        sendResponse(emptyLogs());
        return false;
      }
      getTabLogs(message.tabId)
        .then((logs) => sendResponse(logs))
        .catch(() => sendResponse(emptyLogs()));
      return true;
    }

    if (message.type === "BUGSNAP_CLEAR_TAB_LOGS") {
      if (typeof message.tabId !== "number") {
        sendResponse({ ok: false });
        return false;
      }
      clearTabLogs(message.tabId)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    return false;
  }
);

chrome.tabs.onRemoved.addListener((tabId: number) => {
  void clearTabLogs(tabId);
});
