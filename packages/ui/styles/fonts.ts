import body from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline';
import code from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline';

// Keep font bytes in the offline build. The file renderer cannot fetch font URLs
// across opaque origins and its policy deliberately excludes data: font URLs.
function install(family: string, source: string, weight: string) {
  const bytes = Uint8Array.from(atob(source.slice(source.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const face = new FontFace(family, bytes, { weight, display: 'swap' });
  document.fonts.add(face);
}

install('Geist Sans', body, '100 900');
install('JetBrains Mono', code, '100 800');
