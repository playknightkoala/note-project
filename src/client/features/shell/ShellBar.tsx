import { Anchor, Burger } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { SIDEBAR_BREAKPOINT, useShell } from './AppShell.tsx';

/** Whether the sidebar is out of sight: always on a phone, where it only shows as an overlay, and on a wider screen once it is collapsed. */
export function useSidebarAway(): boolean {
  const isMobile = useMediaQuery(`(max-width: ${SIDEBAR_BREAKPOINT - 1}px)`) ?? false;
  const { sidebarOpen } = useShell();
  return isMobile || !sidebarOpen;
}

/** Brings the sidebar back. Shown only while the sidebar is out of sight. */
export function SidebarBurger() {
  const shell = useShell();
  if (!useSidebarAway()) return null;
  return <Burger opened={shell.sidebarOpen} onClick={shell.toggleSidebar} size="sm" aria-label="開啟側邊欄" title="側邊欄（Ctrl / ⌘ \\）" />;
}

/**
 * The bar of a screen that has no page to show a top bar for: trash, settings, an empty workspace, a page that is loading or would not load.
 * Without it such a screen is a dead end whenever the sidebar is out of sight. `back` adds a link that returns to the notes.
 */
export function ShellBar({ back = false }: { back?: boolean }) {
  if (!useSidebarAway()) return null;
  return <div className="topbar shell-bar">
    <SidebarBurger />
    {back && <Anchor component={Link} to="/" size="sm" c="dimmed" className="shell-bar__back"><ArrowLeft size={15} aria-hidden />回到筆記</Anchor>}
  </div>;
}
