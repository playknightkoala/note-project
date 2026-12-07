// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter } from 'react-router';
import { ShellProvider } from '../../src/client/features/shell/AppShell.tsx';
import { ShellBar, SidebarBurger } from '../../src/client/features/shell/ShellBar.tsx';

let phone = false;
beforeEach(() => {
  phone = false;
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: phone && query.includes('max-width'), addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const toggleSidebar = vi.fn();
function show(sidebarOpen: boolean, bar = <ShellBar back />) {
  toggleSidebar.mockClear();
  return render(<MantineProvider env="test"><MemoryRouter initialEntries={['/settings']}>
    <ShellProvider value={{ sidebarOpen, toggleSidebar, closeSidebar: vi.fn() }}>{bar}</ShellProvider>
  </MemoryRouter></MantineProvider>);
}

it('gives a phone the burger and a way back to the notes, whether or not the overlay is open', () => {
  phone = true;
  show(false);
  expect(screen.getByRole('link', { name: '回到筆記' }).getAttribute('href')).toBe('/');
  fireEvent.click(screen.getByRole('button', { name: '開啟側邊欄' }));
  expect(toggleSidebar).toHaveBeenCalledTimes(1);
  cleanup();
  show(true);
  expect(screen.getByRole('button', { name: '開啟側邊欄' })).toBeTruthy();
});

it('adds nothing on a wide screen while the sidebar is showing, and appears once it is collapsed', () => {
  const { container } = show(true);
  expect(container.querySelector('.shell-bar')).toBeNull();
  expect(screen.queryByRole('link', { name: '回到筆記' })).toBeNull();
  cleanup();
  show(false);
  expect(screen.getByRole('button', { name: '開啟側邊欄' })).toBeTruthy();
  expect(screen.getByRole('link', { name: '回到筆記' })).toBeTruthy();
});

it('leaves out the link where there are no notes to go back to', () => {
  phone = true;
  show(false, <ShellBar />);
  expect(screen.getByRole('button', { name: '開啟側邊欄' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: '回到筆記' })).toBeNull();
});

it('shows the burger alone under the same rule', () => {
  show(true, <SidebarBurger />);
  expect(screen.queryByRole('button', { name: '開啟側邊欄' })).toBeNull();
  cleanup();
  show(false, <SidebarBurger />);
  expect(screen.getByRole('button', { name: '開啟側邊欄' })).toBeTruthy();
});
