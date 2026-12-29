/** External download and store addresses, shared by the landing page and the docs. */
export { FEATURE_MATRIX, MARKETPLACE, OPEN_VSX, RELEASES, SOURCE } from './urls.mjs';

/** The site menu: header, mobile menu and, on phones, the landing page. */
export const menu = [
  { label: 'Docs', href: '/getting-started/' },
  { label: 'Install', href: '/#install' },
  { label: 'Agents', href: '/#agents' },
  { label: 'Security', href: '/security/' },
] as const;
