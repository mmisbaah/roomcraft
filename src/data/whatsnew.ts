// The "What's new" panel. Newest first; the dot on the button shows until the
// newest entry has been seen in this browser.
export interface NewsItem {
  id: string;
  date: string;
  title: string;
  body: string;
}

export const NEWS: NewsItem[] = [
  {
    id: '2026-12-d',
    date: 'December 2026',
    title: 'Bathrooms that work',
    body:
      'AI Fill now plans a bathroom the way a fitter would: the shower or bath in the corner away from the door, the basin and toilet along the walls ' +
      'with room to stand in front of each, nothing in the door swing. Small bathrooms get compact fittings, and no bathroom gets an armchair.',
  },
  {
    id: '2026-12-c',
    date: 'December 2026',
    title: 'Your plan is one home now',
    body:
      'Walls two rooms share are drawn once, solid, with the door cut through them. AI Fill plans the doors for the whole home: a front door, ' +
      'bedrooms and the bathroom off the hall or living room instead of through each other, the kitchen open to the living room where the plan asks for it. ' +
      'And furniture stays in its own room — no more shower turning up in the kitchen.',
  },
  {
    id: '2026-12-b',
    date: 'December 2026',
    title: 'AI Fill hangs the doors',
    body:
      'Every doorway now gets a real door when you run AI Fill, on every plan including Free: a double door into a big living room, ' +
      'a slimmer one where two rooms share only a short stretch of wall. The wall either side stays solid, so a door no longer sits in a hole the width of the room.',
  },
  {
    id: '2026-12-a',
    date: 'December 2026',
    title: 'Plan together, shop the look, walk through it',
    body:
      'Start from a ready-made flat, shuffle three layouts in eight styles, walk through your rooms at eye level and record a clip, ' +
      'get a shopping list with a budget, share a link anyone can view or remix, invite your partner to comment and vote, ' +
      'and take on the weekly design challenge.',
  },
  {
    id: '2026-11-b',
    date: 'November 2026',
    title: 'Smarter AI Fill',
    body:
      'Living rooms, bedrooms and kitchens are now laid out as real arrangements: a proper seating group, a bed with a nightstand either side, ' +
      'a joined-up kitchen run. The free plan now includes a sink and a cooker.',
  },
  {
    id: '2026-11-a',
    date: 'November 2026',
    title: '3D view mover',
    body: 'Move the 3D view with the on-screen joystick, rotate and zoom with a tap, and switch between rotate and pan for dragging.',
  },
];

const SEEN_KEY = 'roomcraft:news-seen';
export const hasUnseenNews = () => {
  try {
    return localStorage.getItem(SEEN_KEY) !== NEWS[0].id;
  } catch {
    return false;
  }
};
export const markNewsSeen = () => {
  try {
    localStorage.setItem(SEEN_KEY, NEWS[0].id);
  } catch {
    /* storage unavailable */
  }
};
