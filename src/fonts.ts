import display from '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2?inline';
import body from '@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2?inline';
import code from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline';

// Keep font bytes in the offline build. The file renderer cannot fetch font URLs
// across opaque origins and its policy deliberately excludes data: font URLs.
function install(family: string, source: string, weight: string) {
  const bytes = Uint8Array.from(atob(source.slice(source.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const face = new FontFace(family, bytes, { weight, display: 'swap' });
  document.fonts.add(face);
}

install('Bricolage Grotesque', display, '200 800');
install('Plus Jakarta Sans', body, '200 800');
install('JetBrains Mono', code, '100 800');
