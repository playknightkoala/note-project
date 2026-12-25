/** What a page shows besides its text, and what a view of it lets the user change. */
export interface PageMeta { title: string; icon: string | null; fullWidth: boolean; coverUrl: string | null; coverPosition: number }

type Loaded = Pick<PageMeta, 'icon' | 'fullWidth' | 'coverUrl' | 'coverPosition'>;

/**
 * A page was loaded again while a view of it is open (the copy kept on this device is shown first, the server's answer
 * follows). Icon, cover and width are not part of the text drafted on this device and do not come with a new version
 * of it, so the answer is what is shown: each of them by itself, and only where this view still shows what it was
 * loaded with. One that was changed here meanwhile stays. The title is drafted with the text and is never taken.
 */
export function followLoaded(shown: PageMeta, before: Loaded, now: Loaded): PageMeta {
  return {
    ...shown,
    icon: shown.icon === before.icon ? now.icon : shown.icon,
    fullWidth: shown.fullWidth === before.fullWidth ? now.fullWidth : shown.fullWidth,
    coverUrl: shown.coverUrl === before.coverUrl ? now.coverUrl : shown.coverUrl,
    coverPosition: shown.coverPosition === before.coverPosition ? now.coverPosition : shown.coverPosition,
  };
}
