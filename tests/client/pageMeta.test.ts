import { expect, it } from 'vitest';
import { followLoaded, type PageMeta } from '../../src/client/features/page/pageMeta.ts';

const copy: PageMeta = { title: '此裝置上的標題', icon: '📄', fullWidth: false, coverUrl: null, coverPosition: 50 };

it('shows the icon, cover and width of the answer when the page opened with an older copy from this device', () => {
  const answer = { title: '伺服器上的標題', icon: '🚀', fullWidth: true, coverUrl: 'gradient:blue', coverPosition: 20 };
  // The title is drafted on this device with the text; a new answer never replaces it here.
  expect(followLoaded(copy, copy, answer)).toEqual({ ...answer, title: '此裝置上的標題' });
});

it('keeps what was changed in this view while the answer was on its way, each field by itself', () => {
  const shown = { ...copy, icon: '✏️', coverPosition: 80 };
  const answer = { ...copy, icon: '🚀', fullWidth: true, coverUrl: 'gradient:blue', coverPosition: 20 };
  expect(followLoaded(shown, copy, answer)).toEqual({ title: copy.title, icon: '✏️', fullWidth: true, coverUrl: 'gradient:blue', coverPosition: 80 });
});

it('changes nothing when the answer is what the view was loaded with', () => {
  const shown = { ...copy, icon: '✏️' };
  expect(followLoaded(shown, copy, { ...copy })).toEqual(shown);
});
