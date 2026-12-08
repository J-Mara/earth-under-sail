/** Keyboard state: which keys are held, and one-shot actions on key press. */
export class Input {
  private readonly held = new Set<string>();
  private readonly actions = new Map<string, () => void>();
  /** Set false to ignore the keyboard (for example while another screen is showing). */
  enabled = true;

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (!this.enabled || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (!e.repeat) this.actions.get(key)?.();
      this.held.add(key);
      // Stop the arrow keys and space from scrolling the page or nudging a focused slider.
      if (key.startsWith('Arrow') || key === ' ') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      this.held.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key);
    });
    window.addEventListener('blur', () => this.held.clear());
  }

  /** True while any of the given keys is held down. */
  isDown(...keys: string[]): boolean {
    return this.enabled && keys.some((k) => this.held.has(k));
  }

  /** Run `action` once each time `key` is pressed. */
  on(key: string, action: () => void): void {
    this.actions.set(key, action);
  }
}
