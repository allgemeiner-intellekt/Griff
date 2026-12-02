/**
 * Work that showing the launcher postpones. By the time it runs the launcher may
 * have been hidden on purpose, e.g. by a quick paste, or shown again.
 */

interface PostponedShow {
  visible: boolean;
  /** Which show postponed the work, and which is the latest. */
  show: number;
  latestShow: number;
}

/** Whether to raise the window again in case macOS did not. */
export function shouldRetryShow({ visible, show, latestShow }: PostponedShow): boolean {
  return visible && show === latestShow;
}

/** Whether to send the command again in case the renderer was not listening yet. */
export function shouldRepeatCommand(commandId: string, postponed: PostponedShow): boolean {
  // Already pasted or dismissed: do not open a clipboard view nobody can see.
  return commandId !== 'system-clipboard-manager' || shouldRetryShow(postponed);
}
