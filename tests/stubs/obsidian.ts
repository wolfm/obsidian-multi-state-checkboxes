// Minimal stub of the Obsidian module so main.ts can be imported in tests.
// Most classes are empty. Tests that click a checkbox build fake views and files
// from them (see tests/fakes.ts), and Menu records what the plugin puts in it.

export class Plugin {}
export class PluginSettingTab {}
export class ButtonComponent {}
export class DropdownComponent {}
export class MarkdownView {}
export class TFile {}
export class App {}
export class Editor {}
export const setIcon = () => {};

interface MenuItem {
  setTitle(title: string): MenuItem;
  onClick(callback: () => void): MenuItem;
}

export class Menu {
  /** The last menu shown, so a test can pick one of its items. */
  static shown: Menu | null = null;
  items: { title: string; pick: () => void }[] = [];

  addItem(build: (item: MenuItem) => void): this {
    const entry = { title: "", pick: () => {} };
    const item: MenuItem = {
      setTitle: (title) => ((entry.title = title), item),
      onClick: (callback) => ((entry.pick = callback), item),
    };
    build(item);
    this.items.push(entry);
    return this;
  }

  showAtMouseEvent() {
    Menu.shown = this;
  }
}
