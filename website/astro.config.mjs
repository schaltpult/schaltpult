// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { codeHeaderPlugin } from './src/lib/codeHeader.mjs';

// https://astro.build/config
export default defineConfig({
  site: 'https://schaltpult.github.io',
  // The app's design tokens live outside website/; let Vite read them in dev.
  vite: { server: { fs: { allow: ['..'] } } },
  integrations: [
    starlight({
      title: 'Schaltpult',
      description:
        'An Agent Client Protocol client: run AI coding agents as chat sessions in VS Code, in a local browser or in a terminal.',
      logo: {
        light: './src/assets/logo-light.svg',
        dark: './src/assets/logo-dark.svg',
        alt: 'Schaltpult',
      },
      favicon: '/favicon.svg',
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/schaltpult/schaltpult' },
      ],
      routeMiddleware: './src/starlightRouteData.ts',
      components: {
        Hero: './src/components/Hero.astro',
        Head: './src/components/Head.astro',
        PageTitle: './src/components/PageTitle.astro',
      },
      customCss: [
        '@fontsource-variable/inter/index.css',
        '@fontsource-variable/jetbrains-mono/index.css',
        './src/styles/custom.css',
      ],
      // Code blocks use the same Catppuccin flavours as the app (Mocha / Latte);
      // frame, border and font come from the app tokens (see custom.css).
      expressiveCode: {
        themes: ['catppuccin-mocha', 'catppuccin-latte'],
        plugins: [codeHeaderPlugin],
        styleOverrides: {
          borderRadius: '8px',
          borderColor: 'var(--sp-border)',
          borderWidth: '1px',
          codeBackground: 'var(--sp-surface-2)',
          codeForeground: 'var(--sp-text)',
          codeFontFamily: 'var(--sl-font-mono)',
          codeFontSize: '13px',
          codeLineHeight: '1.6',
          uiFontFamily: 'var(--sl-font)',
          uiFontSize: '12px',
          frames: {
            frameBoxShadowCssValue: 'none',
            editorBackground: 'var(--sp-surface-2)',
            terminalBackground: 'var(--sp-surface-2)',
            editorTabBarBackground: 'var(--sp-surface-2)',
            terminalTitlebarBackground: 'var(--sp-surface-2)',
            terminalTitlebarForeground: 'var(--sp-text-2)',
            terminalTitlebarBorderBottom: 'var(--sp-border)',
            terminalTitlebarDotsForeground: 'transparent',
            terminalTitlebarDotsOpacity: '0',
            editorTabBarBorderBottom: 'var(--sp-border)',
            editorActiveTabBackground: 'var(--sp-surface-2)',
            editorActiveTabForeground: 'var(--sp-text-2)',
            editorActiveTabBorder: 'transparent',
            editorActiveTabIndicatorTopColor: 'transparent',
            editorActiveTabIndicatorBottomColor: 'transparent',
            inlineButtonForeground: 'var(--sp-text)',
            inlineButtonBackground: 'var(--sp-text)',
            inlineButtonBackgroundHoverOrFocusOpacity: '0.12',
          },
        },
      },
      sidebar: [
        {
          label: 'Start here',
          items: [{ slug: 'getting-started' }, { slug: 'security' }, { slug: 'faq' }],
        },
        {
          label: 'Tutorials',
          items: [{ label: 'VS Code', slug: 'tutorials/vscode' }, { label: 'Web app', slug: 'tutorials/webapp' }, { label: 'Terminal client', slug: 'tutorials/tui' }],
        },
        {
          label: 'Guides',
          items: [
            { label: 'Web app', slug: 'guides/webapp' },
            { label: 'Terminal client', slug: 'guides/tui' },
            { label: 'Agent configuration', slug: 'guides/agent-configuration' },
            { slug: 'guides/troubleshooting' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Design and architecture', slug: 'design' },
            { slug: 'reference/configuration' },
            { label: 'VS Code settings', slug: 'reference/vscode' },
            { slug: 'reference/acp-support' },
          ],
        },
        {
          label: 'Gallery',
          items: [
            { label: 'Overview', slug: 'gallery' },
            { label: 'VS Code', slug: 'gallery/vscode' },
            { label: 'Web app', slug: 'gallery/webapp' },
            { label: 'Mobile', slug: 'gallery/mobile' },
            { label: 'Terminal client', slug: 'gallery/tui' },
          ],
        },
      ],
    }),
  ],
});
