/** Bridge exposed by the PC app (desktop/preload.cjs). undefined in a browser and on iPhone. */
export interface DesktopBridge {
  version: string;
  /** Keeps the PC awake while the bot runs, and asks before closing the window. */
  setBotRunning(running: boolean): void;
}

export const desktop: DesktopBridge | undefined =
  typeof window === 'undefined' ? undefined : (window as { memesniper?: DesktopBridge }).memesniper;
