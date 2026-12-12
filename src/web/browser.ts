/** Leaving the app (kept in one object so tests can replace it). */
export const browser = {
  /** Opens a URL in a new tab without giving it a handle back to this page. */
  openInNewTab(url: string): void {
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  /** Navigates this tab to a URL outside the app. */
  goTo(url: string): void {
    window.location.assign(url);
  },
  /** Reloads the app (after a restore restarts the server). */
  reload(): void {
    window.location.reload();
  },
};
