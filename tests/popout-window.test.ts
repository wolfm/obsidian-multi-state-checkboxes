import { afterAll, beforeAll, describe, expect, it } from "vitest";
import CheckboxStatesPlugin from "../main";
import { readingView, task } from "./fakes";

// A note opened in a new window lives in that window's own document, so a
// click there never reaches the main one. Its nodes are made from that
// window's classes, so `instanceof` with the main window's classes is false.

const globals = globalThis as unknown as Record<string, unknown>;
const mainDocument = { name: "main document" };
const popoutDocument = { name: "popout document" };
const clickEvents = ["click", "contextmenu", "mousedown"];

beforeAll(() => {
  globals.document = mainDocument;
  // The main window's input class. Our fake checkboxes are not made from it,
  // just as a popout window's checkboxes are not.
  globals.HTMLInputElement = class MainWindowInputElement {};
});
afterAll(() => {
  delete globals.document;
  delete globals.HTMLInputElement;
});

type Callback = (...args: unknown[]) => void;

/**
 * Loads the plugin while notes are open in `openDocuments`, one entry per
 * note, and records the DOM events it listens to.
 */
async function load(openDocuments: unknown[]) {
  const listeners: { doc: unknown; type: string }[] = [];
  const workspaceEvents = new Map<string, Callback>();
  const plugin = Object.assign(Object.create(CheckboxStatesPlugin.prototype) as CheckboxStatesPlugin, {
    app: {
      workspace: {
        on: (name: string, callback: Callback) => workspaceEvents.set(name, callback),
        iterateAllLeaves: (visit: Callback) =>
          openDocuments.forEach((doc) => visit({ view: { containerEl: { ownerDocument: doc } } })),
      },
    },
    loadData: async () => null,
    addCommand: () => {},
    registerEvent: () => {},
    registerDomEvent: (doc: unknown, type: string) => listeners.push({ doc, type }),
    registerMarkdownPostProcessor: () => {},
    addSettingTab: () => {},
  });
  await plugin.onload();
  return {
    /** Opens a popout window, as Obsidian announces it. */
    openWindow: (doc: unknown) => workspaceEvents.get("window-open")?.({ doc }, {}),
    /** The events the plugin listens to in `doc`, sorted. */
    eventsIn: (doc: unknown) =>
      listeners
        .filter((l) => l.doc === doc)
        .map((l) => l.type)
        .sort(),
  };
}

describe("popout windows", () => {
  it("listens for clicks in a window opened after the plugin loaded", async () => {
    const plugin = await load([mainDocument]);
    plugin.openWindow(popoutDocument);
    expect(plugin.eventsIn(popoutDocument)).toEqual(clickEvents);
  });

  it("listens for clicks once in each window open when the plugin loads", async () => {
    const plugin = await load([mainDocument, popoutDocument, popoutDocument]);
    expect(plugin.eventsIn(mainDocument)).toEqual(clickEvents);
    expect(plugin.eventsIn(popoutDocument)).toEqual(clickEvents);
  });

  it("cycles a task in a popout window", () => {
    const view = readingView("- [/] doing");
    expect(view.press(task(view.section(0, 0), "0", "/"))).toBe("handled");
    expect(view.text()).toBe("- [x] doing");
  });
});
