// A `.css` import is the file's text: webpack inlines it, scripts/tsc-test.mjs emits it
// for the compiled tests and config/playwrightBase.ts loads it for the browser suites.
declare module "*.css" {
  const text: string;
  export default text;
}
